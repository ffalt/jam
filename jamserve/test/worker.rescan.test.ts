import { EngineService } from '../src/modules/engine/services/engine.service.js';
import path from 'node:path';
import fse from 'fs-extra';
import { WorkerService } from '../src/modules/engine/services/worker.service.js';
import { ensureTrailingPathSeparator } from '../src/utils/fs-utils.js';
import { DBConfigs } from './mock/mock.config.js';
import { Collection, EntityManager, Reference } from '../src/modules/orm/index.js';
import { Changes } from '../src/modules/engine/worker/changes.js';
import { Model } from 'sequelize';
import { describe, vi, expect, afterEach, it, beforeEach } from 'vitest';
import { MockRoot, validateMock, writeMockRoot } from './mock/mock.root.js';
import { expectChanges } from './mock/mock.changes.js';
import { Orm } from '../src/modules/engine/services/orm.service.js';
import { v4 } from 'uuid';
import { TrackUpdater } from '../src/modules/engine/worker/tasks/track.js';
import { ImageModule } from '../src/modules/image/image.module.js';
import { AudioModule } from '../src/modules/audio/audio.module.js';
import { writeMockTrack } from './mock/mock.track.js';
import { Logger } from '../src/utils/logger.js';
import { scanMockRoot, startWorkerTest, stopWorkerTest, WorkerTest } from './mock/mock.worker.js';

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

	describe('scan with mock data', () => {
		describe('scan with RootScanStrategy.auto', () => {
			beforeEach(async () => {
				mockRoot = await scanMockRoot(test);
			});

			it('should rescan', async () => {
				// Arrange

				// Act
				const changes = await workerService.root.refresh({ rootID: mockRoot.id });

				// Assert
				expectChanges(changes, {});
				await validateMock(mockRoot, workerService, orm);
			});
			it('should update folder stat dates on rescan', async () => {
				// Arrange
				const folder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], level: 1 });
				const modified = new Date('2001-02-03T04:05:06.000Z');
				await fse.utimes(folder.path, modified, modified);

				// Act
				const changes = await workerService.root.refresh({ rootID: mockRoot.id });

				// Assert
				expectChanges(changes, {}); // a directory date alone must not trigger a meta rebuild
				const updated = await orm.Folder.oneOrFailByID(folder.id);
				expect(updated.statModified.getTime()).toBe(modified.getTime());
			});
			it('should not load the collections of every folder on a rescan', async () => {
				// Arrange
				const folderCount = await orm.Folder.count({ where: { root: mockRoot.id } });
				expect(folderCount).toBeGreaterThan(3);
				const spy = vi.spyOn(Collection.prototype, 'getItems');

				// Act
				await workerService.root.refresh({ rootID: mockRoot.id });

				// Assert
				const calls = spy.mock.calls.length;
				spy.mockRestore();
				expect(calls).toBe(0); // it used to load children, tracks and artworks of every folder
			});
			it('should not mark an entity dirty when nullable values are unchanged', async () => {
				// Arrange
				const track = await orm.Track.findOneOrFail({ where: { root: mockRoot.id } });
				const tag = await track.tag.getOrFail();
				tag.albumSort = undefined;

				// Act
				const changed = orm.Tag.isChanged(tag);

				// Assert
				expect(changed).toBe(false);
			});
			it('should keep the tag row when a scan returns unchanged metadata', async () => {
				// Arrange
				const track = await orm.Track.findOneOrFail({ where: { root: mockRoot.id } });
				const tag = await track.tag.getOrFail();
				const tagID = tag.id;
				const updater = new TrackUpdater(orm, engine.audio, new Changes());

				// Act
				const changed = await updater.updateTrackValues(track, path.join(track.path, track.fileName));
				await orm.em.flush();

				// Assert
				expect(changed).toBe(false);
				const updatedTrack = await orm.Track.oneOrFailByID(track.id);
				expect((await updatedTrack.tag.getOrFail()).id).toBe(tagID);
			});
			it('should update an existing tag row when a file changed', async () => {
				// Arrange
				const folderMock = mockRoot.folders[0].folders[0];
				const trackMock = folderMock.tracks[0];
				const storedTrack = await orm.Track.findOneOrFail({
					where: { path: ensureTrailingPathSeparator(folderMock.path), fileName: trackMock.name }
				});
				const tagID = (await storedTrack.tag.getOrFail()).id;
				trackMock.artist = 'changed artist';
				await writeMockTrack(trackMock);

				// Act
				const changes = await workerService.root.refreshMeta({ rootID: mockRoot.id });

				// Assert
				expect(changes.tracks.updated.ids()).toEqual([storedTrack.id]);
				const tag = await (await orm.Track.oneOrFailByID(storedTrack.id)).tag.getOrFail();
				expect(tag.id).toBe(tagID);
				expect(tag.artist).toBe(trackMock.artist);
				expect(changes.artists.updated.size + changes.artists.added.size).toBeGreaterThan(0);
				expect(changes.albums.updated.size + changes.albums.added.size).toBeGreaterThan(0);
			});
			it('should remove a second track entry pointing at the same file', async () => {
				// Arrange: a duplicate as an earlier version of jam could leave behind
				const track = await orm.Track.findOneOrFail({ where: { fileName: '2 - title 2 - artist 1.mp3' } });
				const duplicate = orm.Track.create({
					name: track.name,
					fileName: track.fileName,
					path: track.path,
					fileSize: track.fileSize,
					statCreated: track.statCreated,
					statModified: track.statModified
				});
				await duplicate.folder.set(await track.folder.getOrFail());
				await duplicate.root.set(await track.root.getOrFail());
				await orm.Track.persistAndFlush(duplicate);
				expect(await orm.Track.count({ where: { fileName: track.fileName, path: track.path } })).toBe(2);

				// Act
				await workerService.root.refresh({ rootID: mockRoot.id });

				// Assert
				expect(await orm.Track.count({ where: { fileName: track.fileName, path: track.path } })).toBe(1);
			});
			it('should write new rows in batches', async () => {
				// Arrange: an empty root, then the whole library appears at once
				await fse.remove(mockRoot.path);
				await fse.ensureDir(mockRoot.path);
				await workerService.root.refresh({ rootID: mockRoot.id });
				await writeMockRoot(mockRoot);
				const bulk = vi.spyOn(Model, 'bulkCreate');
				const save = vi.spyOn(Model.prototype, 'save');

				// Act
				const changes = await workerService.root.refresh({ rootID: mockRoot.id });

				// Assert
				const bulkCalls = bulk.mock.calls.length;
				const saveCalls = save.mock.calls.length;
				bulk.mockRestore();
				save.mockRestore();
				const rows = changes.tracks.added.size + changes.folders.added.size + changes.artworks.added.size +
					changes.albums.added.size + changes.artists.added.size + changes.genres.added.size;
				expect(rows).toBeGreaterThan(20);
				expect(bulkCalls).toBeGreaterThan(0);
				// every new row used to need a statement of its own, which was more saves than rows
				expect(saveCalls).toBeLessThan(rows);
			});
			it('should split a large id list into several queries', async () => {
				// Arrange: more ids than fit into one IN(…) list
				const ids = Array.from({ length: 1200 }, () => v4());
				const spy = vi.spyOn(EntityManager.prototype, 'find');

				// Act
				const result = await orm.Track.findByIDs(ids);

				// Assert
				const calls = spy.mock.calls.length;
				spy.mockRestore();
				expect(result).toEqual([]);
				expect(calls).toBe(3); // 500 + 500 + 200
			});
			it('should not log track updates for unchanged tracks when refreshing metadata', async () => {
				// Arrange
				const info = vi.spyOn(Logger.prototype, 'info');

				// Act
				await workerService.root.refreshMeta({ rootID: mockRoot.id });

				// Assert
				const messages = info.mock.calls.map(call => call[0]);
				expect(messages).not.toContain('Updating Track');
				info.mockRestore();
			});
			it('should load each folder once when refreshing metadata', async () => {
				// Arrange
				const folderCount = await orm.Folder.count();
				const referenceSpy = vi.spyOn(Reference.prototype, 'getOrFail');

				// Act
				await workerService.root.refreshMeta({ rootID: mockRoot.id });

				// Assert
				const folderLoads = referenceSpy.mock.contexts
					.filter(context => (context as unknown as { field: { name: string } }).field.name === 'folder');
				expect(folderLoads.length).toBeLessThanOrEqual(folderCount);
				referenceSpy.mockRestore();
			});
			it('should not load track lists to link tracks when refreshing metadata', async () => {
				// Arrange
				const hasID = vi.spyOn(Collection.prototype, 'hasID');

				// Act
				await workerService.root.refreshMeta({ rootID: mockRoot.id });

				// Assert
				const fieldNames = hasID.mock.contexts.map(context => (context as unknown as { field: { name: string } }).field.name);
				expect(fieldNames).not.toContain('tracks');
				expect(fieldNames).not.toContain('albumTracks');
				hasID.mockRestore();
			});
			it('should skip unchanged writes when refreshing all metadata', async () => {
				// Arrange
				const save = vi.spyOn(Model.prototype, 'save');
				const bulkCreate = vi.spyOn(Model, 'bulkCreate');
				const destroy = vi.spyOn(Model, 'destroy');
				const instanceDestroy = vi.spyOn(Model.prototype, 'destroy');
				const update = vi.spyOn(Model, 'update');
				const clearImages = vi.spyOn(ImageModule.prototype, 'clearImageCacheByIDs');
				const clearAudio = vi.spyOn(AudioModule.prototype, 'clearCacheByIDs');

				// Act
				const changes = await workerService.root.refreshMeta({ rootID: mockRoot.id });

				// Assert
				expect({
					folders: changes.folders.updated.ids(),
					tracks: changes.tracks.updated.ids(),
					artists: changes.artists.updated.ids(),
					albums: changes.albums.updated.ids(),
					series: changes.series.updated.ids(),
					genres: changes.genres.updated.ids()
				}).toEqual({ folders: [], tracks: [], artists: [], albums: [], series: [], genres: [] });
				expect(save).not.toHaveBeenCalled();
				expect(bulkCreate).not.toHaveBeenCalled();
				expect(destroy).not.toHaveBeenCalled();
				expect(instanceDestroy).not.toHaveBeenCalled();
				expect(update).not.toHaveBeenCalled();
				expect(clearImages).not.toHaveBeenCalled();
				expect(clearAudio).not.toHaveBeenCalled();
				await validateMock(mockRoot, workerService, orm);

				save.mockRestore();
				bulkCreate.mockRestore();
				destroy.mockRestore();
				instanceDestroy.mockRestore();
				update.mockRestore();
				clearImages.mockRestore();
				clearAudio.mockRestore();
			});
		});
	});
});
