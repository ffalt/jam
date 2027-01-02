import path from 'node:path';
import fse from 'fs-extra';
import { WorkerService } from '../src/modules/engine/services/worker.service.js';
import { ArtworkImageType, FolderType } from '../src/types/enums.js';
import { DBConfigs } from './mock/mock.config.js';
import { Folder } from '../src/entity/folder/folder.js';
import { mockNock, mockNockURL } from './mock/mock.nock.js';
import { Artwork } from '../src/entity/artwork/artwork.js';
import { describe, vi, expect, afterEach, it, beforeEach } from 'vitest';
import { WorkerRequestCreateArtwork, WorkerRequestDownloadArtwork, WorkerRequestMoveArtworks, WorkerRequestRemoveArtwork, WorkerRequestRenameArtwork, WorkerRequestReplaceArtwork } from '../src/modules/engine/services/worker/worker.types.js';
import { mockImage, writeMockImage } from './mock/mock.image.js';
import { MockRoot } from './mock/mock.root.js';
import { expectChanges } from './mock/mock.changes.js';
import { Orm } from '../src/modules/engine/services/orm.service.js';
import { v4 } from 'uuid';
import { expectFolderDatesInSync, scanMockRoot, startWorkerTest, stopWorkerTest, WorkerTest } from './mock/mock.worker.js';

const UNKNOWN_UUID = v4();

