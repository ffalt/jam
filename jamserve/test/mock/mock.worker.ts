import path from 'node:path';
import fse from 'fs-extra';
import nock from 'nock';
import tmp from 'tmp';
import { expect } from 'vitest';
import { bindMockConfig, getTestContainer } from './mock.config.js';
import { validateMockRoot } from './mock.changes.js';
import { resetDatabase, waitEngineStart } from './mock.engine.js';
import { buildMockRoot, MockRoot, writeAndStoreMock } from './mock.root.js';
import { ENVConfigDB } from '../../src/modules/engine/services/config.service.js';
import { EngineService } from '../../src/modules/engine/services/engine.service.js';
import { Orm } from '../../src/modules/engine/services/orm.service.js';
import { WorkerService } from '../../src/modules/engine/services/worker.service.js';
import { RootScanStrategy } from '../../src/types/enums.js';
import { ensureTrailingPathSeparator } from '../../src/utils/fs-utils.js';

export interface WorkerTest {
	engine: EngineService;
	workerService: WorkerService;
	dir: tmp.DirResult;
	orm: Orm;
}

export async function startWorkerTest(db: ENVConfigDB): Promise<WorkerTest> {
	nock.cleanAll();
	const dir = tmp.dirSync();
	bindMockConfig(dir.name, db);
	const engine = getTestContainer().get(EngineService);
	engine.io.afterRefreshDelay = 500;
	await engine.init();
	await resetDatabase(engine.orm);
	await engine.start();
	await waitEngineStart(engine);
	return { engine, workerService: engine.io.workerService, dir, orm: engine.orm.fork() };
}

export async function stopWorkerTest({ engine, dir }: WorkerTest): Promise<void> {
	await engine.stop();
	await fse.remove(dir.name);
}

export async function scanMockRoot({ dir, workerService, orm }: WorkerTest): Promise<MockRoot> {
	const mediaPath = ensureTrailingPathSeparator(path.join(dir.name, 'audio'));
	await fse.mkdir(mediaPath);
	const mockRoot = buildMockRoot(mediaPath, 1, RootScanStrategy.auto);
	const changes = await writeAndStoreMock(mockRoot, workerService, orm);
	await validateMockRoot(mockRoot, changes, workerService, orm);
	return mockRoot;
}

export async function expectFolderDatesInSync(orm: Orm, folderID: string): Promise<void> {
	const folder = await orm.Folder.oneOrFailByID(folderID);
	const stat = await fse.stat(folder.path);
	expect(folder.statModified.getTime()).toBe(stat.mtime.getTime());
	expect(folder.statCreated.getTime()).toBe(stat.ctime.getTime());
}
