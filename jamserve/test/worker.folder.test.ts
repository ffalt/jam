import { EngineService } from '../src/modules/engine/services/engine.service.js';
import path from 'node:path';
import fse from 'fs-extra';
import { WorkerService } from '../src/modules/engine/services/worker.service.js';
import { FolderType } from '../src/types/enums.js';
import { randomString } from '../src/utils/random.js';
import { DBConfigs } from './mock/mock.config.js';
import { waitEngineStart } from './mock/mock.engine.js';
import { Folder } from '../src/entity/folder/folder.js';
import { WorkerRequestMode } from '../src/modules/engine/services/io/io.types.js';
import { Changes } from '../src/modules/engine/worker/changes.js';
import { describe, vi, expect, afterEach, it, beforeEach } from 'vitest';
import { WorkerRequestRefreshFolders } from '../src/modules/engine/services/worker/worker.types.js';
import { MockRoot, validateMock } from './mock/mock.root.js';
import { writeMockFolder } from './mock/mock.folder.js';
import { expectChanges } from './mock/mock.changes.js';
import { Orm } from '../src/modules/engine/services/orm.service.js';
import { v4 } from 'uuid';
import { expectFolderDatesInSync, scanMockRoot, startWorkerTest, stopWorkerTest, WorkerTest } from './mock/mock.worker.js';

const UNKNOWN_UUID = v4();

