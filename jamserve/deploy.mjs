import fse from "fs-extra";
import { exec } from "node:child_process";

async function spawnNPM() {
	return new Promise((resolve, reject) => {
		exec("npm i -q", {
			cwd: "./deploy"
		}, (error, stdout) => {
			console.log(stdout);
			if (error) {
				reject(error);
			} else {
				resolve();
			}
		});
	});
}

async function start() {
	console.log("Cleanup output path \"deploy\"");
	await fse.remove("deploy");
	console.log("Create output path \"deploy\"");
	await fse.ensureDir("deploy");
	console.log("Create production package.json");
	const pack = await fse.readJSON("package.json");
	const result = {
		name: pack.name,
		version: pack.version,
		author: pack.author,
		description: pack.description,
		license: pack.license,
		type: pack.type,
		repository: pack.repository,
		scripts: {
			start: "node dist/index.js"
		},
		engines: pack.engines,
		overrides: pack.overrides,
		allowScripts: pack.allowScripts,
		dependencies: pack.dependencies
	};
	await fse.writeJson("deploy/package.json", result, { spaces: 2 });
	console.log("Create production package-lock.json");
	await spawnNPM();
	console.log("Copy software files");
	await fse.copy("dist", "deploy/dist");
	console.log("Copy static files");
	await fse.copy("static", "deploy/static");
	console.log("Cleanup \"deploy/node_modules\"");
	await fse.remove("deploy/node_modules");
	console.log("done.");
}

function handleError(error) {
	console.log(error);
	process.exit(1);
}

start()
	.then(() => {
		process.exit(0);
	})
	.catch(handleError);
