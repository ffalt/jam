import { EngineService } from '../src/modules/engine/services/engine.service.js';
import path from 'node:path';
import tmp from 'tmp';
import fse from 'fs-extra';
import { WorkerService } from '../src/modules/engine/services/worker.service.js';
import { ensureTrailingPathSeparator } from '../src/utils/fs-utils.js';
import { AlbumType, FolderType, RootScanStrategy } from '../src/types/enums.js';
import { DBConfigs } from './mock/mock.config.js';
import { Folder } from '../src/entity/folder/folder.js';
import { describe, vi, expect, afterEach, it, beforeEach } from 'vitest';
import { WorkerRequestMoveTracks, WorkerRequestRefreshTracks, WorkerRequestRemoveTracks, WorkerRequestRenameTrack, WorkerRequestUpdateRoot, WorkerRequestWriteTrackTags } from '../src/modules/engine/services/worker/worker.types.js';
import { Track } from '../src/entity/track/track.js';
import { MockRoot } from './mock/mock.root.js';
import { expectChanges } from './mock/mock.changes.js';
import { Orm } from '../src/modules/engine/services/orm.service.js';
import { v4 } from 'uuid';
import { expectFolderDatesInSync, scanMockRoot, startWorkerTest, stopWorkerTest, WorkerTest } from './mock/mock.worker.js';