describe.each(DBConfigs)('WorkerService with %o', db => {
	let test: WorkerTest;
	let workerService: WorkerService;
	let orm: Orm;
	let mockRoot: MockRoot;

	beforeEach(async () => {
		test = await startWorkerTest(db);
		({ workerService, orm } = test);
	});

	afterEach(async () => {
		await stopWorkerTest(test);
	});

	describe('process worker tasks', () => {
		beforeEach(async () => {
			mockRoot = await scanMockRoot(test);
		});

		describe('artwork tasks', () => {
			describe('move artworks', () => {
				let folder!: Folder;
				let artwork!: Artwork;
				let options: WorkerRequestMoveArtworks;

				beforeEach(async () => {
					artwork = await orm.Artwork.oneOrFailFilter({ name: 'front.png' });
					folder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], folderTypes: [FolderType.album], artist: 'artist 1', album: 'album 1' });
					options = { rootID: mockRoot.id, artworkIDs: [artwork.id], newParentID: folder.id };
				});

				it('should handle invalid parameters', async () => {
					await expect(workerService.artwork.move({ ...options, newParentID: artwork.folder.idOrFail() })).rejects.toThrow('File name is already used in folder');
					await expect(workerService.artwork.move({ ...options, rootID: UNKNOWN_UUID })).rejects.toThrow('Root not found');
					await expect(workerService.artwork.move({ ...options, artworkIDs: [UNKNOWN_UUID] })).rejects.toThrow('Artwork not found');
					await expect(workerService.artwork.move({ ...options, newParentID: UNKNOWN_UUID })).rejects.toThrow('Destination Folder not found');
				});

				it('should move artworks', async () => {
					const oldFolderID = artwork.folder.idOrFail();
					let changes = await workerService.artwork.move({ rootID: mockRoot.id, artworkIDs: [artwork.id], newParentID: folder.id });
					expectChanges(changes, {
						foldersUpdate: 2,
						artworksUpdate: 1
					});
					changes = await workerService.artwork.move({ rootID: mockRoot.id, artworkIDs: [artwork.id], newParentID: oldFolderID });
					expectChanges(changes, {
						foldersUpdate: 2,
						artworksUpdate: 1
					});
				});
			});

			describe('rename artworks', () => {
				let artwork!: Artwork;
				let options: WorkerRequestRenameArtwork;

				beforeEach(async () => {
					artwork = await orm.Artwork.oneOrFailFilter({ name: 'front.png' });
					options = { rootID: mockRoot.id, artworkID: artwork.id, newName: '' };
				});

				it('should handle invalid parameters', async () => {
					const artwork = await orm.Artwork.oneOrFailFilter({ name: 'front.png' });
					const extension = path.extname(artwork.name);
					await expect(workerService.artwork.rename({ ...options, newName: '' })).rejects.toThrow('Invalid Name');
					await expect(workerService.artwork.rename({ ...options, newName: '.' })).rejects.toThrow('Invalid Name');
					await expect(workerService.artwork.rename({ ...options, newName: '.. ' })).rejects.toThrow('Invalid Name');
					await expect(workerService.artwork.rename({ ...options, newName: '/' })).rejects.toThrow('Invalid Name');
					await expect(workerService.artwork.rename({ ...options, newName: '\\' })).rejects.toThrow('Invalid Name');
					await expect(workerService.artwork.rename({ ...options, newName: `*${extension}` })).rejects.toThrow('Invalid Name');
					await expect(workerService.artwork.rename({ ...options, newName: '//..*.' })).rejects.toThrow('Invalid Name');
					await expect(workerService.artwork.rename({ ...options, newName: 'none.invalid' })).rejects.toThrow(/Changing File extension not supported/);
					await expect(workerService.artwork.rename({ ...options, newName: artwork.name })).rejects.toThrow('File name already used in Destination');
					await expect(workerService.artwork.rename({ ...options, artworkID: UNKNOWN_UUID, newName: `valid${extension}` })).rejects.toThrow('Artwork not found');
				});

				it('should handle fs errors', async () => {
					const extension = path.extname(artwork.name);
					const mockFunction = vi.spyOn(fse, 'rename');
					mockFunction.mockImplementation(() => Promise.reject(new Error('Some fs error')));
					await expect(workerService.artwork.rename({ ...options, newName: `valid${extension}` })).rejects.toThrow('File renaming failed');
					expect(mockFunction).toHaveBeenCalled();
					mockFunction.mockRestore();
				});

				it('should rename an artwork', async () => {
					const extension = path.extname(artwork.name);
					const changes = await workerService.artwork.rename({ ...options, newName: `valid${extension}` });
					expectChanges(changes, { foldersUpdate: 1, artworksUpdate: 1 });
				});
			});

			describe('remove artworks', () => {
				let artwork!: Artwork;
				let options: WorkerRequestRemoveArtwork;

				beforeEach(async () => {
					artwork = await orm.Artwork.oneOrFailFilter({ name: 'front.png' });
					options = { rootID: mockRoot.id, artworkID: artwork.id };
				});

				it('should handle invalid parameters', async () => {
					await expect(workerService.artwork.remove({ ...options, rootID: UNKNOWN_UUID })).rejects.toThrow('Root not found');
					await expect(workerService.artwork.remove({ ...options, artworkID: UNKNOWN_UUID })).rejects.toThrow('Artwork not found');
				});

				it('should handle fs errors', async () => {
					const mockFunction = vi.spyOn(fse, 'move');
					mockFunction.mockImplementation(() => Promise.reject(new Error('Some fs error')));
					await expect(workerService.artwork.remove(options)).rejects.toThrow('Moving to Trash failed');
					expect(mockFunction).toHaveBeenCalled();
					mockFunction.mockRestore();
				});

				it('should remove an artwork', async () => {
					const changes = await workerService.artwork.remove(options);
					expectChanges(changes, {
						foldersUpdate: 1,
						artworksRemoved: 1
					});
				});
			});

			describe('download artworks', () => {
				let folder: Folder;
				let options: WorkerRequestDownloadArtwork;

				beforeEach(async () => {
					folder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], folderTypes: [FolderType.album], artist: 'artist 1', album: 'album 1' });
					options = { rootID: mockRoot.id, folderID: folder.id, types: [ArtworkImageType.front], artworkURL: '' };
				});

				it('should handle invalid parameters', async () => {
					await expect(workerService.artwork.download({ ...options, artworkURL: '' })).rejects.toThrow('Invalid URL');
					await expect(workerService.artwork.download({ ...options, artworkURL: 'http://127.0.0.1/somefile.png' })).rejects.toThrow(/127\.0\.0\.1.*is not allowed/);
					await expect(workerService.artwork.download({ ...options, folderID: UNKNOWN_UUID, artworkURL: mockNockURL('nonexisting.png') })).rejects.toThrow('Folder not found');
					const scope = mockNock()
						.get('/invalid').reply(200, '', { 'Content-Type': '' });
					await expect(workerService.artwork.download({ ...options, artworkURL: mockNockURL('invalid') })).rejects
						.toThrow('Downloaded file is not a valid image: Input file contains unsupported image format');
					expect(scope.isDone()).toBe(true); // 'No request has been made'
				});

				it('should handle 404s', async () => {
					const scope = mockNock()
						.get('/nonexisting.png').reply(404);
					await expect(workerService.artwork.download({ ...options, artworkURL: mockNockURL('nonexisting.png') })).rejects.toThrow('Unexpected Response Not Found');
					expect(scope.isDone()).toBe(true); // 'No request has been made'
				});

				it('should download', async () => {
					const image = await mockImage('png');
					const scope = mockNock()
						.get('/image.png').reply(200, image.buffer, { 'Content-Type': image.mime });
					const changes = await workerService.artwork.download({ ...options, artworkURL: mockNockURL('image.png') });
					expect(scope.isDone()).toBe(true); // 'No request has been made'
					expectChanges(changes, { foldersUpdate: 1, artworksNew: 1 });
				});
			});

			describe('create artworks', () => {
				let folder: Folder;
				let options: WorkerRequestCreateArtwork;
				let importFile: string;

				beforeEach(async () => {
					folder = await orm.Folder.oneOrFailFilter({ rootIDs: [mockRoot.id], folderTypes: [FolderType.album], artist: 'artist 1', album: 'album 1' });
					importFile = path.resolve(mockRoot.path, 'import');
					await writeMockImage(importFile, 'png');
					options = { rootID: mockRoot.id, folderID: folder.id, types: [ArtworkImageType.front], artworkFilename: importFile };
				});

				it('should handle invalid parameters', async () => {
					await expect(workerService.artwork.create({ ...options, artworkFilename: '' })).rejects.toThrow('Invalid Artwork File Name');
					await expect(workerService.artwork.create({ ...options, rootID: UNKNOWN_UUID })).rejects.toThrow('Root not found');
					await expect(workerService.artwork.create({ ...options, folderID: UNKNOWN_UUID })).rejects.toThrow('Folder not found');
				});

				it('should handle fs errors', async () => {
					const mockFunction = vi.spyOn(fse, 'copy');
					mockFunction.mockImplementation(() => Promise.reject(new Error('Some fs error')));
					await expect(workerService.artwork.create(options)).rejects.toThrow('Importing artwork failed');
					expect(mockFunction).toHaveBeenCalled();
					mockFunction.mockRestore();
				});

				it('should handle image errors', async () => {
					const invalidImageFile = path.resolve(mockRoot.path, 'invalid');
					await fse.writeFile(invalidImageFile, 'INVALID');
					await expect(workerService.artwork.create({ ...options, artworkFilename: invalidImageFile })).rejects.toThrow('Image Format invalid/not known');
				});

				it('should create an artwork', async () => {
					const changes = await workerService.artwork.create(options);
					expectChanges(changes, { foldersUpdate: 1, artworksNew: 1 });
					expect((await orm.Artwork.oneOrFailByID(changes.artworks.added.ids()[0])).name).toBe('front.png');
				});

				it('should update the folder dates', async () => {
					await workerService.artwork.create(options);
					await expectFolderDatesInSync(orm, folder.id);
				});

				it('should create & auto name an artwork', async () => {
					const changes = await workerService.artwork.create({ ...options, types: [] });
					expectChanges(changes, { foldersUpdate: 1, artworksNew: 1 });
					expect((await orm.Artwork.oneOrFailByID(changes.artworks.added.ids()[0])).name).toBe('cover.png');
				});

				it('should create & auto unique name an artwork', async () => {
					let changes = await workerService.artwork.create({ ...options, types: [] });
					expectChanges(changes, { foldersUpdate: 1, artworksNew: 1 });
					expect((await orm.Artwork.oneOrFailByID(changes.artworks.added.ids()[0])).name).toBe('cover.png');
					changes = await workerService.artwork.create({ ...options, types: [] });
					expectChanges(changes, { foldersUpdate: 1, artworksNew: 1 });
					expect((await orm.Artwork.oneOrFailByID(changes.artworks.added.ids()[0])).name).toBe('cover-2.png');
				});
			});

			describe('replace artworks', () => {
				let artwork: Artwork;
				let options: WorkerRequestReplaceArtwork;
				let importFile: string;

				beforeEach(async () => {
					artwork = await orm.Artwork.oneOrFailFilter({ name: 'front.png' });
					importFile = path.resolve(mockRoot.path, 'import');
					await writeMockImage(importFile, 'jpeg');
					options = { rootID: mockRoot.id, artworkID: artwork.id, artworkFilename: importFile };
				});

				it('should handle invalid parameters', async () => {
					await expect(workerService.artwork.replace({ ...options, artworkFilename: '' })).rejects.toThrow('Invalid Artwork File Name');
					await expect(workerService.artwork.replace({ ...options, rootID: UNKNOWN_UUID })).rejects.toThrow('Root not found');
					await expect(workerService.artwork.replace({ ...options, artworkID: UNKNOWN_UUID })).rejects.toThrow('Artwork not found');
				});

				it('should handle fs errors', async () => {
					const mockFunction = vi.spyOn(fse, 'copy');
					mockFunction.mockImplementation(() => Promise.reject(new Error('Some fs error')));
					await expect(workerService.artwork.replace(options)).rejects.toThrow('Importing artwork failed');
					expect(mockFunction).toHaveBeenCalled();
					mockFunction.mockRestore();
				});

				it('should handle image errors', async () => {
					const invalidImageFile = path.resolve(mockRoot.path, 'invalid');
					await fse.writeFile(invalidImageFile, 'INVALID');
					await expect(workerService.artwork.replace({ ...options, artworkFilename: invalidImageFile })).rejects.toThrow('Image Format invalid/not known');
				});

				it('should replace an artwork', async () => {
					const changes = await workerService.artwork.replace(options);
					expectChanges(changes, { artworksUpdate: 1 });
					const result = await orm.Artwork.oneOrFailByID(changes.artworks.updated.ids()[0]);
					expect(result.name).toBe('front.jpeg');
				});
			});
		});
	});
});
