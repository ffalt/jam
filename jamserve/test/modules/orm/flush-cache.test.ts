import tmp from 'tmp';
import fse from 'fs-extra';
import { Transaction } from 'sequelize';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindMockConfig, DBConfigs, getTestContainer } from '../../mock/mock.config.js';
import { resetDatabase } from '../../mock/mock.engine.js';
import { OrmService } from '../../../src/modules/engine/services/orm.service.js';
import { ConfigService } from '../../../src/modules/engine/services/config.service.js';
import { Settings } from '../../../src/entity/settings/settings.js';

describe.each(DBConfigs)('EntityManager.flush cache with %o', db => {
	const where = { section: 'flush-cache' };
	let dir: tmp.DirResult;
	let ormService: OrmService;
	let settings: Settings;

	beforeEach(async () => {
		dir = tmp.dirSync();
		bindMockConfig(dir.name, db);
		ormService = getTestContainer().get(OrmService);
		await ormService.init(getTestContainer().get(ConfigService));
		await resetDatabase(ormService);
		await ormService.start();
		const orm = ormService.fork();
		settings = orm.Settings.create({ ...where, data: '{}', version: 'old' });
		await orm.Settings.persistAndFlush(settings);
	});

	afterEach(async () => {
		vi.restoreAllMocks();
		await ormService.stop();
		await fse.remove(dir.name);
	});

	const readBeforeCommit = (read: () => Promise<unknown>): void => {
		const commit = Transaction.prototype.commit;
		vi.spyOn(Transaction.prototype, 'commit').mockImplementationOnce(async function (this: Transaction) {
			await read();
			await commit.call(this);
		});
	};

	it('should not keep an outdated entity read while an update is committed', async () => {
		const writer = ormService.fork();
		settings.version = 'new';
		readBeforeCommit(() => ormService.fork().Settings.findOne({ where }));

		await writer.Settings.persistAndFlush(settings);

		const stored = await ormService.fork().Settings.findOneOrFail({ where });
		expect(stored.version).toBe('new');
	});

	it.each([
		['entity', async () => ormService.fork().Settings.removeAndFlush(settings)],
		['query', async () => ormService.fork().Settings.removeByQueryAndFlush({ where })]
	])('should not keep an entity read while its removal by %s is committed', async (_name, remove) => {
		readBeforeCommit(() => ormService.fork().Settings.findOneByID(settings.id));

		await remove();

		expect(await ormService.fork().Settings.findOneByID(settings.id)).toBeUndefined();
	});
});
