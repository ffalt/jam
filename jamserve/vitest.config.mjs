import { defineConfig } from "vitest/config";
import typescriptSources from "./vitest.typescript.mjs";

export default defineConfig({
	plugins: [typescriptSources()],
	resolve: {
		// Same order as node, so "graphql" ("main": "index") is not loaded twice as index.mjs and index.js
		extensions: [".js", ".mjs", ".ts", ".json"]
	},
	test: {
		globals: true,
		environment: "node",
		include: ["test/**/*.test.ts"],
		setupFiles: ["./test/vitest.setup.ts"],
		globalSetup: ["./vitest.globalSetup.mjs"],
		testTimeout: 1_000_000,
		hookTimeout: 1_000_000,
		clearMocks: false,
		fileParallelism: false,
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
