import nock from 'nock';
import tmp from 'tmp';
import fse from 'fs-extra';
import supertest from 'supertest';
import TestAgent from 'supertest/lib/agent.js';
import { expect } from 'vitest';
import { Server } from '../../src/modules/server/server.js';
import { OpenAPIObject } from '../../src/modules/deco/builder/openapi-helpers.js';
import { ENVConfigDB } from '../../src/modules/engine/services/config.service.js';
import { JAMAPI_URL_VERSION } from '../../src/modules/engine/rest/version.js';
import { UserRole } from '../../src/types/enums.js';
import { ApiSpec } from './mock.api-spec.js';
import { bindMockConfig, getTestContainer } from './mock.config.js';
import { resetDatabase, waitEngineStart } from './mock.engine.js';
import { MockRequests, RequestMock } from './mock.request.js';

export const apiPrefix = `/jam/${JAMAPI_URL_VERSION}/`;
export const roles = [UserRole.admin, UserRole.podcast, UserRole.upload, UserRole.stream];

export interface RestTest {
	server: Server;
	dir: tmp.DirResult;
	request: TestAgent<supertest.Test>;
	tokens: Record<string, string>;
	apiSpec: ApiSpec;
	mocks: Array<RequestMock>;
	validMocks: Array<RequestMock>;
	mockCall: (mock: RequestMock, expected: number, token?: string, binary?: boolean) => supertest.Test;
}

export async function startRestTest(db: ENVConfigDB): Promise<RestTest> {
	nock.cleanAll();
	const dir = tmp.dirSync();
	bindMockConfig(dir.name, db, false);
	const server = getTestContainer().get(Server);
	await server.init();
	await server.engine.init();
	await resetDatabase(server.engine.orm);
	await server.engine.start();
	await server.start();
	await waitEngineStart(server.engine);
	const orm = server.engine.orm.fork();

	const request = supertest(`http://${server.configService.env.host}:${server.configService.env.port}`);

	await server.engine.user.createUser(orm, 'all', 'all@localhost', 'all', true, true, true, true);
	const response = await request.post(`${apiPrefix}auth/login`)
		.send({ username: 'all', password: 'all', client: 'supertest-tests', jwt: true });
	if (response.status !== 200) {
		throw new Error(`Invalid Test Setup, Login failed ${response.text}`);
	}
	const tokens: Record<string, string> = { all: response.body.jwt };

	for (const role of roles) {
		await server.engine.user.createUser(
			orm,
			role,
			`${role}@localhost`,
			role,
			role === UserRole.admin,
			role === UserRole.stream,
			role === UserRole.upload,
			role === UserRole.podcast
		);
		const res2 = await request.post(`${apiPrefix}auth/login`)
			.send({ username: role, password: role, client: 'supertest-tests', jwt: true });
		if (res2.status !== 200) {
			throw new Error(`Invalid Test Setup, Login failed ${res2.text}`);
		}
		tokens[role] = res2.body.jwt;
	}

	const schema = server.docs.getOpenApiSchema();
	const apiSpec = new ApiSpec(JSON.parse(schema) as OpenAPIObject);

	const get = (mock: RequestMock, expected: number, token?: string, binary?: boolean): supertest.Test => {
		let url = apiPrefix + mock.apiName;
		if (mock.params) {
			const split = mock.apiName.split('/');
			let api = split.at(-1) ?? '';
			for (const [key, value] of Object.entries(mock.params)) {
				api = api.replace(`{${key}}`, () => encodeURIComponent(String(value)));
			}
			if (api.trim().length === 0) {
				expected = 404;
			}
			split[split.length - 1] = api;
			url = apiPrefix + split.join('/');
		}
		const message = JSON.stringify({ url, message: token ? undefined : 'should fail of missing auth', mock }, undefined, '\t');
		return request.get(url)
			.query(mock.data)
			.set('Authorization', token ? `Bearer ${token}` : '')
			.expect(response => {
				if (response.status !== expected) {
					console.error(message + JSON.stringify(response.text));
				}
				expect(response.status).toBe(expected);
				if (expected === 200 && !binary && process.env.API_SPEC_TEST !== 'false') {
					expect(apiSpec.findErrors(response, mock.method, `/${mock.apiName}`)).toEqual([]);
				}
			});
	};
	const post = (mock: RequestMock, expected: number, token?: string, binary?: boolean): supertest.Test => {
		let url = apiPrefix + mock.apiName;
		if (mock.params) {
			const split = mock.apiName.split('/');
			let api = split.at(-1) ?? '';
			for (const [key, value] of Object.entries(mock.params)) {
				api = api.replace(`{${key}}`, () => String(value));
			}
			if (api.trim().length === 0) {
				expected = 404;
			}
			split[split.length - 1] = api;
			url = apiPrefix + split.join('/');
		}
		const message = JSON.stringify({ url, message: token ? undefined : 'should fail of missing auth', mock }, undefined, '\t');
		return request.post(url)
			.query({})
			.send(mock.data)
			.set('Authorization', token ? `Bearer ${token}` : '')
			.expect(res => {
				if (res.status !== expected) {
					console.error(message + JSON.stringify(res.text));
				}
				expect(res.status).toBe(expected);
				if (expected === 200 && !binary && process.env.API_SPEC_TEST !== 'false') {
					expect(apiSpec.findErrors(res, mock.method, `/${mock.apiName}`)).toEqual([]);
				}
			});
	};
	const mockCall: RestTest['mockCall'] = (mock, expected, token, binary) =>
		(mock.method === 'get' ? get(mock, expected, token, binary) : post(mock, expected, token, binary));
	const mocks = await MockRequests.generateRequestMocks(JSON.parse(schema) as OpenAPIObject);
	const validMocks: Array<RequestMock> = [];
	for (const call of mocks) {
		if (call.valid && validMocks.every(c => c.apiName !== call.apiName)) {
			validMocks.push(call);
		}
	}
	return { server, dir, request, tokens, apiSpec, mocks, validMocks, mockCall };
}

export async function stopRestTest({ server, dir }: RestTest): Promise<void> {
	await server.engine.stop();
	await server.stop();
	await fse.remove(dir.name);
}
