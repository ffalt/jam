import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const tscPath = fileURLToPath(new URL("bin/tsc", import.meta.resolve("@typescript/native/package.json")));
const compiler = spawn(process.execPath, [tscPath, "--watch", "--preserveWatchOutput", "--pretty"], { stdio: ["ignore", "pipe", "inherit"] });
let server;
let isRestarting = false;

function startServer() {
	isRestarting = false;
	server = spawn(process.execPath, ["./dist/index.js"], { stdio: "inherit" });
}

function restartServer() {
	if (isRestarting) {
		return;
	}
	if (!server || server.exitCode !== null || server.signalCode !== null) {
		startServer();
		return;
	}
	isRestarting = true;
	server.once("exit", startServer);
	server.kill();
}

function shutdown() {
	server?.removeListener("exit", startServer);
	server?.kill();
	compiler.kill();
	process.exit();
}

function handleCompilerOutput(line) {
	console.log(line);
	if (line.includes("Found 0 errors")) {
		restartServer();
	}
}

createInterface({ input: compiler.stdout }).on("line", handleCompilerOutput);
compiler.on("exit", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
