import { EngineService } from '../../src/modules/engine/services/engine.service.js';
import { OrmService } from '../../src/modules/engine/services/orm.service.js';
import { ORM } from '../../src/modules/orm/index.js';
import { postgresSchema } from './mock.config.js';

export async function waitEngineStart(engine: EngineService): Promise<void> {
	function wait(callback: () => void): void {
		if (engine.io.scanning) {
			setTimeout(() => {
				wait(callback);
			}, 100);
		} else {
			callback();
		}
	}

	return new Promise(resolve => {
		wait(resolve);
	});
}

let postgresSchemaCreated = false;

/*
	Creating the schema is the slowest part of a postgres test, so it is done once per test file
	and only the rows are removed afterwards. Sqlite starts with a new database file every time.
	Sequelize's own drop gets slow with many schemas, it searches the foreign keys of each table.
*/
export async function resetDatabase(ormService: OrmService): Promise<void> {
	const { sequelize } = (ormService as unknown as { orm: ORM }).orm;
	if (sequelize.getDialect() !== 'postgres') {
		await ormService.drop();
		return;
	}
	if (postgresSchemaCreated) {
		const tables = Object.values(sequelize.models).map(model => {
			const { schema, tableName } = model.getTableName() as { schema: string; tableName: string };
			return `"${schema}"."${tableName}"`;
		});
		await sequelize.query(`TRUNCATE ${tables.join(', ')} CASCADE`);
	} else {
		await sequelize.query(`DROP SCHEMA ${postgresSchema} CASCADE; CREATE SCHEMA ${postgresSchema}`);
		await ormService.start();
		postgresSchemaCreated = true;
	}
	ormService.start = async () => Promise.resolve();
}
