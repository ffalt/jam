import { EngineService } from '../src/modules/engine/services/engine.service.js';
import path from 'node:path';
import tmp from 'tmp';
import fse from 'fs-extra';
import { WorkerService } from '../src/modules/engine/services/worker.service.js';
import { ensureTrailingPathSeparator } from '../src/utils/fs-utils.js';
import { AlbumType, DBObjectType, FolderHealthID, FolderType, RootScanStrategy } from '../src/types/enums.js';
import { FolderRulesChecker } from '../src/entity/health/folder.rule.js';
import { DBConfigs } from './mock/mock.config.js';
import { waitEngineStart } from './mock/mock.engine.js';
import { describe, vi, expect, afterEach, it, beforeEach } from 'vitest';
import { buildMockRoot, buildSeriesMockRoot, buildSoundtrackMockRoot, extendSpecMockRoot, MockRoot, MockSpecRoot, validateMock, writeAndStoreMock, writeMockRoot } from './mock/mock.root.js';
import { extendSpecMockFolder, writeMockFolder } from './mock/mock.folder.js';
import { expectChanges, validateMockRoot } from './mock/mock.changes.js';
import { Orm } from '../src/modules/engine/services/orm.service.js';
import { StateHelper } from '../src/entity/state/state.helper.js';
import { JAMSERVE_VERSION } from '../src/version.js';
import { writeMockTrack } from './mock/mock.track.js';
import { scanMockRoot, startWorkerTest, stopWorkerTest, WorkerTest } from './mock/mock.worker.js';

const OLD_VERSION = '0.0.0-old';

