import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const testsDir = dirname(fileURLToPath(import.meta.url));

/** Project root: multi-industry-theme */
export const PROJECT_ROOT = resolve(testsDir, "..", "..");

export function projectPath(relativePath) {
	return resolve(PROJECT_ROOT, relativePath);
}

export function fileExists(relativePath) {
	return existsSync(projectPath(relativePath));
}

export function readText(relativePath) {
	return readFileSync(projectPath(relativePath), "utf8");
}

export function readJson(relativePath) {
	return JSON.parse(readText(relativePath));
}

export function listFiles(relativeDir, extension = null) {
	const root = projectPath(relativeDir);
	if (!existsSync(root)) return [];
	const files = [];
	const visit = (directory) => {
		for (const name of readdirSync(directory)) {
			const full = join(directory, name);
			const stat = statSync(full);
			if (stat.isDirectory()) {
				visit(full);
			} else if (!extension || name.endsWith(extension)) {
				files.push(full.replaceAll("\\", "/"));
			}
		}
	};
	visit(root);
	return files.sort();
}

export function makeEntry(id, data) {
	return {
		id,
		data,
		edit: new Proxy({}, { get: () => ({}) }),
	};
}

export function freezeData(value) {
	return JSON.parse(JSON.stringify(value));
}
