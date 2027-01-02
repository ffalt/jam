import { ConfigService, ENVConfig, ENVConfigDB } from '../../src/modules/engine/services/config.service.js';
import path from 'node:path';
import { ThirdPartyConfig } from '../../src/config/thirdparty.config.js';
import { Container, injectable } from 'inversify';

let testContainer: Container;

export function getTestContainer(): Container {
	return testContainer;
}

const workerID = Number(process.env.VITEST_POOL_ID ?? 1);

export const postgresSchema = `jamtest_w${workerID}`;

export const SqliteConfig: ENVConfigDB = { dialect: 'sqlite', name: 'jamtest' };

const PostgresConfig: ENVConfigDB = {
	dialect: 'postgres',
	name: 'jamtest',
	schema: postgresSchema,
	host: process.env.JAM_DB_HOST ?? 'localhost',
	port: 5432,
	user: 'test',
	password: 'test'
};

// empty outside of the database projects, so a database test missing in vitest.config.mjs fails with "No test suite found"
export const DBConfigs: Array<ENVConfigDB> = [SqliteConfig, PostgresConfig].filter(db => db.dialect === process.env.JAM_TEST_DIALECT);

export function bindMockConfig(dataPath: string, db: ENVConfigDB, withAdmin: boolean = true): void {
	@injectable()
	class MockConfigService implements ConfigService {
		env: ENVConfig = {
			domain: 'http://localhost:4141',
			host: '0.0.0.0',
			port: 4141 + workerID,
			minPasswordLength: 10,
			jwt: { maxAge: 800_000, refreshMaxAge: 1_600_000, secret: 'secret' },
			session: { proxy: false, maxAge: 800_000, absoluteMaxAge: 3_200_000, secret: 'secret', secure: false, allowedCookieDomains: [] },
			db,
			paths: { data: dataPath, frontend: './static/jamberry' },
			lyrics: { writeSidecar: false }
		};

		rateLimits = {
			frontend: {
				windowMs: 60 * 60 * 1000, // 60 minutes
				limit: 60_000 // max 60000 requests per windowMs
			},
			api: {
				windowMs: 60 * 60 * 1000, // 60 minutes
				limit: 60_000 // max 60000 requests per windowMs
			},
			subsonic: {
				windowMs: 60 * 60 * 1000, // 60 minutes
				limit: 60_000 // max 60000 requests per windowMs
			},
			docs: {
				windowMs: 60 * 60 * 1000, // 60 minutes
				limit: 60_000 // max 60000 requests per windowMs
			},
			graphql: {
				windowMs: 60 * 60 * 1000, // 60 minutes
				limit: 60_000 // max 60000 requests per windowMs
			},
			login: {
				windowMs: 60 * 60 * 1000, // 60 minutes
				limit: 60_000 // max 60000 login attempts per windowMs
			}
		};

		firstStart = {
			adminUser: withAdmin ? { name: 'admin', pass: 'admin', mail: 'admin@localhost' } : undefined,
			roots: []
		};

		tools = ThirdPartyConfig;

		validateSecrets = (): void => {
			// nop
		};

		validateSecret(_envName: string, _secret: string, _weakSecrets: Array<string>): void {
			// nop
		}

		validateSessionCookieSecure(): void {
			// nop
		}

		getDataPath(parts: Array<string>): string {
			return path.join(this.env.paths.data, ...parts);
		}
	}

	testContainer = new Container({ defaultScope: 'Singleton', autobind: true });
	testContainer.bind<ConfigService>(ConfigService).to(MockConfigService).inSingletonScope();
}