describe.each(DBConfigs)('WorkerService with %o', db => {
	let test: WorkerTest;
	let engine: EngineService;
	let workerService: WorkerService;
	let dir: tmp.DirResult;
	let orm: Orm;
	let mockRoot: MockRoot;

	beforeEach(async () => {
		test = await startWorkerTest(db);
		({ engine, workerService, dir, orm } = test);
	});

	afterEach(async () => {
		await stopWorkerTest(test);
	});

	const checkRemoveStates = async (ids: Array<string>) => {
		for (const id of ids) {
			expect(await orm.State.count({ where: { destID: id } })).toBe(0); // 'Removed Fav count doesnt match'
		}
	};

	// requests are queued asynchronously, so the scan has to be awaited from its start, not from the call
	const waitScanStarted = async (): Promise<void> => {
		for (let tries = 0; tries < 300; tries++) {
			if (engine.io.scanning) {
				return;
			}
			await new Promise(resolve => setTimeout(resolve, 10));
		}
		throw new Error('Scan did not start');
	};

	// the version is stored by an after-refresh listener, which runs delayed once the scan queue is empty
	const waitForVersion = async (expected: string): Promise<void> => {
		for (let tries = 0; tries < 300; tries++) {
			if ((await engine.settings.settingsVersion(engine.orm.fork())) === expected) {
				return;
			}
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		throw new Error(`Version was not stored as ${expected}`);
	};

	describe('scan with mock data', () => {
		describe('scan with RootScanStrategy.auto', () => {
			beforeEach(async () => {
				mockRoot = await scanMockRoot(test);
			});

			it('should remove missing in the root', async () => {
				// Arrange
				await fse.remove(mockRoot.path);
				await fse.ensureDir(mockRoot.path);

				// Act
				const changes = await workerService.root.refresh({ rootID: mockRoot.id });

				// Assert
				expectChanges(changes, {
					tracksRemoved: mockRoot.expected.tracks,
					foldersUpdate: 1,
					foldersRemoved: mockRoot.expected.folders - 1,
					artistsRemoved: mockRoot.expected.artists.length,
					albumsRemoved: mockRoot.expected.albums,
					seriesRemoved: mockRoot.expected.series,
					artworksRemoved: mockRoot.expected.artworks,
					genresRemoved: mockRoot.expected.genres
				});
				expect(await orm.Folder.count()).toBe(1);
				expect(await orm.Track.count()).toBe(0);
				expect(await orm.Album.count()).toBe(0);
				expect(await orm.Artist.count()).toBe(0);
				expect(await orm.Series.count()).toBe(0);
				expect(await orm.Artwork.count()).toBe(0);
				expect(await orm.Bookmark.count()).toBe(0);
				expect(await orm.Genre.count()).toBe(0);
				expect(await orm.State.count()).toBe(0);
			});
			it('should scan added in the root', async () => {
				// Arrange
				await fse.remove(mockRoot.path);
				await fse.ensureDir(mockRoot.path);
				await workerService.root.refresh({ rootID: mockRoot.id });
				await writeMockRoot(mockRoot);

				// Act
				const changes = await workerService.root.refresh({ rootID: mockRoot.id });

				// Assert
				expectChanges(changes, {
					tracksNew: mockRoot.expected.tracks,
					foldersUpdate: 1,
					foldersNew: mockRoot.expected.folders - 1,
					artistsNew: mockRoot.expected.artists.length,
					artworksNew: mockRoot.expected.artworks,
					albumsNew: mockRoot.expected.albums,
					seriesNew: mockRoot.expected.series,
					genresNew: mockRoot.expected.genres
				});
				await validateMock(mockRoot, workerService, orm);
			});
			it('should store the musicbrainz ids of the tracks in the folder', async () => {
				// Arrange
				const mbReleaseGroupID = '11111111-1111-4111-8111-111111111111';
				const mbAlbumArtistID = '22222222-2222-4222-8222-222222222222';
				const mbArtistID = '33333333-3333-4333-8333-333333333333';
				const folderMock = extendSpecMockFolder(mockRoot.path, {
					name: 'mb album',
					images: [],
					expected: {},
					tracks: [1, 2].map(number => ({
						name: `${number} - mb title.mp3`,
						number,
						genre: 'mb genre',
						artist: 'mb track artist',
						albumArtist: 'mb album artist',
						album: 'mb album',
						mbArtistID,
						mbAlbumArtistID,
						mbReleaseGroupID
					}))
				});
				await writeMockFolder(folderMock);

				// Act
				await workerService.root.refresh({ rootID: mockRoot.id });

				// Assert
				const folder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], name: 'mb album' });
				expect(folder.mbReleaseGroupID).toBe(mbReleaseGroupID);
				expect(folder.mbArtistID).toBe(mbAlbumArtistID); // the album artist id, not the track artist id
			});
			it('should not let tracks without musicbrainz tags out-vote the album type', async () => {
				// Arrange
				const folderMock = extendSpecMockFolder(mockRoot.path, {
					name: 'mb type album',
					images: [],
					expected: {},
					// the majority of the tracks carries no musicbrainz tags at all
					tracks: [1, 2, 3, 4, 5, 6, 7, 8].map(number => ({
						name: `${number} - mb type title.mp3`,
						number,
						genre: 'mb type genre',
						artist: 'mb type artist',
						album: 'mb type album',
						mbAlbumType: number > 5 ? 'soundtrack' : undefined,
						mbAlbumStatus: number > 5 ? 'official' : undefined
					}))
				});
				await writeMockFolder(folderMock);

				// Act
				await workerService.root.refresh({ rootID: mockRoot.id });

				// Assert
				const folder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], name: 'mb type album' });
				expect(folder.mbAlbumType).toBe('soundtrack/official');
				expect(folder.albumType).toBe(AlbumType.soundtrack);
			});
			it('should store no musicbrainz release id if the tracks disagree', async () => {
				// Arrange
				const folderMock = extendSpecMockFolder(mockRoot.path, {
					name: 'mb mixed album',
					images: [],
					expected: {},
					// every track claims another release
					tracks: [1, 2, 3, 4].map(number => ({
						name: `${number} - mb mixed title.mp3`,
						number,
						genre: 'mb mixed genre',
						artist: 'mb mixed artist',
						album: 'mb mixed album',
						mbAlbumID: `4444444${number}-4444-4444-8444-444444444444`
					}))
				});
				await writeMockFolder(folderMock);

				// Act
				await workerService.root.refresh({ rootID: mockRoot.id });

				// Assert
				const folder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], name: 'mb mixed album' });
				expect(folder.mbReleaseID).toBeUndefined(); // and not an empty string
			});
			it('should not count the tracks of an extras folder as album tracks', async () => {
				// Arrange
				const folderMock = extendSpecMockFolder(mockRoot.path, {
					name: 'album with extras',
					images: [],
					expected: {},
					tracks: [1, 2, 3, 4].map(number => ({
						name: `${number} - extras album title.mp3`,
						number,
						genre: 'extras genre',
						artist: 'extras artist',
						album: 'extras album'
					})),
					folders: [{
						name: 'extra',
						images: [],
						expected: {},
						tracks: [1, 2].map(number => ({
							name: `${number} - bonus title.mp3`,
							number,
							genre: 'extras genre',
							artist: 'extras artist',
							album: 'extras bonus'
						}))
					}]
				});
				await writeMockFolder(folderMock);

				// Act
				await workerService.root.refresh({ rootID: mockRoot.id });

				// Assert
				const folder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], name: 'album with extras' });
				expect(folder.folderType).toBe(FolderType.album);
				expect(folder.albumTrackCount).toBe(4); // and not 6
				// the health check must agree, or it reports the album as incomplete
				const hints = await new FolderRulesChecker().run(orm, folder, []);
				expect(hints.map(hint => hint.id)).not.toContain(FolderHealthID.albumTracksComplete);
			});
			it('should store the version only after the update rescan has run', async () => {
				// Arrange: the library has been scanned by an older version
				const settings = (await orm.Settings.findOne({ where: { section: 'jamserve' } })) ??
					orm.Settings.create({ section: 'jamserve', data: '{}', version: OLD_VERSION });
				settings.version = OLD_VERSION;
				await orm.Settings.persistAndFlush(settings);

				// Act
				await (engine as unknown as { checkRescan(orm: Orm): Promise<void> }).checkRescan(orm);
				await waitScanStarted();
				await waitEngineStart(engine);

				// Assert
				expect(await engine.settings.settingsVersion(engine.orm.fork())).toBe(OLD_VERSION);
				await waitForVersion(JAMSERVE_VERSION);
			});
			it('should force a scan and clear derived caches for a version change', async () => {
				// Arrange
				const settings = (await orm.Settings.findOne({ where: { section: 'jamserve' } })) ??
					orm.Settings.create({ section: 'jamserve', data: '{}', version: OLD_VERSION });
				settings.version = OLD_VERSION;
				settings.data = JSON.stringify(engine.settings.settings);
				await orm.Settings.persistAndFlush(settings);
				const cacheFile = path.join(engine.config.getDataPath(['cache', 'images']), 'stale-image');
				const avatarFile = path.join(engine.config.getDataPath(['images']), 'avatar');
				const podcastFile = path.join(engine.config.getDataPath(['podcasts']), 'episode.mp3');
				const uploadFile = path.join(engine.config.getDataPath(['cache', 'uploads']), 'upload.mp3');
				await fse.outputFile(cacheFile, 'stale');
				await fse.outputFile(avatarFile, 'avatar');
				await fse.outputFile(podcastFile, 'podcast');
				await fse.outputFile(uploadFile, 'upload');
				const startUpRefresh = vi.spyOn(engine.io.root, 'startUpRefresh');

				// Act
				await (engine as unknown as { checkRescan(orm: Orm): Promise<void> }).checkRescan(orm);

				// Assert
				expect(startUpRefresh).toHaveBeenCalledWith(orm, true);
				expect(await fse.pathExists(cacheFile)).toBe(false);
				expect(await fse.pathExists(avatarFile)).toBe(true);
				expect(await fse.pathExists(podcastFile)).toBe(true);
				expect(await fse.pathExists(uploadFile)).toBe(true);
				await waitEngineStart(engine);
				await waitForVersion(JAMSERVE_VERSION);
				startUpRefresh.mockRestore();
			});
			it('should combine/remove artists and albums from different roots', async () => {
				const dir2 = tmp.dirSync();
				const mockRoot2 = buildMockRoot(dir2.name, 2, RootScanStrategy.auto);
				let changes = await writeAndStoreMock(mockRoot2, workerService, orm);
				expectChanges(changes, {
					tracksNew: mockRoot2.expected.tracks,
					foldersNew: mockRoot2.expected.folders,
					artworksNew: mockRoot2.expected.artworks,
					seriesUpdate: mockRoot2.expected.series,
					albumsUpdate: mockRoot2.expected.albums,
					artistsUpdate: mockRoot2.expected.artists.length
				});
				await validateMock(mockRoot2, workerService, orm);
				await fse.remove(mockRoot2.path);

				await fse.ensureDir(mockRoot2.path);
				changes = await workerService.root.refresh({ rootID: mockRoot2.id });
				await fse.remove(mockRoot2.path);
				expectChanges(changes, {
					tracksRemoved: mockRoot2.expected.tracks,
					foldersUpdate: 1,
					foldersRemoved: mockRoot2.expected.folders - 1,
					artworksRemoved: mockRoot2.expected.artworks,
					seriesUpdate: mockRoot2.expected.series,
					albumsUpdate: mockRoot2.expected.albums,
					genresUpdate: mockRoot2.expected.genres,
					artistsUpdate: mockRoot2.expected.artists.length
				});
			});
			it('should combine close enough artist names', async () => {
				const dir2 = tmp.dirSync();
				const rootDir = path.join(dir2.name, 'rootArtistNames');
				const mockRootSpec2: MockSpecRoot = {
					id: 'rootArtistNames',
					name: 'rootArtistNames',
					folders: [
						{
							name: 'run dmc',
							genre: 'test',
							images: [],
							folders: [
								{
									name: 'album 1',
									genre: 'test',
									folders: [],
									images: [],
									tracks: [
										{
											name: '1 - title 1 - Run Dmc.mp3',
											artist: 'Run Dmc',
											album: 'album 1',
											number: 1,
											total: 3,
											genre: 'test'
										},
										{
											name: '2 - title 2 - Run DMC.mp3',
											artist: 'Run DMC',
											album: 'album 1',
											number: 2,
											total: 3,
											genre: 'test'
										},
										{
											name: '3 - title 2 - Run D_M_C_.mp3',
											artist: 'Run D.M.C.',
											album: 'album 1',
											number: 3,
											total: 3,
											genre: 'test'
										}
									],
									expected: {
										folderType: FolderType.album,
										albumType: AlbumType.album
									}
								}
							],
							tracks: [],
							expected: {
								folderType: FolderType.artist
							}
						}
					],
					tracks: [],
					images: [],
					expected: {
						folders: 3,
						tracks: 3,
						series: 0,
						artworks: 0,
						artists: ['Run Dmc'],
						albums: 1,
						genres: 1,
						states: 0,
						folderType: FolderType.collection
					}
				};
				const mockRoot2 = extendSpecMockRoot(rootDir, mockRootSpec2, RootScanStrategy.auto);
				const changes = await writeAndStoreMock(mockRoot2, workerService, orm);
				expectChanges(changes, {
					tracksNew: mockRoot2.expected.tracks,
					foldersNew: mockRoot2.expected.folders,
					artistsNew: mockRoot2.expected.artists.length,
					albumsNew: mockRoot2.expected.albums,
					genresNew: mockRoot2.expected.genres
				});
				await validateMock(mockRoot2, workerService, orm);
				await fse.remove(mockRoot2.path);
				dir2.removeCallback();
			});
			it('should update/remove artist/albums on changes', async () => {
				const dir2 = tmp.dirSync();
				const rootDir = path.join(dir2.name, 'rootChanges');
				const mockRootSpec2: MockSpecRoot = {
					id: 'rootChanges',
					name: 'rootChanges',
					folders: [
						{
							name: 'collection',
							genre: 'test 1',
							folders: [
								{
									name: 'album 1',
									genre: 'test 1',
									folders: [],
									images: [],
									tracks: [
										{
											name: '1 - title 1 - artist A.mp3',
											artist: 'artist A',
											album: 'album 1',
											number: 1,
											genre: 'test 1'
										},
										{
											name: '2 - title 2 - artist A.mp3',
											artist: 'artist A',
											album: 'album 1',
											number: 2,
											genre: 'test 1'
										}
									],
									expected: {
										folderType: FolderType.album,
										albumType: AlbumType.album
									}
								},
								{
									name: 'album 2',
									genre: 'test 2',
									folders: [],
									images: [],
									tracks: [
										{
											name: '1 - title 1 - artist B.mp3',
											artist: 'artist B',
											album: 'album 2',
											number: 1,
											genre: 'test 2'
										},
										{
											name: '2 - title 2 - artist B.mp3',
											artist: 'artist B',
											album: 'album 2',
											number: 2,
											genre: 'test 2'
										}
									],
									expected: {
										folderType: FolderType.album,
										albumType: AlbumType.album
									}
								}
							],
							images: [],
							tracks: [],
							expected: {
								folderType: FolderType.collection
							}
						}
					],
					tracks: [],
					images: [],
					expected: {
						folders: 4,
						tracks: 4,
						artists: ['artist A', 'artist B'],
						artworks: 0,
						series: 0,
						albums: 2,
						genres: 2,
						states: 0,
						folderType: FolderType.collection
					}
				};
				const mockRoot2 = extendSpecMockRoot(rootDir, mockRootSpec2, RootScanStrategy.auto);
				let changes = await writeAndStoreMock(mockRoot2, workerService, orm);
				expectChanges(changes, {
					tracksNew: mockRoot2.expected.tracks,
					foldersNew: mockRoot2.expected.folders,
					artistsNew: mockRoot2.expected.artists.length,
					albumsNew: mockRoot2.expected.albums,
					genresNew: mockRoot2.expected.genres
				});
				await validateMock(mockRoot2, workerService, orm);

				await fse.remove(mockRoot2.folders[0].folders[1].path);

				// now, update Artist B to Artist A
				mockRoot2.folders[0].folders[1] = {
					path: path.join(rootDir, 'collection', 'album 2'),
					name: 'album 2',
					genre: 'genre 3',
					folders: [],
					images: [],
					tracks: [
						{
							name: '1 - title 1 - artist B.mp3',
							path: path.resolve(rootDir, 'collection', 'album 2', '1 - title 1 - artist B.mp3'),
							artist: 'artist A',
							album: 'album 2',
							number: 1,
							genre: 'genre 3'
						},
						{
							name: '2 - title 2 - artist B.mp3',
							path: path.resolve(rootDir, 'collection', 'album 2', '2 - title 2 - artist B.mp3'),
							artist: 'artist A',
							album: 'album 2',
							number: 2,
							genre: 'genre 3'
						}
					],
					expected: {
						folderType: FolderType.album,
						albumType: AlbumType.album
					}
				};
				mockRoot2.folders[0].expected.folderType = FolderType.artist;
				await writeMockFolder(mockRoot2.folders[0].folders[1]);

				// rescan and expect:
				// (Artist B) and (Album 2 by Artist B) must be removed
				changes = await workerService.root.refresh({ rootID: mockRoot2.id });
				expectChanges(changes, {
					tracksUpdate: 2, // 2 Tracks must be updated
					foldersUpdate: 3, // Root & Album Folder & Artist Folder must be updated
					albumsRemoved: 1, // (Album 2 by Artist B) must be removed
					albumsNew: 1, // (Album 2 by Artist A) must be added
					artistsRemoved: 1, // Artist B must be removed
					artistsUpdate: 1, // Artist A must be updated
					genresNew: 1, // New Genre
					genresRemoved: 1 // Removed Genre
				});
				await validateMock(mockRoot2, workerService, orm);
				await fse.remove(mockRoot2.path);
				dir2.removeCallback();
			});
			it('should remove tracks and states on scan', async () => {
				const admin = await orm.User.oneOrFail({ where: { name: 'admin' } });
				const helper = new StateHelper(orm.em);
				const artists = await orm.Artist.findFilter({ rootIDs: [mockRoot.id] });
				for (const artist of artists) {
					await helper.fav(artist.id, DBObjectType.artist, admin, false);
				}
				const albums = await orm.Album.findFilter({ rootIDs: [mockRoot.id] });
				for (const album of albums) {
					await helper.fav(album.id, DBObjectType.album, admin, false);
				}
				const series = await orm.Series.findFilter({ rootIDs: [mockRoot.id] });
				for (const serie of series) {
					await helper.fav(serie.id, DBObjectType.series, admin, false);
				}
				const folders = await orm.Folder.findFilter({ rootIDs: [mockRoot.id] });
				for (const folder of folders) {
					await helper.fav(folder.id, DBObjectType.folder, admin, false);
				}
				const tracks = await orm.Track.findFilter({ rootIDs: [mockRoot.id] });
				for (const track of tracks) {
					await helper.fav(track.id, DBObjectType.track, admin, false);
				}
				const trackIDs = tracks.map(t => t.id);
				const playlistEntryIDs = await orm.PlaylistEntry.findIDs({ where: { track: trackIDs } });
				const playlistEntries = await orm.PlaylistEntry.findByIDs(playlistEntryIDs);
				for (const playlistEntry of playlistEntries) {
					await helper.fav(playlistEntry.id, DBObjectType.playlistentry, admin, false);
				}

				for (const track of tracks) {
					await fse.remove(path.join(track.path, track.fileName));
					const changes = await workerService.root.refresh({ rootID: mockRoot.id });
					expect(changes.tracks.removed.size).toBe(1); // 'Removed Tracks count doesn't match'
					await checkRemoveStates(changes.artists.removed.ids());
					await checkRemoveStates(changes.albums.removed.ids());
					await checkRemoveStates(changes.series.removed.ids());
					await checkRemoveStates(changes.folders.removed.ids());
					await checkRemoveStates(changes.tracks.removed.ids());
				}
				const album = await orm.Album.findFilter({ rootIDs: [mockRoot.id] });
				expect(album.length).toBe(0); // 'All albums should have been removed'
				const artist = await orm.Artist.findFilter({ rootIDs: [mockRoot.id] });
				expect(artist.length).toBe(0); // 'All artists should have been removed'
				const serie = await orm.Series.findFilter({ rootIDs: [mockRoot.id] });
				expect(serie.length).toBe(0); // 'All series should have been removed'
				const track = await orm.Track.findFilter({ rootIDs: [mockRoot.id] });
				expect(track.length).toBe(0); // 'All tracks should have been removed'

				await fse.remove(mockRoot.path);
				await fse.ensureDir(mockRoot.path);
				const changes = await workerService.root.refresh({ rootID: mockRoot.id });
				await checkRemoveStates(changes.folders.removed.ids());

				await writeMockRoot(mockRoot);
				const restoreChanges = await workerService.root.refresh({ rootID: mockRoot.id });
				expect(restoreChanges.tracks.added.size).toBe(tracks.length); // 'Restored Tracks count doesn't match'
			});
		});

		describe('scan with RootScanStrategy.audiobook', () => {
			beforeEach(async () => {
				const mediaPath = ensureTrailingPathSeparator(path.join(dir.name, 'audio'));
				await fse.mkdir(mediaPath);
				mockRoot = buildSeriesMockRoot(dir.name, 2, RootScanStrategy.audiobook);
				const changes = await writeAndStoreMock(mockRoot, workerService, orm);
				await validateMockRoot(mockRoot, changes, workerService, orm);
			});

			afterEach(async () => {
				const mediaPath = ensureTrailingPathSeparator(path.join(dir.name, 'audio'));
				await fse.remove(mediaPath);
			});

			it('should rescan', async () => {
				const changes = await workerService.root.refresh({ rootID: mockRoot.id });
				expectChanges(changes, {});
				await validateMock(mockRoot, workerService, orm);
			});

			it('should unlink tracks from a series when the tag has no series anymore', async () => {
				// Arrange
				const folderMock = mockRoot.folders[0].folders[0];
				for (const trackMock of folderMock.tracks) {
					trackMock.group = undefined;
					trackMock.groupNr = undefined;
					await writeMockTrack(trackMock);
				}
				const tracks = await orm.Track.find({ where: { path: ensureTrailingPathSeparator(folderMock.path) } });
				const trackIDs = tracks.map(track => track.id);

				// Act
				await workerService.root.refreshMeta({ rootID: mockRoot.id });

				// Assert
				expect(trackIDs.length).toBe(folderMock.tracks.length);
				for (const id of trackIDs) {
					const track = await orm.Track.oneOrFailByID(id);
					expect(track.series.id()).toBeFalsy();
				}
				const series = await orm.Series.findOneOrFail({ where: { name: 'audiobook series 1' } });
				const seriesTrackIDs = await series.tracks.getIDs();
				expect(seriesTrackIDs.some(id => trackIDs.includes(id))).toBe(false);
			});

			it('should link a new album to an unchanged series', async () => {
				// Arrange
				const folderMock = mockRoot.folders[0].folders[0];
				for (const trackMock of folderMock.tracks) {
					trackMock.album = 'album 1 renamed';
					await writeMockTrack(trackMock);
				}

				// Act
				await workerService.root.refreshMeta({ rootID: mockRoot.id });

				// Assert
				const album = await orm.Album.findOneOrFail({ where: { name: 'album 1 renamed' } });
				const series = await orm.Series.findOneOrFail({ where: { name: 'audiobook series 1' } });
				expect(await series.albums.getIDs()).toContain(album.id);
			});
		});

		describe('scan soundtrack albums as soundtrack albums', () => {
			beforeEach(async () => {
				const mediaPath = ensureTrailingPathSeparator(path.join(dir.name, 'audio'));
				await fse.mkdir(mediaPath);
				mockRoot = buildSoundtrackMockRoot(dir.name, 3, RootScanStrategy.auto);
				const changes = await writeAndStoreMock(mockRoot, workerService, orm);
				await validateMockRoot(mockRoot, changes, workerService, orm);
			});

			afterEach(async () => {
				const mediaPath = ensureTrailingPathSeparator(path.join(dir.name, 'audio'));
				await fse.remove(mediaPath);
			});

			it('should rescan', async () => {
				const changes = await workerService.root.refresh({ rootID: mockRoot.id });
				expectChanges(changes, {});
				await validateMock(mockRoot, workerService, orm);
			});
		});
	});
});
