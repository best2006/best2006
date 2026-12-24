import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function readJson(filePath) {
	return JSON.parse(readFileSync(filePath, "utf8"));
}

export function writeJson(filePath, value, spaces = 2) {
	mkdirSync(dirname(filePath), { recursive: true });
	writeFileSync(filePath, `${JSON.stringify(value, null, spaces)}\n`, "utf8");
}

export function mutateJson(filePath, mutator) {
	const value = readJson(filePath);
	mutator(value);
	writeJson(filePath, value);
	return value;
}

export function createWorkspace(testContext, options = {}) {
	const root = mkdtempSync(join(tmpdir(), "ver01-"));
	testContext.after(() => rmSync(root, { recursive: true, force: true }));
	if (options.pack !== false) {
		cpSync(
			join(PROJECT_ROOT, "industry-packs", "advertising"),
			join(root, "industry-packs", "advertising"),
			{ recursive: true },
		);
	}
	if (options.base === true) {
		const target = join(root, "seed", "base.seed.json");
		mkdirSync(dirname(target), { recursive: true });
		cpSync(join(PROJECT_ROOT, "seed", "base.seed.json"), target);
	}
	return root;
}

export function packDirFor(root) {
	return join(root, "industry-packs", "advertising");
}

export function runCli(scriptName, args = [], options = {}) {
	return spawnSync(
		process.execPath,
		[join(PROJECT_ROOT, "scripts", scriptName), ...args],
		{
			cwd: options.cwd ?? PROJECT_ROOT,
			encoding: "utf8",
			env: {
				...process.env,
				npm_config_user_agent: process.env.npm_config_user_agent ?? "npm/11.21.3",
			},
			windowsHide: true,
			maxBuffer: 16 * 1024 * 1024,
		},
	);
}

export function parseCliJson(result) {
	try {
		return JSON.parse(result.stdout);
	} catch (error) {
		throw new Error(
			`CLI stdout is not JSON (status ${result.status}): ${error instanceof Error ? error.message : String(error)}\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
		);
	}
}

export function readText(filePath) {
	return readFileSync(filePath, "utf8");
}

export function fileExists(filePath) {
	return existsSync(filePath);
}