describe.each(DBConfigs)('WorkerService with %o', db => {
	let test: WorkerTest;
	let engine: EngineService;
	let workerService: WorkerService;
	let orm: Orm;
	let mockRoot: MockRoot;

	beforeEach(async () => {
		test = await startWorkerTest(db);
		({ engine, workerService, orm } = test);
	});

	afterEach(async () => {
		await stopWorkerTest(test);
	});

	const findWithParent = async (folders: Array<Folder>): Promise<Folder | undefined> => {
		for (const f of folders) {
			if (await f.parent.get()) {
				return f;
			}
		}
		return;
	};

	const testRename = async (folder: Folder, newName: string): Promise<Folder | undefined> => {
		const trackCount = await orm.Track.countFilter({ childOfID: folder.id });
		const folderCount = await orm.Folder.countFilter({ childOfID: folder.id });
		await workerService.folder.rename({ rootID: mockRoot.id, folderID: folder.id, newName });
		const updatedFolder = await orm.Folder.oneOrFailByID(folder.id);
		const all = await orm.Folder.findFilter({ childOfID: updatedFolder.id });
		expect(folderCount).toBe(all.length); //  `Folder count does not match: ${updatedFolder.path}`
		for (const f of all) {
			expect(await fse.pathExists(f.path)).toBe(true); // `Folder does not exists: ${f.path}`
		}
		const tracks = await orm.Track.findFilter({ childOfID: updatedFolder.id });
		expect(trackCount).toBe(tracks.length); // `Track count does not match: ${updatedFolder.path}`
		for (const track of tracks) {
			expect(await fse.pathExists(path.join(track.path, track.fileName))).toBe(true); // `Track does not exist: ${path.join(track.path, track.fileName)}`
		}
		return updatedFolder;
	};

	describe('process worker tasks', () => {
		beforeEach(async () => {
			mockRoot = await scanMockRoot(test);
		});

		describe('request queue', () => {
			it('should run every queued request, in order', async () => {
				// Arrange
				const done: Array<string> = [];
				const ids = Array.from({ length: 25 }, (_, nr) => engine.io.newRequest(
					WorkerRequestMode.refreshRoot,
					async () => {
						done.push(`job${nr}`);
						return new Changes();
					},
					{ rootID: mockRoot.id }
				).id);

				// Act
				await waitEngineStart(engine);

				// Assert
				expect(done).toEqual(Array.from({ length: 25 }, (_, nr) => `job${nr}`));
				for (const id of ids) {
					expect(engine.io.getAdminChangeQueueInfoStatus(id).error).toBeUndefined();
				}
			});

			it('should keep running when a request fails', async () => {
				// Arrange
				const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
				const done: Array<string> = [];
				const failing = engine.io.newRequest(
					WorkerRequestMode.refreshRoot,
					async () => Promise.reject(new Error('Some worker error')),
					{ rootID: mockRoot.id }
				).id;
				engine.io.newRequest(
					WorkerRequestMode.refreshRoot,
					async () => {
						done.push('after');
						return new Changes();
					},
					{ rootID: mockRoot.id }
				);

				try {
					// Act
					await waitEngineStart(engine);

					// Assert
					expect(engine.io.getAdminChangeQueueInfoStatus(failing).error).toBe('Some worker error');
					expect(done).toEqual(['after']);
				} finally {
					consoleErrorSpy.mockRestore();
				}
			});
		});

		describe('folder tasks', () => {
			describe('create folders', () => {
				it('should handle invalid parameters', async () => {
					const folders = await orm.Folder.find({ where: { root: mockRoot.id } });
					const folder = folders.at(0);
					if (!folder) {
						throw new Error('Invalid Test Setup');
					}
					await expect(workerService.folder.create({ rootID: mockRoot.id, parentID: folder.id, name: '' })).rejects.toThrow('Invalid Directory Name');
					await expect(workerService.folder.create({ rootID: mockRoot.id, parentID: folder.id, name: '.' })).rejects.toThrow('Invalid Directory Name');
					await expect(workerService.folder.create({ rootID: mockRoot.id, parentID: folder.id, name: '//..*.' })).rejects.toThrow('Invalid Directory Name');
					await expect(workerService.folder.create({ rootID: mockRoot.id, parentID: UNKNOWN_UUID, name: 'valid' })).rejects.toThrow('Destination Folder not found');

					const child = await findWithParent(folders);
					if (!child) {
						throw new Error('Invalid Test Setup');
					}
					const parentID = child.parent.idOrFail();
					await expect(workerService.folder.create({ rootID: mockRoot.id, parentID, name: path.basename(child.path) })).rejects.toThrow('Folder name already used in Destination');
				});

				it('should create a folder', async () => {
					const parent = await orm.Folder.findOneOrFail({ where: { root: mockRoot.id } });
					const changes = await workerService.folder.create({ rootID: mockRoot.id, parentID: parent.id, name: randomString(10) });
					expectChanges(changes, {
						foldersUpdate: 1,
						foldersNew: 1
					});
				});

				it('should update the parent folder dates', async () => {
					const parent = await orm.Folder.findOneOrFail({ where: { root: mockRoot.id } });
					await workerService.folder.create({ rootID: mockRoot.id, parentID: parent.id, name: randomString(10) });
					await expectFolderDatesInSync(orm, parent.id);
				});
			});

			describe('rename folders', () => {
				let folder!: Folder;

				beforeEach(async () => {
					folder = await orm.Folder.findOneOrFail({ where: { root: mockRoot.id } });
				});

				it('should handle invalid parameters', async () => {
					await expect(workerService.folder.rename({ rootID: mockRoot.id, folderID: folder.id, newName: '' })).rejects.toThrow('Invalid Directory Name');
					await expect(workerService.folder.rename({ rootID: mockRoot.id, folderID: folder.id, newName: '.' })).rejects.toThrow('Invalid Directory Name');
					await expect(workerService.folder.rename({ rootID: mockRoot.id, folderID: folder.id, newName: '//..*.' })).rejects.toThrow('Invalid Directory Name');
					await expect(workerService.folder.rename({ rootID: mockRoot.id, folderID: folder.id, newName: path.basename(folder.path) })).rejects.toThrow('Folder name already used in Destination');
					await expect(workerService.folder.rename({ rootID: mockRoot.id, folderID: UNKNOWN_UUID, newName: 'valid' })).rejects.toThrow('Folder not found');
				});

				it('should handle fs errors', async () => {
					const mockFunction = vi.spyOn(fse, 'rename');
					mockFunction.mockImplementation(() => Promise.reject(new Error('Some fs error')));
					await expect(workerService.folder.rename({ rootID: mockRoot.id, folderID: folder.id, newName: 'valid' })).rejects.toThrow('Folder renaming failed');
					expect(mockFunction).toHaveBeenCalled();
					mockFunction.mockRestore();
				});

				it('should rename and update all folder & track paths', async () => {
					const folderIds = await orm.Folder.findIDs({ where: { root: mockRoot.id } });
					if (folderIds.length === 0) {
						throw new Error('Invalid Test Setup');
					}

					for (const id of folderIds) {
						const folder = await orm.Folder.oneOrFailByID(id);
						if (!folder.parent.id()) {
							continue;
						}
						const name = path.basename(folder.path);
						const updatedFolder = await testRename(folder, `${name}_renamed`);
						if (updatedFolder) {
							await testRename(updatedFolder, name);
						}
					}
				});
			});

			describe('remove folders', () => {
				let rootFolder!: Folder;
				let artistFolder!: Folder;

				beforeEach(async () => {
					rootFolder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], level: 0 });
					artistFolder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], artist: 'artist 1', folderTypes: [FolderType.artist] });
				});

				it('should not remove root folders', async () => {
					await expect(workerService.folder.remove({ rootID: mockRoot.id, folderIDs: [rootFolder.id] })).rejects.toThrow('Root folder can not be deleted');
				});

				it('should handle fs errors', async () => {
					const mockFunction = vi.spyOn(fse, 'move'); // mock move, since we don't delete, but move to trash folder
					mockFunction.mockImplementation(() => Promise.reject(new Error('Some fs error')));
					await expect(workerService.folder.remove({ rootID: mockRoot.id, folderIDs: [artistFolder.id] })).rejects.toThrow('Folder removing failed');
					expect(mockFunction).toHaveBeenCalled();
					mockFunction.mockRestore();
				});

				it('should remove folders', async () => {
					const folderCount = (await orm.Folder.countFilter({ childOfID: artistFolder.id })) + 1;
					const artworkCount = await orm.Artwork.countFilter({ childOfID: artistFolder.id });
					const trackCount = await orm.Track.countFilter({ childOfID: artistFolder.id });
					const albumCount = await orm.Album.countFilter({ artist: 'artist 1' });
					const changes = await workerService.folder.remove({ rootID: mockRoot.id, folderIDs: [artistFolder.id] });
					expectChanges(changes, {
						tracksRemoved: trackCount,
						foldersUpdate: 1,
						foldersRemoved: folderCount,
						artistsRemoved: 2,	// ['artist 1', 'artist 1 with another artist']
						albumsRemoved: albumCount,
						artworksRemoved: artworkCount,
						genresUpdate: 3
					});
					// restore the folder and rescan
					const mockFolder = mockRoot.folders.find(f => f.name === 'artist 1');
					if (mockFolder) {
						await writeMockFolder(mockFolder);
					}
					const restorechanges = await workerService.root.refresh({ rootID: mockRoot.id });
					expectChanges(restorechanges, {
						tracksNew: trackCount,
						foldersNew: folderCount,
						artistsNew: 2,
						albumsNew: albumCount,
						artworksNew: artworkCount
					});
				});
			});

			describe('move folders', () => {
				let rootFolder!: Folder;
				let artistFolder!: Folder;
				let albumFolder!: Folder;
				let album2Folder!: Folder;

				beforeEach(async () => {
					rootFolder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], level: 0 });
					albumFolder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], album: 'album 3', level: 2, artist: 'artist 1' });
					album2Folder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], folderTypes: [FolderType.album], artist: 'artist 2', album: 'album 1' });
					artistFolder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], folderTypes: [FolderType.artist], artist: 'artist 2' });
				});

				it('should not move folders with invalid parameters', async () => {
					await expect(workerService.folder.move({ rootID: mockRoot.id, newParentID: rootFolder.id, folderIDs: [rootFolder.id] })).rejects.toThrow('Folder cannot be moved to itself');
					await expect(workerService.folder.move({ rootID: mockRoot.id, newParentID: rootFolder.id, folderIDs: [artistFolder.id] })).rejects.toThrow('Folder name already used in Destination');
					await expect(workerService.folder.move({ rootID: mockRoot.id, newParentID: artistFolder.id, folderIDs: [rootFolder.id] })).rejects.toThrow('Root folder can not be moved');
					await expect(workerService.folder.move({ rootID: mockRoot.id, newParentID: artistFolder.id, folderIDs: [artistFolder.id] })).rejects.toThrow('Folder cannot be moved to itself');
					await expect(workerService.folder.move({ rootID: mockRoot.id, newParentID: artistFolder.id, folderIDs: [album2Folder.id] })).rejects.toThrow('Folder name already used in Destination');
					await expect(workerService.folder.move({ rootID: mockRoot.id, newParentID: UNKNOWN_UUID, folderIDs: [albumFolder.id] })).rejects.toThrow('Destination Folder not found');
					await expect(workerService.folder.move({ rootID: mockRoot.id, newParentID: artistFolder.id, folderIDs: [UNKNOWN_UUID] })).rejects.toThrow('Folder not found');
				});

				it('should handle fs errors', async () => {
					const mockFunction = vi.spyOn(fse, 'move');
					mockFunction.mockImplementation(() => Promise.reject(new Error('Some fs error')));
					await expect(workerService.folder.move({ rootID: mockRoot.id, newParentID: artistFolder.id, folderIDs: [albumFolder.id] })).rejects.toThrow('Folder moving failed');
					expect(mockFunction).toHaveBeenCalled();
					mockFunction.mockRestore();
				});

				it('should move folders', async () => {
					const trackCount = await orm.Track.countFilter({ childOfID: albumFolder.id });
					const artworkCount = await orm.Artwork.countFilter({ childOfID: albumFolder.id });
					const oldParentID = albumFolder.parent.id();
					if (!oldParentID) {
						throw new Error('Invalid Test Setup');
					}
					let changes = await workerService.folder.move({ rootID: mockRoot.id, newParentID: artistFolder.id, folderIDs: [albumFolder.id] });
					expectChanges(changes, {
						foldersUpdate: 5, // 3 = the multialbum with 2 childs, 1 = the old parent, 1 = the new parent
						artworksUpdate: artworkCount,
						tracksUpdate: trackCount
					});
					// move it back
					changes = await workerService.folder.move({ rootID: mockRoot.id, newParentID: oldParentID, folderIDs: [albumFolder.id] });
					expectChanges(changes, {
						foldersUpdate: 5,
						artworksUpdate: artworkCount,
						tracksUpdate: trackCount
					});
				});
			});

			describe('refresh folders', () => {
				let rootFolder!: Folder;
				let artistFolder!: Folder;
				let albumFolder!: Folder;
				let options: WorkerRequestRefreshFolders;

				beforeEach(async () => {
					rootFolder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], level: 0 });
					artistFolder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], name: mockRoot.folders[0].name });
					albumFolder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], name: mockRoot.folders[0].folders[0].name });
					options = { rootID: mockRoot.id, folderIDs: [rootFolder.id], withMetadata: false };
				});

				it('should not refresh folders with invalid parameters', async () => {
					await expect(workerService.folder.refresh({ ...options, folderIDs: [UNKNOWN_UUID] })).rejects.toThrow('Folder not found');
					await expect(workerService.folder.refresh({ ...options, rootID: UNKNOWN_UUID })).rejects.toThrow('Root not found');
				});
				it('should  refresh a folder', async () => {
					const changes = await workerService.folder.refresh(options);
					expectChanges(changes, { foldersUpdate: 1 });
				});
				it('should rebuild the metadata of a sub folder without touching the rest of the root', async () => {
					const trackCount = mockRoot.folders[0].folders[0].tracks.length;

					const changes = await workerService.folder.refresh({ rootID: mockRoot.id, folderIDs: [albumFolder.id], withMetadata: true });

					expect(changes.tracks.updated.size).toBe(trackCount);
					expect(changes.tracks.added.size).toBe(0);
					expect(changes.tracks.removed.size).toBe(0);
					await validateMock(mockRoot, workerService, orm);
				});
				it('should pick up a removed track and update the parent folders', async () => {
					const removedTrack = mockRoot.folders[0].folders[0].tracks[0];
					const trackCountBefore = (await orm.Folder.oneOrFailByID(artistFolder.id)).albumTrackCount ?? 0;
					await fse.remove(removedTrack.path);

					const changes = await workerService.folder.refresh({ rootID: mockRoot.id, folderIDs: [albumFolder.id], withMetadata: false });

					expect(changes.tracks.removed.size).toBe(1);
					expect(changes.folders.updated.hasID(artistFolder.id)).toBe(true);
					expect(changes.folders.updated.hasID(rootFolder.id)).toBe(true);
					const refetched = await engine.orm.fork().Folder.oneOrFailByID(artistFolder.id);
					expect(refetched.albumTrackCount).toBe(trackCountBefore - 1);
				});
			});
		});
	});
});
