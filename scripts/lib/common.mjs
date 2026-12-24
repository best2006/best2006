import { createHash, randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";

export function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function toPosix(filePath) {
	return filePath.split(sep).join("/");
}

export function issue(code, path, message) {
	return { severity: "error", code, path, message };
}

export function summarizeIssues(issues, severity = "error") {
	return issues
		.filter((entry) => entry.severity === severity)
		.map((entry) => `${entry.code}: ${entry.path}: ${entry.message}`);
}

export function addError(issues, code, path, message) {
	issues.push({ severity: "error", code, path, message });
}

export function addWarning(issues, code, path, message) {
	issues.push({ severity: "warning", code, path, message });
}

export function canonicalize(value) {
	if (Array.isArray(value)) {
		return value.map(canonicalize);
	}
	if (isRecord(value)) {
		const result = {};
		for (const key of Object.keys(value).sort()) {
			result[key] = canonicalize(value[key]);
		}
		return result;
	}
	return value;
}

export function canonicalJson(value) {
	return JSON.stringify(canonicalize(value));
}

export function jsonText(value) {
	return `${JSON.stringify(value, null, 2)}\n`;
}

export function sha256Hex(value) {
	return createHash("sha256").update(value).digest("hex");
}

export function sha256Tagged(value) {
	return `sha256:${sha256Hex(value)}`;
}

export function readJson(filePath) {
	return JSON.parse(readFileSync(filePath, "utf8"));
}

export function readJsonIfExists(filePath) {
	if (!existsSync(filePath)) return null;
	return readJson(filePath);
}

export function readTextIfExists(filePath) {
	return existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
}

export function writeFileAtomic(filePath, content) {
	mkdirSync(dirname(filePath), { recursive: true });
	const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temporaryPath, content, { encoding: "utf8", flag: "wx" });
		renameSync(temporaryPath, filePath);
	} catch (error) {
		if (existsSync(temporaryPath)) rmSync(temporaryPath, { force: true });
		throw error;
	}
}

export function isPathInside(parent, candidate) {
	const parentResolved = resolve(parent);
	const candidateResolved = resolve(candidate);
	const rel = relative(parentResolved, candidateResolved);
	return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && !rel.includes(`..${sep}`));
}

export function isSafeRelativeReference(reference) {
	if (typeof reference !== "string" || reference.length === 0) return false;
	if (reference.includes("\\") || reference.startsWith("/")) return false;
	if (/^[A-Za-z]:/.test(reference)) return false;
	const segments = reference.split("/");
	return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

export function listFilesRecursive(directory, options = {}) {
	const excludedDirectories = new Set(options.excludedDirectories ?? []);
	const files = [];
	function visit(current) {
		for (const entry of readdirSync(current, { withFileTypes: true })) {
			const absolutePath = join(current, entry.name);
			if (entry.isDirectory()) {
				if (excludedDirectories.has(entry.name)) continue;
				visit(absolutePath);
			} else if (entry.isFile()) {
				files.push(absolutePath);
			}
		}
	}
	visit(resolve(directory));
	return files.sort((left, right) => toPosix(left).localeCompare(toPosix(right)));
}

export function listJsonFiles(directory, options = {}) {
	return listFilesRecursive(directory, options).filter((filePath) => extname(filePath) === ".json");
}

export function parseCliArgs(argv, specification = {}) {
	const valueOptions = new Set(specification.valueOptions ?? []);
	const flags = new Set(specification.flags ?? []);
	const parsed = { _: [] };
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === "--") {
			parsed._.push(...argv.slice(index + 1));
			break;
		}
		if (!argument.startsWith("--")) {
			parsed._.push(argument);
			continue;
		}
		const equalsIndex = argument.indexOf("=");
		const name = equalsIndex === -1 ? argument.slice(2) : argument.slice(2, equalsIndex);
		if (valueOptions.has(name)) {
			const value =
				equalsIndex === -1 ? argv[(index += 1)] : argument.slice(equalsIndex + 1);
			if (value === undefined || value.startsWith("--")) {
				throw new Error(`Option --${name} requires a value`);
			}
			parsed[name] = value;
			continue;
		}
		if (flags.has(name)) {
			if (equalsIndex !== -1) {
				throw new Error(`Flag --${name} does not accept a value`);
			}
			parsed[name] = true;
			continue;
		}
		throw new Error(`Unknown option --${name}`);
	}
	return parsed;
}

export function printIssues(issues, stream = process.stderr) {
	for (const entry of issues) {
		stream.write(`[${entry.severity}] ${entry.code} ${entry.path}: ${entry.message}\n`);
	}
}
