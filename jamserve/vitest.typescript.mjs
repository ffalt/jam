import path from "node:path";
import { API } from "@typescript/native/sync";

/*
	The ORM, REST and GraphQL decorators read the types emitted by emitDecoratorMetadata.
	Vite's own transform works per file and emits Object for imported enums and type aliases,
	so the sources are compiled with the TypeScript compiler, as in the production build.
*/
export default function typescriptSources() {
	const root = import.meta.dirname;
	const sourceDir = `${path.join(root, "src")}${path.sep}`;
	const configFile = path.join(root, "tsconfig.json");
	const snapshot = new API({ cwd: root }).createSnapshot({ openProjects: [configFile] });
	const { program } = snapshot.getConfiguredProject(configFile);

	return {
		name: "typescript-sources",
		enforce: "pre",
		transform(text, id) {
			const fileName = id.replace(/\?.*$/, "");
			if (!fileName.startsWith(sourceDir) || !fileName.endsWith(".ts")) {
				return;
			}
			const { outputFiles } = program.getJavaScriptEmit([fileName]);
			const outputs = new Map([...outputFiles].map(([name, file]) => [path.extname(name), file.text]));
			const map = JSON.parse(outputs.get(".map"));
			return {
				code: outputs.get(".js").replace(/\n\/\/# sourceMappingURL=.*\s*$/, "\n"),
				map: { ...map, sourceRoot: "", sources: [fileName], sourcesContent: [text] }
			};
		}
	};
}
