import supertest from 'supertest';
import { describe, expect, beforeAll, afterAll, it } from 'vitest';
import { DBConfigs } from './mock/mock.config.js';
import { RequestMock } from './mock/mock.request.js';
import { apiPrefix, RestTest, roles, startRestTest, stopRestTest } from './mock/mock.rest.js';

const PARALLEL_CALLS = 16;

async function runInBatches(calls: Array<RequestMock>, run: (call: RequestMock) => supertest.Test): Promise<void> {
	for (let index = 0; index < calls.length; index += PARALLEL_CALLS) {
		await Promise.all(calls.slice(index, index + PARALLEL_CALLS).map(async call => run(call)));
	}
}

describe.each(DBConfigs)('REST with %o', db => {
	let test: RestTest;
	let request: RestTest['request'];
	let tokens: RestTest['tokens'];
	let apiSpec: RestTest['apiSpec'];
	let mocks: RestTest['mocks'];
	let mockCall: RestTest['mockCall'];

	beforeAll(async () => {
		test = await startRestTest(db);
		({ request, tokens, apiSpec, mocks, mockCall } = test);
	});

	afterAll(async () => {
		await stopRestTest(test);
	});

	describe('must fail', () => {
		it('should reject all invalid calls', async () => {
			const invalidMocks = mocks.filter(call => !call.valid);
			expect(invalidMocks.length).toBeGreaterThan(0);
			await runInBatches(invalidMocks, call => mockCall(call, call.expect, tokens.all));
		});
		it('should reject all calls without auth', async () => {
			const validNonAuthMocks = mocks.filter(call => call.roles.length > 0);
			expect(validNonAuthMocks.length).toBeGreaterThan(0);
			await runInBatches(validNonAuthMocks, call => mockCall(call, 401));
		});
		it.each(roles)('should reject all calls without role %s', async role => {
			const validRejectMocks = mocks.filter(call => call.roles.length > 0 && !call.roles.includes(role));
			expect(validRejectMocks.length).toBeGreaterThan(0);
			await runInBatches(validRejectMocks, call => mockCall(call, 401, tokens[role]));
		});
	});

	describe('token refresh', () => {
		it('should renew the jwt with the refresh token and rotate it', async () => {
			const login = await request.post(`${apiPrefix}auth/login`)
				.send({ username: 'all', password: 'all', client: 'supertest-tests', jwt: true });
			expect(login.status).toBe(200);
			expect(login.body.refreshToken).toBeDefined();

			const refreshed = await request.post(`${apiPrefix}auth/refresh`).send({ refreshToken: login.body.refreshToken });
			expect(refreshed.status).toBe(200);
			expect(apiSpec.findErrors(refreshed, 'post', '/auth/refresh')).toEqual([]);
			expect(refreshed.body.refreshToken).not.toBe(login.body.refreshToken);

			const session = await request.get(`${apiPrefix}session`).set('Authorization', `Bearer ${refreshed.body.jwt}`);
			expect(session.body.user?.name).toBe('all');
			const old = await request.get(`${apiPrefix}session`).set('Authorization', `Bearer ${login.body.jwt}`);
			expect(old.body.user).toBeUndefined();
		});

		it('should reject an invalid refresh token', async () => {
			const response = await request.post(`${apiPrefix}auth/refresh`).send({ refreshToken: 'invalid' });
			expect(response.status).toBe(401);
		});
	});
});
