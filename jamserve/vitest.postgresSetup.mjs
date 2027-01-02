import pg from "pg";

async function runQueries(queries) {
	const client = new pg.Client({ host: process.env.JAM_DB_HOST ?? "localhost", port: 5432, database: "jamtest", user: "test", password: "test" });
	await client.connect();
	try {
		for (const query of queries) {
			await client.query(query);
		}
	} finally {
		await client.end();
	}
}

/*
	Every vitest worker uses its own schema, so the database tests can run in parallel.
*/
export default async function postgresSetup(project) {
	const schemas = Array.from({ length: project.vitest.config.maxWorkers }, (_, index) => `jamtest_w${index + 1}`);
	const dropSchemas = schemas.map(schema => `DROP SCHEMA IF EXISTS ${schema} CASCADE`);
	await runQueries([...dropSchemas, ...schemas.map(schema => `CREATE SCHEMA ${schema}`)]);
	return () => runQueries(dropSchemas);
}
