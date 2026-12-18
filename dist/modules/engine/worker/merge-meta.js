import { MetaMergerCache } from './meta-cache.js';
import { logger } from '../../../utils/logger.js';
import { cUnknownArtist, MUSICBRAINZ_VARIOUS_ARTISTS_NAME } from '../../../types/consts.js';
import { AlbumType, FolderType } from '../../../types/enums.js';
import { MetaStatBuilder } from '../../../utils/stats-builder.js';
import { slugify } from '../../../utils/slug.js';
import { extractAlbumName } from '../../../utils/album-name.js';
import { collectChunked } from '../../../utils/chunks.js';
import { sameIDs } from '../../../utils/same-ids.js';
const log = logger('Worker.MetaMerger');
function isAlbumType(value) {
    return Object.values(AlbumType).includes(value ?? '');
}
class WriteTracker {
    constructor(repository, changeSet) {
        this.repository = repository;
        this.changeSet = changeSet;
        this.written = new Set();
    }
    markWritten(entity) {
        this.repository.persistLater(entity);
        if (this.changeSet.added.has(entity)) {
            return;
        }
        this.written.add(entity.id);
        this.changeSet.updated.add(entity);
    }
    settle(entity, changed) {
        if (changed) {
            this.markWritten(entity);
        }
        else if (!this.written.has(entity.id) && !this.changeSet.added.has(entity)) {
            this.changeSet.updated.delete(entity);
        }
    }
}
export class MetaMerger {
    constructor(orm, changes, rootID, force = false) {
        this.orm = orm;
        this.changes = changes;
        this.rootID = rootID;
        this.force = force;
        this.artistWrites = new WriteTracker(orm.Artist, changes.artists);
        this.albumWrites = new WriteTracker(orm.Album, changes.albums);
        this.seriesWrites = new WriteTracker(orm.Series, changes.series);
    }
    static async addToCollection(collection, item) {
        if (await collection.hasID(item.id)) {
            return false;
        }
        await collection.add(item);
        return true;
    }
    static async setCollection(collection, items) {
        if (sameIDs(await collection.getIDs(), items.map(item => item.id))) {
            return false;
        }
        await collection.set(items);
        return true;
    }
    static async collectArtistNames(artist) {
        const metaStatBuilder = new MetaStatBuilder();
        const tracks = await artist.tracks.getItems();
        for (const track of tracks) {
            const tag = await track.tag.getOrFail();
            if (track.artist.id() === artist.id) {
                metaStatBuilder.statSlugValue('artist', tag.artist);
                metaStatBuilder.statSlugValue('artistSort', tag.artistSort);
            }
            if (track.albumArtist.id() !== artist.id) {
                continue;
            }
            metaStatBuilder.statSlugValue('artist', tag.albumArtist);
            metaStatBuilder.statSlugValue('artistSort', tag.albumArtistSort);
        }
        const artistName = metaStatBuilder.mostUsed('artist') ?? cUnknownArtist;
        return { artistName, slug: slugify(artistName), artistSortName: metaStatBuilder.mostUsed('artistSort') ?? artist.name };
    }
    static async collectArtistAlbumTypes(artist) {
        const types = new Set();
        const albums = await artist.albums.getItems();
        for (const album of albums) {
            types.add(album.albumType);
        }
        return [...types];
    }
    async linkArtist(artist, trackInfo, albumArtist) {
        const rootsChanged = await MetaMerger.addToCollection(artist.roots, this.root);
        const foldersChanged = albumArtist ? await MetaMerger.addToCollection(artist.folders, trackInfo.folder) : false;
        const changed = rootsChanged || foldersChanged || this.orm.Artist.isChanged(artist);
        if (changed) {
            this.artistWrites.markWritten(artist);
        }
        return changed;
    }
    async addMeta(trackInfo) {
        const artist = await this.cache.findOrCreateArtist(trackInfo, false);
        await this.linkArtist(artist, trackInfo, false);
        const artistTrackChanged = trackInfo.track.artist.id() !== artist.id;
        if (artistTrackChanged) {
            await trackInfo.track.artist.set(artist);
        }
        const albumArtist = (trackInfo.folder.artist === MUSICBRAINZ_VARIOUS_ARTISTS_NAME) ?
            await this.cache.findOrCreateCompilationArtist() :
            await this.cache.findOrCreateArtist(trackInfo, true);
        await this.linkArtist(albumArtist, trackInfo, true);
        const albumArtistTrackChanged = trackInfo.track.albumArtist.id() !== albumArtist.id;
        if (albumArtistTrackChanged) {
            await trackInfo.track.albumArtist.set(albumArtist);
        }
        const album = await this.cache.findOrCreateAlbum(trackInfo, albumArtist);
        const albumRootsChanged = await MetaMerger.addToCollection(album.roots, this.root);
        const albumFoldersChanged = await MetaMerger.addToCollection(album.folders, trackInfo.folder);
        const albumTracksChanged = trackInfo.track.album.id() !== album.id;
        if (albumTracksChanged) {
            await trackInfo.track.album.set(album);
        }
        const albumChanged = albumRootsChanged || albumFoldersChanged || albumTracksChanged || this.orm.Album.isChanged(album);
        if (albumChanged) {
            this.albumWrites.markWritten(album);
        }
        if (trackInfo.tag.series) {
            const series = await this.cache.findOrCreateSeries(trackInfo, albumArtist);
            const seriesRootsChanged = await MetaMerger.addToCollection(series.roots, this.root);
            const seriesFoldersChanged = await MetaMerger.addToCollection(series.folders, trackInfo.folder);
            const seriesTracksChanged = trackInfo.track.series.id() !== series.id;
            const seriesAlbumsChanged = await MetaMerger.addToCollection(series.albums, album);
            if (seriesTracksChanged) {
                await trackInfo.track.series.set(series);
            }
            const seriesChanged = seriesRootsChanged || seriesFoldersChanged || seriesTracksChanged ||
                seriesAlbumsChanged || this.orm.Series.isChanged(series);
            if (seriesChanged) {
                this.seriesWrites.markWritten(series);
            }
        }
        else if (trackInfo.track.series.id()) {
            await trackInfo.track.series.set(undefined);
        }
        if (artistTrackChanged) {
            this.artistWrites.markWritten(artist);
        }
        if (albumArtistTrackChanged) {
            this.artistWrites.markWritten(albumArtist);
        }
        if (!this.orm.Track.isChanged(trackInfo.track)) {
            return;
        }
        this.orm.Track.persistLater(trackInfo.track);
        if (!this.changes.tracks.added.has(trackInfo.track)) {
            this.changes.tracks.updated.add(trackInfo.track);
        }
    }
    async loadChangedMeta() {
        const changedTrackIDs = [...this.changes.tracks.updated.ids(), ...this.changes.tracks.removed.ids()];
        const trackIDs = this.force ? await this.orm.Track.findIDsFilter({ rootIDs: [this.rootID] }) : changedTrackIDs;
        if (trackIDs.length > 0) {
            log.info('Updating Metadata');
            const artists = await collectChunked(trackIDs, chunk => this.orm.Artist.findIDsFilter({ trackIDs: chunk }));
            this.changes.artists.updated.appendIDs(artists);
            const albumArtists = await collectChunked(trackIDs, chunk => this.orm.Artist.findIDsFilter({ albumTrackIDs: chunk }));
            this.changes.artists.updated.appendIDs(albumArtists);
            const albums = await collectChunked(trackIDs, chunk => this.orm.Album.findIDsFilter({ trackIDs: chunk }));
            this.changes.albums.updated.appendIDs(albums);
            const series = await collectChunked(trackIDs, chunk => this.orm.Series.findIDsFilter({ trackIDs: chunk }));
            this.changes.series.updated.appendIDs(series);
            const genres = await collectChunked(trackIDs, chunk => this.orm.Genre.findIDsFilter({ trackIDs: chunk }));
            this.changes.genres.updated.appendIDs(genres.filter(id => !this.changes.genres.added.hasID(id)));
        }
        if (this.force) {
            this.changes.artists.updated.appendIDs(await this.orm.Artist.findIDsFilter({ rootIDs: [this.rootID] }));
            this.changes.albums.updated.appendIDs(await this.orm.Album.findIDsFilter({ rootIDs: [this.rootID] }));
            this.changes.series.updated.appendIDs(await this.orm.Series.findIDsFilter({ rootIDs: [this.rootID] }));
        }
        await this.flush('Track/Folder');
    }
    async flush(section) {
        if (!this.orm.em.hasChanges()) {
            return;
        }
        log.debug(`Syncing ${section} Meta to DB`);
        await this.orm.em.flush();
    }
    async flushIfNeeded(section) {
        if (this.orm.em.changesCount() <= 500) {
            return;
        }
        log.debug(`Syncing ${section} Meta to DB`);
        await this.orm.em.flush();
    }
    async applyChangedTrackMeta(id, folderCache) {
        const track = await this.orm.Track.oneOrFailByID(id);
        let folder = folderCache.get(track.folder.idOrFail());
        if (!folder) {
            folder = await track.folder.getOrFail();
            folderCache.set(folder.id, folder);
        }
        const tag = await track.tag.get();
        if (!tag) {
            return;
        }
        const trackInfo = { track, tag, folder };
        await this.addMeta(trackInfo);
    }
    async applyChangedTracksMeta() {
        const changedTracks = this.force ?
            await this.orm.Track.findIDsFilter({ rootIDs: [this.rootID] }) :
            [...this.changes.tracks.added.ids(), ...this.changes.tracks.updated.ids()];
        const folderCache = new Map();
        for (const id of changedTracks) {
            await this.applyChangedTrackMeta(id, folderCache);
            await this.flushIfNeeded('Track');
        }
        await this.flush('Track');
    }
    async applyChangedArtistMeta(id) {
        const artist = await this.orm.Artist.oneOrFailByID(id);
        log.debug('Updating artist', artist.name);
        const currentTracks = await this.orm.Track.findFilter({ artistIDs: [id] });
        const tracks = currentTracks.filter(t => !this.changes.tracks.removed.has(t));
        let changed = await MetaMerger.setCollection(artist.tracks, tracks);
        const currentAlbumArtistTracks = await this.orm.Track.findFilter({ albumArtistIDs: [id] });
        const albumTracks = currentAlbumArtistTracks.filter(t => !this.changes.tracks.removed.has(t));
        changed = await MetaMerger.setCollection(artist.albumTracks, albumTracks) || changed;
        const allTracks = [...tracks, ...albumTracks];
        if (allTracks.length === 0) {
            this.changes.artists.removed.add(artist);
            this.changes.artists.updated.delete(artist);
        }
        else {
            changed = await this.updateArtistMeta(artist, allTracks) || changed;
        }
        if (allTracks.length > 0) {
            this.artistWrites.settle(artist, changed);
        }
    }
    async updateArtistMeta(artist, tracks) {
        if (artist.name !== MUSICBRAINZ_VARIOUS_ARTISTS_NAME) {
            const { artistName, artistSortName, slug } = await MetaMerger.collectArtistNames(artist);
            artist.name = artistName;
            artist.slug = slug;
            artist.nameSort = artistSortName;
        }
        const artistAlbums = await artist.albums.getItems();
        const albums = artistAlbums.filter(t => t.artist.id() === artist.id && !this.changes.albums.removed.has(t));
        let changed = await MetaMerger.setCollection(artist.albums, albums);
        const folders = [];
        const folderIDs = new Set();
        for (const album of albums) {
            const albumFolders = await album.folders.getItems();
            for (const folder of albumFolders) {
                if (folderIDs.has(folder.id) || this.changes.folders.removed.has(folder)) {
                    continue;
                }
                folders.push(folder);
                folderIDs.add(folder.id);
            }
        }
        const queue = [...folders];
        while (queue.length > 0) {
            const folder = queue.shift();
            const parent = await folder?.parent.get();
            if (parent?.folderType !== FolderType.artist || folderIDs.has(parent.id)) {
                continue;
            }
            folders.push(parent);
            folderIDs.add(parent.id);
            queue.push(parent);
        }
        const foldersChanged = await MetaMerger.setCollection(artist.folders, folders);
        changed = foldersChanged || changed;
        const genreMap = new Map();
        for (const track of tracks) {
            const genres = await track.genres.getItems();
            for (const genre of genres) {
                genreMap.set(genre.id, genre);
            }
        }
        const genresChanged = await MetaMerger.setCollection(artist.genres, genreMap.values().toArray());
        changed = genresChanged || changed;
        artist.albumTypes = await MetaMerger.collectArtistAlbumTypes(artist);
        return changed || this.orm.Artist.isChanged(artist);
    }
    async applyChangedArtistsMeta() {
        const artistIDs = [...this.changes.artists.updated.ids(), ...this.changes.artists.added.ids()];
        for (const id of artistIDs) {
            await this.applyChangedArtistMeta(id);
            await this.flushIfNeeded('Artist');
        }
        await this.flush('Artist');
    }
    async applyChangedSerieMeta(id) {
        const series = await this.orm.Series.oneOrFailByID(id);
        log.debug('Updating series', series.name);
        const albumTypes = new Set();
        const seriesAlbums = await series.albums.getItems();
        const albums = seriesAlbums.filter(t => !this.changes.albums.removed.has(t));
        const currentTracks = await this.orm.Track.findFilter({ seriesIDs: [id] });
        const tracks = currentTracks.filter(t => !this.changes.tracks.removed.has(t));
        let changed = await MetaMerger.setCollection(series.tracks, tracks);
        if (tracks.length === 0) {
            this.changes.series.removed.add(series);
            this.changes.series.updated.delete(series);
        }
        else {
            const genreMap = new Map();
            for (const album of albums) {
                albumTypes.add(album.albumType);
                const genres = await album.genres.getItems();
                for (const genre of genres) {
                    genreMap.set(genre.id, genre);
                }
            }
            changed = await MetaMerger.setCollection(series.genres, genreMap.values().toArray()) || changed;
            series.albumTypes = [...albumTypes];
            changed = this.orm.Series.isChanged(series) || changed;
            this.seriesWrites.settle(series, changed);
        }
    }
    async applyChangedSeriesMeta() {
        const seriesIDs = [...this.changes.series.updated.ids(), ...this.changes.series.added.ids()];
        for (const id of seriesIDs) {
            await this.applyChangedSerieMeta(id);
            await this.flushIfNeeded('Series');
        }
        await this.flush('Series');
    }
    async applyChangedAlbumMeta(id) {
        const album = await this.orm.Album.oneOrFailByID(id);
        log.debug('Updating album', album.name);
        const currentTracks = await this.orm.Track.findFilter({ albumIDs: [id] });
        const tracks = currentTracks.filter(t => !this.changes.tracks.removed.has(t));
        let changed = await MetaMerger.setCollection(album.tracks, tracks);
        if (tracks.length === 0) {
            this.changes.albums.removed.add(album);
            this.changes.albums.updated.delete(album);
        }
        else {
            changed = await this.updateAlbumMeta(album, tracks) || changed;
            this.albumWrites.settle(album, changed);
        }
    }
    async updateAlbumMeta(album, tracks) {
        const folderIDs = [...new Set(tracks.map(track => track.folder.idOrFail()))];
        const folderByID = new Map((await this.orm.Folder.findByIDs(folderIDs)).map(folder => [folder.id, folder]));
        const folders = folderIDs
            .map(id => folderByID.get(id))
            .filter((folder) => !!folder && !this.changes.folders.removed.has(folder));
        let changed = await MetaMerger.setCollection(album.folders, folders);
        const metaStatBuilder = new MetaStatBuilder();
        for (const folder of folders) {
            metaStatBuilder.statID('albumType', folder.albumType);
            metaStatBuilder.statID('mbArtistID', folder.mbArtistID);
            metaStatBuilder.statID('mbReleaseID', folder.mbReleaseID);
        }
        const mostUsedAlbumType = metaStatBuilder.mostUsed('albumType');
        album.albumType = isAlbumType(mostUsedAlbumType) ? mostUsedAlbumType : AlbumType.unknown;
        let duration = 0;
        const genreMap = new Map();
        for (const track of tracks) {
            const tag = await track.tag.get();
            duration += (tag?.mediaDuration ?? 0);
            metaStatBuilder.statID('seriesNr', tag?.seriesNr);
            metaStatBuilder.statNumber('year', tag?.year);
            metaStatBuilder.statID('mbArtistID', tag?.mbArtistID);
            metaStatBuilder.statID('mbReleaseID', tag?.mbReleaseID);
            metaStatBuilder.statSlugValue('album', tag?.album && extractAlbumName(tag.album));
            const genres = await track.genres.getItems();
            for (const genre of genres) {
                genreMap.set(genre.id, genre);
            }
        }
        album.mbArtistID = metaStatBuilder.mostUsed('mbArtistID');
        album.mbReleaseID = metaStatBuilder.mostUsed('mbReleaseID');
        album.name = metaStatBuilder.mostUsed('album', album.name) ?? album.name;
        album.slug = slugify(album.name);
        album.duration = duration;
        album.seriesNr = metaStatBuilder.mostUsed('seriesNr');
        album.year = metaStatBuilder.mostUsedNumber('year');
        changed = await MetaMerger.setCollection(album.genres, genreMap.values().toArray()) || changed;
        return changed || this.orm.Album.isChanged(album);
    }
    async applyChangedAlbumsMeta() {
        const albumIDs = [...this.changes.albums.updated.ids(), ...this.changes.albums.added.ids()];
        for (const id of albumIDs) {
            await this.applyChangedAlbumMeta(id);
            await this.flushIfNeeded('Album');
        }
        await this.flush('Album');
    }
    async applyChangedGenreMeta(id) {
        const genre = await this.orm.Genre.oneOrFailByID(id);
        log.debug('Updating genre', genre.name);
        const currentTracks = await this.orm.Track.findFilter({ genreIDs: [id] });
        const tracks = currentTracks.filter(t => !this.changes.tracks.removed.has(t));
        if (tracks.length === 0) {
            this.changes.genres.removed.add(genre);
            this.changes.genres.updated.delete(genre);
            this.orm.Genre.removeLater(genre);
        }
        else {
            const changed = await MetaMerger.setCollection(genre.tracks, tracks);
            if (changed || this.orm.Genre.isChanged(genre)) {
                this.orm.Genre.persistLater(genre);
                if (!this.changes.genres.added.has(genre)) {
                    this.changes.genres.updated.add(genre);
                }
            }
            else if (!this.changes.genres.added.has(genre)) {
                this.changes.genres.updated.delete(genre);
            }
        }
    }
    async applyChangedGenresMeta() {
        const trackIDs = this.changes.tracks.removed.ids();
        const updateGenreIDs = await collectChunked(trackIDs, chunk => this.orm.Genre.findIDsFilter({ trackIDs: chunk }));
        this.changes.genres.updated.appendIDs(updateGenreIDs);
        const genreIDs = this.changes.genres.updated.ids();
        for (const id of genreIDs) {
            await this.applyChangedGenreMeta(id);
            await this.flushIfNeeded('Genre');
        }
        await this.flush('Genre');
    }
    async mergeMeta() {
        this.root = await this.orm.Root.oneOrFailByID(this.rootID);
        this.cache = new MetaMergerCache(this.orm, this.changes, this.root);
        await this.loadChangedMeta();
        await this.applyChangedTracksMeta();
        await this.applyChangedAlbumsMeta();
        await this.applyChangedArtistsMeta();
        await this.applyChangedSeriesMeta();
        await this.applyChangedGenresMeta();
    }
}
//# sourceMappingURL=merge-meta.js.map