import 'vitest';

declare module 'vitest' {
	interface Matchers<R> {
		toSatisfyApiSpec(): R;
		toSatisfySchemaInApiSpec(schemaName: string): R;
	}
}
