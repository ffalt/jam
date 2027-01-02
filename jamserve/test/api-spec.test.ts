import supertest from 'supertest';
import { describe, expect, it } from 'vitest';
import { OpenAPIObject } from '../src/modules/deco/builder/openapi-helpers.js';
import { ApiSpec } from './mock/mock.api-spec.js';

const spec: OpenAPIObject = {
	openapi: '3.0.0',
	info: { title: 'test', version: '1' },
	paths: {
		'/item/{id}.{format}': {
			get: { responses: { 200: { description: 'item', content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } } } } }
		}
	},
	components: { schemas: { Item: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } } }
};

describe('ApiSpec', () => {
	const findErrors = (response: { status?: number; type?: string; body?: unknown }, method = 'get', path = '/item/{id}.{format}'): Array<string> =>
		new ApiSpec(spec).findErrors({ status: 200, type: 'application/json', body: { id: 'a' }, ...response } as supertest.Response, method, path);

	it('should accept a valid response', () => {
		expect(findErrors({})).toEqual([]);
	});

	it.each([
		['a missing property', { body: {} }, 'required property'],
		['a wrong type', { body: { id: 1 } }, 'must be string'],
		['an undocumented status', { status: 201 }, 'has no schema'],
		['an undocumented content type', { type: 'text/html' }, 'has no schema']
	])('should report %s', (_name, response, message) => {
		expect(findErrors(response)).toEqual([expect.stringContaining(message)]);
	});

	it('should report an undocumented method or path', () => {
		expect(findErrors({}, 'post')).toHaveLength(1);
		expect(findErrors({}, 'get', '/other')).toHaveLength(1);
	});
});
