import path from "node:path";
import ts from "typescript";

/*
	The ORM, REST and GraphQL decorators read the types emitted by emitDecoratorMetadata.
	Vite's own transform works per file and emits Object for imported enums and type aliases,
	so the sources are compiled with the TypeScript compiler, as in the production build.
*/
export default function typescriptSources() {
	const root = import.meta.dirname;
	const sourceDir = `${path.join(root, "src")}${path.sep}`;
	const config = ts.getParsedCommandLineOfConfigFile(path.join(root, "tsconfig.json"), { sourceMap: true }, {
		...ts.sys,
		onUnRecoverableConfigFileDiagnostic(diagnostic) {
			throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
		}
	});
	const fileNames = new Set(config.fileNames);
	const sources = new Map();
	function readSource(fileName) {
		if (!sources.has(fileName)) {
			sources.set(fileName, { text: ts.sys.readFile(fileName), version: 0 });
		}
		return sources.get(fileName);
	}
	const service = ts.createLanguageService({
		...ts.sys,
		useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
		getCompilationSettings: () => config.options,
		getCurrentDirectory: () => root,
		getDefaultLibFileName: ts.getDefaultLibFilePath,
		getScriptFileNames: () => [...fileNames],
		getScriptVersion: fileName => String(sources.get(fileName)?.version ?? 0),
		getScriptSnapshot(fileName) {
			const { text } = readSource(fileName);
			return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
		}
	});

	return {
		name: "typescript-sources",
		enforce: "pre",
		transform(text, id) {
			const fileName = id.replace(/\?.*$/, "");
			if (!fileName.startsWith(sourceDir) || !fileName.endsWith(".ts")) {
				return;
			}
			fileNames.add(fileName);
			const known = readSource(fileName);
			if (known.text !== text) {
				sources.set(fileName, { text, version: known.version + 1 });
			}
			const { outputFiles } = service.getEmitOutput(fileName);
			const code = outputFiles.find(file => file.name.endsWith(".js")).text;
			const map = JSON.parse(outputFiles.find(file => file.name.endsWith(".js.map")).text);
			return {
				code: code.replace(/\n\/\/# sourceMappingURL=.*\s*$/, "\n"),
				map: { ...map, sourceRoot: "", sources: [fileName], sourcesContent: [text] }
			};
		}
	};
}
