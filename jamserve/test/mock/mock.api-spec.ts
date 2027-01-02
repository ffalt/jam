import { Ajv } from 'ajv';
import supertest from 'supertest';
import { OpenAPIObject } from '../../src/modules/deco/builder/openapi-helpers.js';

export class ApiSpec {
	private readonly ajv = new Ajv({ allErrors: true, strict: false, validateFormats: false });

	constructor(spec: OpenAPIObject) {
		this.ajv.addSchema(spec, 'openapi');
	}

	private static getContent(response: supertest.Response): unknown {
		if (response.type === 'application/json') {
			return response.body;
		}
		// supertest delivers every image type as a buffer, also svg
		return Buffer.isBuffer(response.body) ? response.body.toString() : response.text;
	}

	findErrors(response: supertest.Response, method: string, apiPath: string): Array<string> {
		const location = ['paths', apiPath, method, 'responses', String(response.status), 'content', response.type, 'schema'];
		const pointer = location.map(part => encodeURIComponent(part.replaceAll('~', '~0').replaceAll('/', '~1'))).join('/');
		const validate = this.ajv.getSchema(`openapi#/${pointer}`);
		if (!validate) {
			return [`${method} ${apiPath} has no schema for status ${response.status} with type "${response.type}"`];
		}
		void validate(ApiSpec.getContent(response));
		return (validate.errors ?? []).map(error => `${method} ${apiPath} ${error.instancePath} ${error.message}`);
	}
}