const UNKNOWN_UUID = v4();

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

	describe('process worker tasks', () => {
		beforeEach(async () => {
			mockRoot = await scanMockRoot(test);
		});

		describe('root tasks', () => {
			describe('create roots', () => {
				let options: WorkerRequestUpdateRoot;

				beforeEach(async () => {
					options = { name: 'dummy', strategy: RootScanStrategy.auto, rootID: '', path: '' };
				});

				it('should handle invalid parameters', async () => {
					await expect(workerService.root.create({ ...options, path: '' })).rejects.toThrow('Root Directory invalid');
					await expect(workerService.root.create({ ...options, path: ' ' })).rejects.toThrow('Root Directory invalid');
					await expect(workerService.root.create({ ...options, path: '*' })).rejects.toThrow('Root Directory invalid');
					await expect(workerService.root.create({ ...options, path: '.' })).rejects.toThrow('Root Directory must be absolute');
					await expect(workerService.root.create({ ...options, path: '..' })).rejects.toThrow('Root Directory must be absolute');
					await expect(workerService.root.create({ ...options, path: './data/' })).rejects.toThrow('Root Directory must be absolute');
					await expect(workerService.root.create({ ...options, path: mockRoot.path })).rejects.toThrow(/Root path is already used by root/);
				});

				it('should create a root', async () => {
					const mediaPath = ensureTrailingPathSeparator(path.join(dir.name, 'audio2'));
					await fse.mkdir(mediaPath);
					const changes = await workerService.root.create({ ...options, path: mediaPath });
					expectChanges(changes, {});
				});

				it('should not allow the file system root', async () => {
					const fsRoot = path.parse(process.cwd()).root;
					await expect(workerService.root.create({ ...options, path: fsRoot })).rejects.toThrow('Root Directory cannot be the file system root');
				});

				it('should not allow a system path', async () => {
					const denied = process.platform === 'win32' ?
						[process.env.SystemRoot ?? 'C:\\Windows'] :
						['/etc', '/etc/', '/usr/share/media', '/var/lib/music/'];
					for (const deniedPath of denied) {
						await expect(workerService.root.create({ ...options, path: deniedPath })).rejects.toThrow(/cannot be a sensitive system path/);
					}
				});

				it('should not reject a path which only starts like a system path', async () => {
					const changes = await workerService.root.create({ ...options, path: '/etcetera/media/' });
					expectChanges(changes, {});
				});

				it('should create a root with inaccessible path', async () => {
					const changes = await workerService.root.create({ ...options, path: '/invalid/test/path/' });
					expectChanges(changes, {});
				});

				it('should not allow already scanned path or parts of path in a new root', async () => {
					const changes = await workerService.root.create({ ...options, path: '/invalid/test/path/' });
					expectChanges(changes, {});
					await expect(workerService.root.create({ ...options, path: '/invalid/test/path/' })).rejects.toThrow(/Root path is already used by root/);
					await expect(workerService.root.create({ ...options, path: '/invalid/test/' })).rejects.toThrow(/contains an existing root/);
					await expect(workerService.root.create({ ...options, path: '/invalid/test/path/other' })).rejects.toThrow(/is inside an existing root/);
				});
			});

			describe('remove roots', () => {
				it('should handle invalid parameters', async () => {
					await expect(workerService.root.remove({ rootID: '' })).rejects.toThrow('Invalid ID');
					await expect(workerService.root.remove({ rootID: UNKNOWN_UUID })).rejects.toThrow('Root not found');
				});

				it('should remove a root', async () => {
					const changes = await workerService.root.remove({ rootID: mockRoot.id });
					expectChanges(changes, {
						tracksRemoved: mockRoot.expected.tracks,
						artistsRemoved: mockRoot.expected.artists.length,
						albumsRemoved: mockRoot.expected.albums,
						foldersRemoved: mockRoot.expected.folders,
						artworksRemoved: mockRoot.expected.artworks,
						seriesRemoved: mockRoot.expected.series,
						genresRemoved: mockRoot.expected.genres
					});
				});
			});

			describe('update roots', () => {
				let mediaPath: string;
				let options: WorkerRequestUpdateRoot;

				beforeEach(async () => {
					mediaPath = ensureTrailingPathSeparator(path.join(dir.name, 'audio2'));
					options = { rootID: mockRoot.id, name: mockRoot.name, path: mediaPath, strategy: mockRoot.strategy };
				});

				it('should handle invalid parameters', async () => {
					await expect(workerService.root.update({ ...options, rootID: UNKNOWN_UUID })).rejects.toThrow('Root not found');
					await expect(workerService.root.update({ ...options, path: '' })).rejects.toThrow('Root Directory invalid');
				});

				it('should update a root name only', async () => {
					const changes = await workerService.root.update({ ...options, name: 'something', path: mockRoot.path });
					expectChanges(changes, {});
				});

				it('should update a root path and migrate', async () => {
					const trackID = (await orm.Track.findOneOrFail({ where: { root: mockRoot.id } })).id;
					await fse.move(mockRoot.path, mediaPath);
					const changes = await workerService.root.update({ ...options });
					expect(changes.tracks.added.size).toBe(0);
					expect(changes.tracks.removed.size).toBe(0);
					const root = await orm.Root.oneOrFailByID(mockRoot.id);
					expect(root.path).toBe(mediaPath);
					const folder = await orm.Folder.findOneOrFail({ where: { root: mockRoot.id, level: 0 } });
					expect(folder.path).toBe(mediaPath);
					const track = await orm.Track.oneOrFailByID(trackID);
					expect(track.path.startsWith(mediaPath)).toBe(true);
					const rescan_changes = await workerService.root.refresh({ rootID: mockRoot.id });
					expect(rescan_changes.tracks.added.size).toBe(0);
					expect(rescan_changes.tracks.removed.size).toBe(0);
				});
			});
		});

		describe('track tasks', () => {
			describe('move tracks', () => {
				let albumFolder!: Folder;
				let album2Folder!: Folder;
				let album3Folder!: Folder;
				let trackIDs!: Array<string>;
				let options: WorkerRequestMoveTracks;

				beforeEach(async () => {
					albumFolder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], folderTypes: [FolderType.album], artist: 'artist 1', album: 'album 1' });
					album2Folder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], folderTypes: [FolderType.album], artist: 'artist 1', album: 'album 2' });
					album3Folder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], folderTypes: [FolderType.album], artist: 'artist 2', album: 'album 1' });
					trackIDs = await orm.Track.findIDsFilter({ childOfID: albumFolder.id });
					options = { rootID: mockRoot.id, trackIDs, newParentID: album3Folder.id };
				});

				it('should handle invalid parameters', async () => {
					await expect(workerService.track.move({ ...options, newParentID: albumFolder.id })).rejects.toThrow('File name is already used in folder');
					await expect(workerService.track.move({ ...options, newParentID: album2Folder.id })).rejects.toThrow('File name is already used in folder');
					await expect(workerService.track.move({ ...options, newParentID: UNKNOWN_UUID })).rejects.toThrow('Destination Folder not found');
					await expect(workerService.track.move({ ...options, trackIDs: [UNKNOWN_UUID], newParentID: albumFolder.id })).rejects.toThrow('Track not found');
				});

				it('should move tracks', async () => {
					let changes = await workerService.track.move({ ...options, newParentID: album3Folder.id });
					expectChanges(changes, {
						foldersUpdate: 2,
						tracksUpdate: trackIDs.length,
						artistsUpdate: 1,
						albumsUpdate: 1
					});

					changes = await workerService.track.move({ ...options, newParentID: albumFolder.id });
					expectChanges(changes, {
						foldersUpdate: 2,
						tracksUpdate: trackIDs.length,
						artistsUpdate: 1,
						albumsUpdate: 1
					});
				});
			});

			describe('rename tracks', () => {
				let track!: Track;
				let options: WorkerRequestRenameTrack;

				beforeEach(async () => {
					track = await orm.Track.findOneOrFail({ where: { fileName: '2 - title 2 - artist 1.mp3' } });
					const extension = path.extname(track.fileName);
					options = { rootID: mockRoot.id, trackID: track.id, newName: `valid${extension}` };
				});

				it('should handle invalid parameters', async () => {
					const extension = path.extname(track.fileName);
					await expect(workerService.track.rename({ ...options, newName: '' })).rejects.toThrow('Invalid Name');
					await expect(workerService.track.rename({ ...options, newName: '.' })).rejects.toThrow('Invalid Name');
					await expect(workerService.track.rename({ ...options, newName: '. ' })).rejects.toThrow('Invalid Name');
					await expect(workerService.track.rename({ ...options, newName: '..' })).rejects.toThrow('Invalid Name');
					await expect(workerService.track.rename({ ...options, newName: ' .. ' })).rejects.toThrow('Invalid Name');
					await expect(workerService.track.rename({ ...options, newName: '/' })).rejects.toThrow('Invalid Name');
					await expect(workerService.track.rename({ ...options, newName: '\\' })).rejects.toThrow('Invalid Name');
					await expect(workerService.track.rename({ ...options, newName: `*${extension}` })).rejects.toThrow('Invalid Name');
					await expect(workerService.track.rename({ ...options, newName: '//..*.' })).rejects.toThrow('Invalid Name');
					await expect(workerService.track.rename({ ...options, newName: 'none.invalid' })).rejects.toThrow(/Changing File extension not supported/);
					await expect(workerService.track.rename({ ...options, newName: track.fileName })).rejects.toThrow('File name already used in Destination');
					await expect(workerService.track.rename({ ...options, trackID: UNKNOWN_UUID })).rejects.toThrow('Track not found');
				});

				it('should handle fs errors', async () => {
					const mockFunction = vi.spyOn(fse, 'rename');
					mockFunction.mockImplementation(() => Promise.reject(new Error('Some fs error')));
					await expect(workerService.track.rename(options)).rejects.toThrow('File renaming failed');
					expect(mockFunction).toHaveBeenCalled();
					mockFunction.mockRestore();
				});

				it('should rename a track', async () => {
					const changes = await workerService.track.rename(options);
					expectChanges(changes, {
						foldersUpdate: 1,
						tracksUpdate: 1
					});
				});

				it('should update the folder dates', async () => {
					const folderID = track.folder.idOrFail();
					await workerService.track.rename(options);
					await expectFolderDatesInSync(orm, folderID);
				});
			});

			describe('remove tracks', () => {
				let track!: Track;
				let options: WorkerRequestRemoveTracks;

				beforeEach(async () => {
					track = await orm.Track.findOneOrFail({ where: { fileName: '2 - title 2 - artist 1.mp3' } });
					options = { rootID: mockRoot.id, trackIDs: [track.id] };
				});

				it('should handle invalid parameters', async () => {
					await expect(workerService.track.remove({ ...options, rootID: UNKNOWN_UUID })).rejects.toThrow('Root not found');
					await expect(workerService.track.remove({ ...options, trackIDs: [UNKNOWN_UUID] })).rejects.toThrow('Track not found');
				});

				it('should handle fs errors', async () => {
					const mockFunction = vi.spyOn(fse, 'move');
					mockFunction.mockImplementation(() => Promise.reject(new Error('Some fs error')));
					await expect(workerService.track.remove(options)).rejects.toThrow('Moving to Trash failed');
					expect(mockFunction).toHaveBeenCalled();
					mockFunction.mockRestore();
				});

				it('should remove a track', async () => {
					const changes = await workerService.track.remove({ rootID: mockRoot.id, trackIDs: [track.id] });
					expectChanges(changes, {
						foldersUpdate: 1,
						tracksRemoved: 1,
						albumsUpdate: 1,
						artistsUpdate: 1,
						genresUpdate: 1
					});
				});
			});

			describe('update tracks', () => {
				let track: Track;
				let options: WorkerRequestRefreshTracks;

				beforeEach(async () => {
					track = await orm.Track.findOneOrFail({ where: { fileName: '2 - title 2 - artist 1.mp3' } });
					options = { rootID: mockRoot.id, trackIDs: [track.id] };
				});

				it('should not refresh tracks with invalid parameters', async () => {
					await expect(workerService.track.refresh({ ...options, trackIDs: [UNKNOWN_UUID] })).rejects.toThrow('Track not found');
					await expect(workerService.track.refresh({ ...options, rootID: UNKNOWN_UUID })).rejects.toThrow('Root not found');
				});

				it('should refresh a track', async () => {
					const changes = await workerService.track.refresh(options);
					expectChanges(changes, { foldersUpdate: 1, tracksUpdate: 1 });
				});

				it('should refresh change an album type after track updates', async () => {
					const album = await orm.Album.oneOrFailFilter({ artist: 'artist 1', name: 'album 1' });
					expect(album.albumType).toBe(AlbumType.album);
					const tracks = await album.tracks.getItems();
					const req: WorkerRequestWriteTrackTags = {
						rootID: mockRoot.id,
						tags: []
					};
					for (const track of tracks) {
						const rawTag = await engine.audio.readRawTag(path.join(track.path, track.fileName));
						if (!rawTag) {
							throw new Error('Invalid Test Setup');
						}
						rawTag.frames.TXXX = [
							{ id: 'TXXX', value: { id: 'MusicBrainz Album Status', text: 'bootleg' } }
						];
						req.tags.push({ trackID: track.id, tag: rawTag });
					}
					const changes = await workerService.track.writeTags(req);
					expectChanges(changes, { foldersUpdate: 2, tracksUpdate: tracks.length, artistsUpdate: 1, albumsUpdate: 1 });
					const updatedAlbum = await orm.Album.oneOrFailFilter({ artist: 'artist 1', name: 'album 1' });
					expect(updatedAlbum.albumType).toBe(AlbumType.bootleg);
					const updatedArtist = await orm.Artist.oneOrFailFilter({ name: 'artist 1' });
					expect(updatedArtist.albumTypes).toContain(AlbumType.bootleg);
				});
				it('should refresh change an album artist after track updates', async () => {
					const album = await orm.Album.oneOrFailFilter({ artist: 'artist 1', name: 'album 1' });
					expect(album.albumType).toBe(AlbumType.album);
					const tracks = await album.tracks.getItems();
					const req: WorkerRequestWriteTrackTags = {
						rootID: mockRoot.id,
						tags: []
					};
					for (const track of tracks) {
						const rawTag = await engine.audio.readRawTag(path.join(track.path, track.fileName));
						if (!rawTag) {
							throw new Error('Invalid Test Setup');
						}
						rawTag.frames.TPE1 = [
							{ id: 'TPE1', value: { text: 'artist 5' } }
						];
						req.tags.push({ trackID: track.id, tag: rawTag });
					}
					const changes = await workerService.track.writeTags(req);
					expectChanges(changes, { foldersUpdate: 1, tracksUpdate: tracks.length, artistsUpdate: 2, albumsRemoved: 1, albumsNew: 1 });
					await orm.Album.oneOrFailFilter({ artist: 'artist 5', name: 'album 1' });
				});
			});
		});
	});
});
