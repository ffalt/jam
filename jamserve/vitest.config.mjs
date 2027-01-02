import os from "node:os";
import { defineConfig } from "vitest/config";
import typescriptSources from "./vitest.typescript.mjs";

const databaseTests = [
	"test/worker.*.test.ts",
	"test/rest.*.test.ts",
	"test/services.test.ts",
	"test/modules/orm/flush-cache.test.ts",
	"test/entity/metadata/metadata.lyrics-search.db.test.ts"
];

function databaseProject(dialect, options) {
	return {
		extends: true,
		test: {
			name: dialect,
			include: databaseTests,
			setupFiles: ["./test/vitest.db-setup.ts"],
			...options,
			env: { JAM_TEST_DIALECT: dialect, ...options?.env }
		}
	};
}

const projects = [
	{ extends: true, test: { name: "unit", include: ["test/**/*.test.ts"], exclude: databaseTests } },
	databaseProject("sqlite")
];

if (!process.env.DISABLE_POSTGRES_TEST) {
	projects.push(databaseProject("postgres", {
		globalSetup: ["./vitest.postgresSetup.mjs"],
		env: { PGOPTIONS: "-c synchronous_commit=off" }
	}));
}

export default defineConfig({
	plugins: [typescriptSources()],
	resolve: {
		// Same order as node, so "graphql" ("main": "index") is not loaded twice as index.mjs and index.js
		extensions: [".js", ".mjs", ".ts", ".json"]
	},
	test: {
		globals: true,
		environment: "node",
		setupFiles: ["./test/vitest.setup.ts"],
		globalSetup: ["./vitest.globalSetup.mjs"],
		testTimeout: 1_000_000,
		hookTimeout: 1_000_000,
		clearMocks: false,
		// postgres allows 100 connections by default and every worker opens up to 5
		maxWorkers: Math.min(12, os.availableParallelism()),
		projects,
		coverage: {
			provider: "v8",
			reportsDirectory: "coverage",
			reporter: ["clover", "json", "lcov", "text"],
			include: ["src/**/*.ts"],
			exclude: [
				"src/**/*.d.ts",
				"src/index.ts",
				"src/version.ts"
			]
		}
	}
});
