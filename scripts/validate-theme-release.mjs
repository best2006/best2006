#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { computeManifestHash } from "./lib/pack-validator.mjs";

export const RELEASE_RECORD_RELATIVE_PATH = "infra/releases/commercial-theme.json";
export const THEME_ID = "commercial-theme";
export const THEME_VERSION = "1.0.0";
export const SCHEMA_VERSION = 1;

export const ENTRY_GROUPS = Object.freeze({
	layouts: "src/layouts",
	components: "src/components",
	theme: "src/theme",
	i18n: "src/i18n",
	pages: "src/pages",
	siteConfig: "site-config",
});

const ENTRY_GROUP_IDS = Object.freeze(Object.keys(ENTRY_GROUPS));

export const REQUIRED_CAPABILITIES = Object.freeze([
	"theme.tokens",
	"theme.preferences",
	"theme.module-visibility",
	"theme.route-rules",
	"i18n.locales",
	"navigation.site-chrome",
	"content.rendering",
	"content.filtering",
	"forms.inquiry",
	"seo.metadata",
	"pages.commercial-storefront",
	"site.brand-config",
]);

export const VERSION_OUTPUT_PATHS = Object.freeze([
	"src/industry/routes.manifest.json",
	"src/industry/active.json",
	"seed/seed.json",
	"infra/version-matrix.json",
]);

const EXCLUDED_DIRECTORY_NAMES = new Set([
	"node_modules",
	".astro",
	"dist",
	".wrangler",
	".cloudflare",
	".git",
	".emdash",
	"uploads",
	".vite",
	".cache",
	"coverage",
	"logs",
]);

const EXCLUDED_PATH_PREFIXES = Object.freeze(["src/pages/api/"]);

export const DIGEST_POLICY = Object.freeze({
	algorithm: "SHA-256",
	pathFormat: "posix-relative-to-project-root",
	pathOrder: "ascending-code-unit",
	serialization:
		"for each sorted path: <path>\\0<sha256-hex>\\n; SHA-256 over UTF-8 concatenation",
	includes: Object.freeze([
		"src/layouts/**",
		"src/components/**",
		"src/theme/**",
		"src/i18n/**",
		"src/pages/**",
		"site-config/**",
	]),
	excludes: Object.freeze([
		"node_modules/**",
		".astro/**",
		"dist/**",
		".wrangler/**",
		".cloudflare/**",
		".git/**",
		".emdash/**",
		"uploads/**",
		".vite/**",
		".cache/**",
		"coverage/**",
		"logs/**",
		"src/pages/api/**",
		"local databases: *.db, *.db-*, *.sqlite, *.sqlite3, *.duckdb, *.mdb",
		"logs: *.log",
		"secrets: .env, .env.*, .dev.vars, .dev.vars.*, *.pem, *.key, *.p12, *.pfx, *.secret, *.secrets",
		"OS metadata: .DS_Store, Thumbs.db",
		"release record itself: infra/releases/commercial-theme.json",
	]),
});

const ALLOWED_DEVELOPMENT_STATUSES = new Set([
	"development",
	"diagnostic-build",
	"pre-release",
]);

const FORBIDDEN_ACCEPTANCE_STATUSES = new Set([
	"accepted",
	"approved",
	"passed",
	"qa-accepted",
	"qa-approved",
	"released",
	"production",
	"verified",
]);

const helpText = `Usage: node scripts/validate-theme-release.mjs [options]

Validate the Commercial Theme release record, its declared entries,
compatibility pins, file hashes, capabilities, and reproducible sourceDigest.

Options:
  --root <path>  Project root (default: current working directory)
  --check        Verify without writing (default mode is also read-only)
  --update       Recompute entries, file hashes, and sourceDigest, then verify
  --json         Print a machine-readable result
  --help         Show this help

The sourceDigest algorithm is fixed:
  1. Walk the declared theme source roots with explicit exclusions.
  2. Sort relative POSIX paths by ascending UTF-16 code unit.
  3. Hash each file with SHA-256.
  4. Concatenate "<path>\\0<sha256-hex>\\n" for every file.
  5. SHA-256 the UTF-8 concatenation and prefix the result with "sha256:".
`;

function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addError(errors, code, path, message) {
	errors.push({ severity: "error", code, path, message });
}

function toPosix(filePath) {
	return filePath.split(sep).join("/");
}

function compareCodeUnits(left, right) {
	return left < right ? -1 : left > right ? 1 : 0;
}

function isSafeRelativePath(value) {
	if (typeof value !== "string" || value.length === 0) return false;
	if (value.includes("\\") || value.startsWith("/") || /^[A-Za-z]:/.test(value)) return false;
	return value
		.split("/")
		.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function isExcludedRelativePath(relativePath) {
	const lower = relativePath.toLowerCase();
	if (lower === RELEASE_RECORD_RELATIVE_PATH) return true;
	if (EXCLUDED_PATH_PREFIXES.some((prefix) => lower.startsWith(prefix))) return true;
	if (lower.startsWith("logs/") || lower.includes("/logs/")) return true;
	const segments = lower.split("/");
	if (segments.some((segment) => EXCLUDED_DIRECTORY_NAMES.has(segment))) return true;
	const base = segments[segments.length - 1];
	if (base === ".env" || base.startsWith(".env.")) return true;
	if (base === ".dev.vars" || base.startsWith(".dev.vars.")) return true;
	if (base === ".ds_store" || base === "thumbs.db") return true;
	if (
		/\.log$/.test(base) ||
		/\.(?:pem|key|p12|pfx|secret|secrets)$/.test(base) ||
		/\.(?:db|db-.*|sqlite|sqlite3|sqlite-.*|duckdb|mdb)$/.test(base)
	) {
		return true;
	}
	return false;
}

function walkDirectory(projectRoot, relativeDirectory, files) {
	const absoluteDirectory = join(projectRoot, ...relativeDirectory.split("/"));
	let entries;
	try {
		entries = readdirSync(absoluteDirectory, { withFileTypes: true });
	} catch (error) {
		if (error && error.code === "ENOENT") return false;
		throw error;
	}
	for (const entry of entries) {
		const relativePath = `${relativeDirectory}/${entry.name}`;
		if (entry.isDirectory()) {
			if (EXCLUDED_DIRECTORY_NAMES.has(entry.name.toLowerCase())) continue;
			walkDirectory(projectRoot, relativePath, files);
		} else if (entry.isFile()) {
			if (!isExcludedRelativePath(relativePath)) files.push(relativePath);
		}
	}
	return true;
}

export function listThemeSourceFiles(projectRoot) {
	const files = [];
	for (const root of Object.values(ENTRY_GROUPS)) {
		walkDirectory(projectRoot, root, files);
	}
	return [...new Set(files)].sort(compareCodeUnits);
}

function hashFileBytes(bytes) {
	return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function hashFile(absolutePath) {
	const bytes = readFileSync(absolutePath);
	return {
		bytes: bytes.length,
		sha256: hashFileBytes(bytes),
	};
}

function computeDigestFromFiles(files, hashesByPath) {
	const hasher = createHash("sha256");
	for (const relativePath of files) {
		const entry = hashesByPath.get(relativePath);
		if (!entry) continue;
		hasher.update(`${relativePath}\0${entry.sha256.slice("sha256:".length)}\n`, "utf8");
	}
	return `sha256:${hasher.digest("hex")}`;
}

function groupEntries(files) {
	const entries = {};
	for (const [groupId, root] of Object.entries(ENTRY_GROUPS)) {
		const prefix = `${root}/`;
		entries[groupId] = files.filter((file) => file.startsWith(prefix));
	}
	return entries;
}

function parseSemver(value) {
	if (typeof value !== "string") return null;
	const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
		value.trim(),
	);
	if (!match) return null;
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		prerelease: match[4] ? match[4].split(".") : [],
	};
}

function comparePrerelease(left, right) {
	if (left.length === 0 && right.length === 0) return 0;
	if (left.length === 0) return 1;
	if (right.length === 0) return -1;
	const length = Math.max(left.length, right.length);
	for (let index = 0; index < length; index += 1) {
		const a = left[index];
		const b = right[index];
		if (a === undefined) return -1;
		if (b === undefined) return 1;
		const aNumeric = /^\d+$/.test(a);
		const bNumeric = /^\d+$/.test(b);
		if (aNumeric && bNumeric) {
			const diff = Number(a) - Number(b);
			if (diff !== 0) return diff < 0 ? -1 : 1;
		} else if (aNumeric) {
			return -1;
		} else if (bNumeric) {
			return 1;
		} else if (a !== b) {
			return a < b ? -1 : 1;
		}
	}
	return 0;
}

function compareSemver(left, right) {
	for (const key of ["major", "minor", "patch"]) {
		if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
	}
	return comparePrerelease(left.prerelease, right.prerelease);
}

function parseComparator(token) {
	const trimmed = token.trim();
	if (trimmed === "" || trimmed === "*" || trimmed === "x" || trimmed === "X") {
		return { operator: "*", version: null };
	}
	const caretMatch = /^\^(.+)$/.exec(trimmed);
	if (caretMatch) {
		const version = parseSemver(caretMatch[1]);
		return version ? { operator: "^", version } : null;
	}
	const tildeMatch = /^~(.+)$/.exec(trimmed);
	if (tildeMatch) {
		const version = parseSemver(tildeMatch[1]);
		return version ? { operator: "~", version } : null;
	}
	const plainMatch = /^(>=|<=|>|<|=)?(.+)$/.exec(trimmed);
	if (!plainMatch) return null;
	const version = parseSemver(plainMatch[2]);
	if (!version) return null;
	return { operator: plainMatch[1] ?? "=", version };
}

function parseRange(range) {
	if (typeof range !== "string" || range.trim().length === 0) return null;
	const clauses = [];
	for (const clauseText of range.split("||")) {
		const tokens = clauseText.trim().split(/\s+/).filter(Boolean);
		if (tokens.length === 0) return null;
		const comparators = [];
		for (const token of tokens) {
			const comparator = parseComparator(token);
			if (!comparator) return null;
			comparators.push(comparator);
		}
		clauses.push(comparators);
	}
	return clauses;
}

function comparatorMatches(version, comparator) {
	if (comparator.operator === "*") return true;
	const base = comparator.version;
	switch (comparator.operator) {
		case "=":
			return compareSemver(version, base) === 0;
		case ">":
			return compareSemver(version, base) > 0;
		case ">=":
			return compareSemver(version, base) >= 0;
		case "<":
			return compareSemver(version, base) < 0;
		case "<=":
			return compareSemver(version, base) <= 0;
		case "~":
			return (
				compareSemver(version, base) >= 0 &&
				version.major === base.major &&
				version.minor === base.minor
			);
		case "^": {
			if (compareSemver(version, base) < 0) return false;
			if (base.major > 0) return version.major === base.major;
			if (base.minor > 0) return version.major === 0 && version.minor === base.minor;
			return version.major === 0 && version.minor === 0 && version.patch === base.patch;
		}
		default:
			return false;
	}
}

export function satisfiesRange(versionValue, rangeValue) {
	const version = typeof versionValue === "string" ? parseSemver(versionValue) : versionValue;
	if (!version) return false;
	const clauses = parseRange(rangeValue);
	if (!clauses) return false;
	return clauses.some((comparators) =>
		comparators.every((comparator) => comparatorMatches(version, comparator)),
	);
}

function readJsonFile(filePath, errors, code, label) {
	try {
		return JSON.parse(readFileSync(filePath, "utf8"));
	} catch (error) {
		addError(
			errors,
			code,
			label,
			error instanceof Error ? error.message : String(error),
		);
		return null;
	}
}

function readLockedPackage(lockfile, packageName) {
	const entry = lockfile?.packages?.[`node_modules/${packageName}`];
	return typeof entry?.version === "string" ? entry.version : null;
}

function validateDigestPolicy(record, sourceFileCount, errors) {
	const policy = record.digestPolicy;
	const path = `${RELEASE_RECORD_RELATIVE_PATH}.digestPolicy`;
	if (!isRecord(policy)) {
		addError(errors, "DIGEST_POLICY_MISMATCH", path, "digestPolicy must be an object");
		return;
	}
	for (const key of ["algorithm", "pathFormat", "pathOrder", "serialization"]) {
		if (policy[key] !== DIGEST_POLICY[key]) {
			addError(
				errors,
				"DIGEST_POLICY_MISMATCH",
				`${path}.${key}`,
				`must equal ${JSON.stringify(DIGEST_POLICY[key])}`,
			);
		}
	}
	for (const key of ["includes", "excludes"]) {
		const actual = policy[key];
		const expected = DIGEST_POLICY[key];
		if (
			!Array.isArray(actual) ||
			actual.length !== expected.length ||
			actual.some((value, index) => value !== expected[index])
		) {
			addError(
				errors,
				"DIGEST_POLICY_MISMATCH",
				`${path}.${key}`,
				"must match the fixed include/exclude declaration",
			);
		}
	}
	if (policy.fileCount !== sourceFileCount) {
		addError(
			errors,
			"DIGEST_FILE_COUNT_MISMATCH",
			`${path}.fileCount`,
			`expected ${sourceFileCount}, received ${String(policy.fileCount)}`,
		);
	}
}

function validateEntries(record, projectRoot, recordedFiles, errors) {
	const entries = record.entries;
	const path = `${RELEASE_RECORD_RELATIVE_PATH}.entries`;
	if (!isRecord(entries)) {
		addError(errors, "ENTRY_GROUP_MISSING", path, "entries must be an object");
		return;
	}
	for (const groupId of ENTRY_GROUP_IDS) {
		const root = ENTRY_GROUPS[groupId];
		const list = entries[groupId];
		const groupPath = `${path}.${groupId}`;
		if (!Array.isArray(list) || list.length === 0) {
			addError(
				errors,
				"ENTRY_GROUP_MISSING",
				groupPath,
				`entry group must be a non-empty array for ${root}`,
			);
			continue;
		}
		const seen = new Set();
		for (const entryPath of list) {
			if (!isSafeRelativePath(entryPath)) {
				addError(
					errors,
					"ENTRY_PATH_INVALID",
					groupPath,
					`invalid relative entry path: ${String(entryPath)}`,
				);
				continue;
			}
			if (seen.has(entryPath)) {
				addError(
					errors,
					"ENTRY_DUPLICATE",
					groupPath,
					`duplicate entry path: ${entryPath}`,
				);
				continue;
			}
			seen.add(entryPath);
			if (!entryPath.startsWith(`${root}/`)) {
				addError(
					errors,
					"ENTRY_OUTSIDE_GROUP",
					groupPath,
					`${entryPath} is outside ${root}/`,
				);
			}
			const absolutePath = join(projectRoot, ...entryPath.split("/"));
			if (!existsSync(absolutePath) || !statSync(absolutePath).isFile()) {
				addError(
					errors,
					"ENTRY_MISSING",
					entryPath,
					`entry declared in entries.${groupId} does not exist as a file`,
				);
			}
			if (!Object.prototype.hasOwnProperty.call(recordedFiles, entryPath)) {
				addError(
					errors,
					"ENTRY_NOT_HASHED",
					entryPath,
					`entry declared in entries.${groupId} is missing from files`,
				);
			}
		}
	}
}

function validateRecordedFiles(record, projectRoot, sourceFiles, hashesByPath, errors) {
	const files = record.files;
	const path = `${RELEASE_RECORD_RELATIVE_PATH}.files`;
	if (!isRecord(files) || Object.keys(files).length === 0) {
		addError(errors, "FILES_MISSING", path, "files must be a non-empty object");
		return;
	}
	const sourceSet = new Set(sourceFiles);
	for (const [relativePath, declaration] of Object.entries(files)) {
		if (!isSafeRelativePath(relativePath)) {
			addError(
				errors,
				"FILE_PATH_INVALID",
				`${path}.${relativePath}`,
				"file path must be a safe relative POSIX path",
			);
			continue;
		}
		if (isExcludedRelativePath(relativePath)) {
			addError(
				errors,
				"EXCLUDED_FILE_IN_RECORD",
				relativePath,
				"excluded files must not be hashed into the theme release record",
			);
		}
		if (!sourceSet.has(relativePath)) {
			addError(
				errors,
				"SOURCE_FILE_UNRECORDED",
				relativePath,
				"recorded file is not part of the current theme source set",
			);
		}
		const absolutePath = join(projectRoot, ...relativePath.split("/"));
		if (!existsSync(absolutePath) || !statSync(absolutePath).isFile()) {
			addError(errors, "FILE_MISSING", relativePath, "recorded file does not exist");
			continue;
		}
		const actual = hashesByPath.get(relativePath);
		if (!actual) continue;
		if (!isRecord(declaration)) {
			addError(
				errors,
				"FILE_HASH_MISMATCH",
				relativePath,
				"file declaration must contain sha256 and bytes",
			);
			continue;
		}
		if (declaration.sha256 !== actual.sha256) {
			addError(
				errors,
				"FILE_HASH_MISMATCH",
				relativePath,
				`expected ${actual.sha256}, recorded ${String(declaration.sha256)}`,
			);
		}
		if (declaration.bytes !== actual.bytes) {
			addError(
				errors,
				"FILE_SIZE_MISMATCH",
				relativePath,
				`expected ${actual.bytes}, recorded ${String(declaration.bytes)}`,
			);
		}
	}
	for (const relativePath of sourceFiles) {
		if (!Object.prototype.hasOwnProperty.call(files, relativePath)) {
			addError(
				errors,
				"SOURCE_FILE_NOT_RECORDED",
				relativePath,
				"theme source file is not present in the release record files map",
			);
		}
	}
}

function validateCapabilities(record, projectRoot, recordedFiles, errors) {
	const capabilities = record.capabilities;
	const path = `${RELEASE_RECORD_RELATIVE_PATH}.capabilities`;
	if (!Array.isArray(capabilities) || capabilities.length === 0) {
		addError(errors, "CAPABILITY_MISSING", path, "capabilities must be a non-empty array");
		return;
	}
	const seen = new Set();
	for (let index = 0; index < capabilities.length; index += 1) {
		const capability = capabilities[index];
		const itemPath = `${path}[${index}]`;
		if (!isRecord(capability) || typeof capability.id !== "string" || capability.id.length === 0) {
			addError(errors, "CAPABILITY_INVALID", itemPath, "capability requires a non-empty id");
			continue;
		}
		if (seen.has(capability.id)) {
			addError(errors, "CAPABILITY_DUPLICATE", itemPath, `duplicate capability id ${capability.id}`);
			continue;
		}
		seen.add(capability.id);
		if (
			typeof capability.label !== "string" ||
			capability.label.trim().length === 0
		) {
			addError(errors, "CAPABILITY_INVALID", `${itemPath}.label`, "label is required");
		}
		if (!Array.isArray(capability.entries) || capability.entries.length === 0) {
			addError(
				errors,
				"CAPABILITY_ENTRY_MISSING",
				`${itemPath}.entries`,
				"capability requires at least one entry file",
			);
			continue;
		}
		for (const entryPath of capability.entries) {
			if (!isSafeRelativePath(entryPath)) {
				addError(
					errors,
					"CAPABILITY_ENTRY_MISSING",
					`${itemPath}.entries`,
					`invalid entry path ${String(entryPath)}`,
				);
				continue;
			}
			const absolutePath = join(projectRoot, ...entryPath.split("/"));
			if (!existsSync(absolutePath) || !statSync(absolutePath).isFile()) {
				addError(
					errors,
					"CAPABILITY_ENTRY_MISSING",
					entryPath,
					`capability ${capability.id} entry does not exist`,
				);
			}
			if (!Object.prototype.hasOwnProperty.call(recordedFiles, entryPath)) {
				addError(
					errors,
					"CAPABILITY_ENTRY_NOT_HASHED",
					entryPath,
					`capability ${capability.id} entry is not hashed in files`,
				);
			}
		}
	}
	for (const requiredId of REQUIRED_CAPABILITIES) {
		if (!seen.has(requiredId)) {
			addError(
				errors,
				"CAPABILITY_MISSING",
				path,
				`required capability ${requiredId} is missing`,
			);
		}
	}
}

function validateCompatibility(record, projectRoot, errors) {
	const compatibility = record.compatibility;
	const path = `${RELEASE_RECORD_RELATIVE_PATH}.compatibility`;
	if (!isRecord(compatibility)) {
		addError(errors, "COMPATIBILITY_MISSING", path, "compatibility must be an object");
		return;
	}
	const lockfile = readJsonFile(
		join(projectRoot, "package-lock.json"),
		errors,
		"PACKAGE_LOCK_INVALID",
		"package-lock.json",
	);
	const packageJson = readJsonFile(
		join(projectRoot, "package.json"),
		errors,
		"PACKAGE_JSON_INVALID",
		"package.json",
	);
	const lockfileVersion = isRecord(lockfile) ? lockfile.lockfileVersion : null;
	if (lockfileVersion !== 3) {
		addError(
			errors,
			"PACKAGE_LOCK_INVALID",
			"package-lock.json.lockfileVersion",
			"lockfileVersion 3 is required",
		);
	}
	const lockedEmdash = readLockedPackage(lockfile, "emdash");
	const lockedAdapter = readLockedPackage(lockfile, "@emdash-cms/cloudflare");
	const lockedAstro = readLockedPackage(lockfile, "astro");

	if (compatibility.emdash !== lockedEmdash) {
		addError(
			errors,
			"EMDASH_VERSION_MISMATCH",
			`${path}.emdash`,
			`expected locked emdash ${String(lockedEmdash)}, recorded ${String(compatibility.emdash)}`,
		);
	}
	if (compatibility.emdashAdapter !== lockedAdapter) {
		addError(
			errors,
			"EMDASH_ADAPTER_VERSION_MISMATCH",
			`${path}.emdashAdapter`,
			`expected locked adapter ${String(lockedAdapter)}, recorded ${String(compatibility.emdashAdapter)}`,
		);
	}
	if (typeof compatibility.astro !== "string" || parseRange(compatibility.astro) === null) {
		addError(
			errors,
			"ASTRO_COMPATIBILITY_RANGE_INVALID",
			`${path}.astro`,
			"astro compatibility must be a valid semver range",
		);
	} else if (!satisfiesRange(lockedAstro, compatibility.astro)) {
		addError(
			errors,
			"ASTRO_COMPATIBILITY_MISMATCH",
			`${path}.astro`,
			`locked Astro ${String(lockedAstro)} does not satisfy ${compatibility.astro}`,
		);
	}
	const packageAstroSpec = packageJson?.dependencies?.astro;
	if (typeof packageAstroSpec === "string" && compatibility.astro !== packageAstroSpec) {
		addError(
			errors,
			"ASTRO_SPEC_MISMATCH",
			`${path}.astro`,
			`recorded ${String(compatibility.astro)} differs from package.json dependency ${packageAstroSpec}`,
		);
	}

	const advertising = compatibility.advertising;
	const advertisingPath = `${path}.advertising`;
	const packDir = join(projectRoot, "industry-packs", "advertising");
	let pack = null;
	let manifestHash = null;
	try {
		pack = JSON.parse(readFileSync(join(packDir, "pack.json"), "utf8"));
		manifestHash = computeManifestHash(packDir);
	} catch (error) {
		addError(
			errors,
			"INDUSTRY_PACK_UNAVAILABLE",
			"industry-packs/advertising",
			error instanceof Error ? error.message : String(error),
		);
	}
	if (isRecord(pack)) {
		if (compatibility.emdash !== pack.compatibility?.emdash) {
			addError(
				errors,
				"PACK_EMDASH_INCOMPATIBILITY",
				`${path}.emdash`,
				`recorded ${String(compatibility.emdash)} differs from Advertising requirement ${String(pack.compatibility?.emdash)}`,
			);
		}
		const packThemeRange = pack.compatibility?.theme;
		if (!satisfiesRange(record.version, packThemeRange)) {
			addError(
				errors,
				"THEME_VERSION_INCOMPATIBLE",
				`${RELEASE_RECORD_RELATIVE_PATH}.version`,
				`theme ${String(record.version)} does not satisfy Advertising compatibility.theme ${String(packThemeRange)}`,
			);
		}
		if (!isRecord(advertising)) {
			addError(errors, "ADVERTISING_COMPATIBILITY_MISSING", advertisingPath, "advertising compatibility is required");
		} else {
			if (advertising.id !== pack.id) {
				addError(
					errors,
					"ADVERTISING_ID_MISMATCH",
					`${advertisingPath}.id`,
					`expected ${String(pack.id)}, recorded ${String(advertising.id)}`,
				);
			}
			if (advertising.version !== pack.version) {
				addError(
					errors,
					"ADVERTISING_VERSION_MISMATCH",
					`${advertisingPath}.version`,
					`expected ${String(pack.version)}, recorded ${String(advertising.version)}`,
				);
			}
			if (advertising.schemaVersion !== pack.schemaVersion) {
				addError(
					errors,
					"ADVERTISING_SCHEMA_MISMATCH",
					`${advertisingPath}.schemaVersion`,
					`expected ${String(pack.schemaVersion)}, recorded ${String(advertising.schemaVersion)}`,
				);
			}
			if (advertising.themeRange !== packThemeRange) {
				addError(
					errors,
					"ADVERTISING_THEME_RANGE_MISMATCH",
					`${advertisingPath}.themeRange`,
					`expected ${String(packThemeRange)}, recorded ${String(advertising.themeRange)}`,
				);
			}
			if (manifestHash !== null && advertising.manifestHash !== manifestHash) {
				addError(
					errors,
					"ADVERTISING_MANIFEST_HASH_MISMATCH",
					`${advertisingPath}.manifestHash`,
					`expected ${manifestHash}, recorded ${String(advertising.manifestHash)}`,
				);
			}
		}
	}

	const matrixPath = join(projectRoot, "infra", "version-matrix.json");
	if (existsSync(matrixPath)) {
		const matrix = readJsonFile(
			matrixPath,
			errors,
			"VERSION_MATRIX_INVALID",
			"infra/version-matrix.json",
		);
		const matrixPack = matrix?.industryPack;
		if (isRecord(matrixPack)) {
			if (isRecord(pack) && (matrixPack.id !== pack.id || matrixPack.version !== pack.version)) {
				addError(
					errors,
					"VERSION_MATRIX_PACK_MISMATCH",
					"infra/version-matrix.json.industryPack",
					"version matrix pack id/version differs from industry-packs/advertising/pack.json",
				);
			}
			if (manifestHash !== null && matrixPack.manifestHash !== manifestHash) {
				addError(
					errors,
					"VERSION_MATRIX_PACK_MISMATCH",
					"infra/version-matrix.json.industryPack.manifestHash",
					`expected ${manifestHash}, recorded ${String(matrixPack.manifestHash)}`,
				);
			}
			if (isRecord(advertising) && matrixPack.manifestHash !== advertising.manifestHash) {
				addError(
					errors,
					"ADVERTISING_MANIFEST_HASH_MISMATCH",
					"infra/version-matrix.json.industryPack.manifestHash",
					"version matrix manifestHash differs from the theme release record",
				);
			}
		} else {
			addError(
				errors,
				"VERSION_MATRIX_PACK_MISMATCH",
				"infra/version-matrix.json.industryPack",
				"industryPack pin is required",
			);
		}
	}
}

function validateIdentity(record, projectRoot, errors) {
	const recordPath = RELEASE_RECORD_RELATIVE_PATH;
	if (record.schemaVersion !== SCHEMA_VERSION) {
		addError(
			errors,
			"SCHEMA_VERSION_UNSUPPORTED",
			`${recordPath}.schemaVersion`,
			`expected ${SCHEMA_VERSION}`,
		);
	}
	if (record.kind !== "theme-release") {
		addError(
			errors,
			"RELEASE_KIND_INVALID",
			`${recordPath}.kind`,
			'kind must be "theme-release"',
		);
	}
	if (record.id !== THEME_ID) {
		addError(
			errors,
			"THEME_ID_INVALID",
			`${recordPath}.id`,
			`expected ${THEME_ID}, recorded ${String(record.id)}`,
		);
	}
	const parsedVersion = parseSemver(record.version);
	if (!parsedVersion) {
		addError(
			errors,
			"THEME_VERSION_INVALID",
			`${recordPath}.version`,
			"version must be valid semver",
		);
	} else if (record.version !== THEME_VERSION) {
		addError(
			errors,
			"THEME_VERSION_UNEXPECTED",
			`${recordPath}.version`,
			`expected Commercial Theme ${THEME_VERSION}, recorded ${record.version}`,
		);
	}

	if (typeof record.status !== "string" || record.status.length === 0) {
		addError(errors, "THEME_STATUS_INVALID", `${recordPath}.status`, "status is required");
	} else if (FORBIDDEN_ACCEPTANCE_STATUSES.has(record.status.toLowerCase())) {
		addError(
			errors,
			"QA_ACCEPTANCE_SELF_CLAIMED",
			`${recordPath}.status`,
			"development release record must not claim QA acceptance or production release",
		);
		addError(
			errors,
			"THEME_STATUS_INVALID",
			`${recordPath}.status`,
			`status must be one of ${[...ALLOWED_DEVELOPMENT_STATUSES].join(", ")}`,
		);
	} else if (!ALLOWED_DEVELOPMENT_STATUSES.has(record.status)) {
		addError(
			errors,
			"THEME_STATUS_INVALID",
			`${recordPath}.status`,
			`status must be one of ${[...ALLOWED_DEVELOPMENT_STATUSES].join(", ")}`,
		);
	}

	const acceptance = record.qaAcceptance;
	if (!isRecord(acceptance)) {
		addError(
			errors,
			"QA_ACCEPTANCE_REQUIRED",
			`${recordPath}.qaAcceptance`,
			"qaAcceptance must declare that QA acceptance is not granted",
		);
	} else {
		const acceptanceStatus =
			typeof acceptance.status === "string" ? acceptance.status.toLowerCase() : "";
		if (
			FORBIDDEN_ACCEPTANCE_STATUSES.has(acceptanceStatus) ||
			acceptance.acceptedBy !== null
		) {
			addError(
				errors,
				"QA_ACCEPTANCE_SELF_CLAIMED",
				`${recordPath}.qaAcceptance`,
				"VER-006 must not self-certify QA acceptance",
			);
		} else if (acceptanceStatus !== "not-accepted" && acceptanceStatus !== "pending") {
			addError(
				errors,
				"QA_ACCEPTANCE_REQUIRED",
				`${recordPath}.qaAcceptance.status`,
				'status must be "not-accepted" or "pending"',
			);
		}
	}

	const packageJson = readJsonFile(
		join(projectRoot, "package.json"),
		errors,
		"PACKAGE_JSON_INVALID",
		"package.json",
	);
	const packageVersion = typeof packageJson?.version === "string" ? packageJson.version : null;
	const projectPackage = record.projectPackage;
	if (!isRecord(projectPackage)) {
		addError(
			errors,
			"PROJECT_PACKAGE_IDENTITY_MISSING",
			`${recordPath}.projectPackage`,
			"projectPackage metadata is required",
		);
	} else {
		if (projectPackage.version !== packageVersion) {
			addError(
				errors,
				"PROJECT_PACKAGE_VERSION_MISMATCH",
				`${recordPath}.projectPackage.version`,
				`expected package.json version ${String(packageVersion)}, recorded ${String(projectPackage.version)}`,
			);
		}
		if (projectPackage.isThemeReleaseVersion !== false) {
			addError(
				errors,
				"PROJECT_PACKAGE_VERSION_MISREPRESENTED",
				`${recordPath}.projectPackage.isThemeReleaseVersion`,
				"project package version must not be represented as the theme release version",
			);
		}
		if (packageVersion !== null && record.version === packageVersion) {
			addError(
				errors,
				"PROJECT_PACKAGE_VERSION_REUSED",
				`${recordPath}.version`,
				`theme version must not reuse project package version ${packageVersion}`,
			);
		}
	}
}

function validateCombinationAndRollback(record, projectRoot, errors) {
	const path = RELEASE_RECORD_RELATIVE_PATH;
	const combination = record.combination;
	if (!isRecord(combination)) {
		addError(errors, "COMBINATION_MISSING", `${path}.combination`, "combination record is required");
	} else {
		const theme = combination.theme;
		if (!isRecord(theme) || theme.id !== record.id || theme.version !== record.version) {
			addError(
				errors,
				"COMBINATION_MISMATCH",
				`${path}.combination.theme`,
				"combination theme id/version must match the release record",
			);
		}
		const industryPack = combination.industryPack;
		const advertising = record.compatibility?.advertising;
		if (
			!isRecord(industryPack) ||
			!isRecord(advertising) ||
			industryPack.id !== advertising.id ||
			industryPack.version !== advertising.version ||
			industryPack.manifestHash !== advertising.manifestHash
		) {
			addError(
				errors,
				"COMBINATION_MISMATCH",
				`${path}.combination.industryPack`,
				"combination industry pack must match compatibility.advertising",
			);
		}
		const runtime = combination.runtime;
		if (
			!isRecord(runtime) ||
			runtime.emdash !== record.compatibility?.emdash ||
			runtime.emdashAdapter !== record.compatibility?.emdashAdapter ||
			runtime.astro !== record.compatibility?.astro
		) {
			addError(
				errors,
				"COMBINATION_MISMATCH",
				`${path}.combination.runtime`,
				"combination runtime must match compatibility pins",
			);
		}
		const handoff = combination.versionOutputsHandoff;
		if (
			!isRecord(handoff) ||
			!["pending-version-outputs-handoff", "received-after-version-outputs-handoff"].includes(
				handoff.status,
			)
		) {
			addError(
				errors,
				"COMBINATION_MISMATCH",
				`${path}.combination.versionOutputsHandoff`,
				"version output handoff status is required",
			);
		} else if (
			!Array.isArray(handoff.paths) ||
			handoff.paths.length !== VERSION_OUTPUT_PATHS.length ||
			VERSION_OUTPUT_PATHS.some((expectedPath) => !handoff.paths.includes(expectedPath))
		) {
			addError(
				errors,
				"COMBINATION_MISMATCH",
				`${path}.combination.versionOutputsHandoff.paths`,
				"handoff paths must match the four version outputs",
			);
		} else if (handoff.status === "pending-version-outputs-handoff") {
			if (handoff.receivedHashes !== null) {
				addError(
					errors,
					"COMBINATION_MISMATCH",
					`${path}.combination.versionOutputsHandoff.receivedHashes`,
					"received hashes must remain null before VERSION_OUTPUTS_HANDOFF",
				);
			}
		} else {
			const receivedHashes = handoff.receivedHashes;
			if (!isRecord(receivedHashes)) {
				addError(
					errors,
					"COMBINATION_MISMATCH",
					`${path}.combination.versionOutputsHandoff.receivedHashes`,
					"received handoff hashes are required after VERSION_OUTPUTS_HANDOFF",
				);
			} else {
				for (const outputPath of VERSION_OUTPUT_PATHS) {
					const declaredHash = receivedHashes[outputPath];
					const absolutePath = join(projectRoot, ...outputPath.split("/"));
					if (
						typeof declaredHash !== "string" ||
						!/^sha256:[0-9a-f]{64}$/.test(declaredHash)
					) {
						addError(
							errors,
							"HANDOFF_ARTIFACT_HASH_MISMATCH",
							`${path}.combination.versionOutputsHandoff.receivedHashes.${outputPath}`,
							"received artifact hash must be sha256:<64 lowercase hex characters>",
						);
						continue;
					}
					if (!existsSync(absolutePath) || !statSync(absolutePath).isFile()) {
						addError(
							errors,
							"HANDOFF_ARTIFACT_HASH_MISMATCH",
							outputPath,
							"handed-off version output does not exist",
						);
						continue;
					}
					const actualHash = hashFile(absolutePath).sha256;
					if (declaredHash !== actualHash) {
						addError(
							errors,
							"HANDOFF_ARTIFACT_HASH_MISMATCH",
							outputPath,
							`expected ${actualHash}, recorded ${declaredHash}`,
						);
					}
				}
			}
		}
	}

	const upgradeRollback = record.upgradeRollback;
	if (!isRecord(upgradeRollback)) {
		addError(
			errors,
			"UPGRADE_ROLLBACK_MISSING",
			`${path}.upgradeRollback`,
			"upgrade/rollback inputs are required",
		);
		return;
	}
	if (upgradeRollback.policyRef !== "infra/deployment-profile.json") {
		addError(
			errors,
			"UPGRADE_ROLLBACK_MISMATCH",
			`${path}.upgradeRollback.policyRef`,
			"must reference infra/deployment-profile.json as the policy source",
		);
	}
	if (upgradeRollback.pairedRestoreRequired !== true) {
		addError(
			errors,
			"UPGRADE_ROLLBACK_MISMATCH",
			`${path}.upgradeRollback.pairedRestoreRequired`,
			"paired restore must remain required",
		);
	}
	if (upgradeRollback.jsonBackupIsRecoveryPoint !== false) {
		addError(
			errors,
			"UPGRADE_ROLLBACK_MISMATCH",
			`${path}.upgradeRollback.jsonBackupIsRecoveryPoint`,
			"JSON backup must not be treated as a recovery point",
		);
	}
	if (
		upgradeRollback.productionApproved !== false ||
		upgradeRollback.remoteOperationsExecuted !== false
	) {
		addError(
			errors,
			"UPGRADE_ROLLBACK_MISMATCH",
			`${path}.upgradeRollback`,
			"this release record must not claim production approval or remote operations",
		);
	}
	if (!Array.isArray(upgradeRollback.upgrade) || upgradeRollback.upgrade.length === 0) {
		addError(
			errors,
			"UPGRADE_ROLLBACK_MISMATCH",
			`${path}.upgradeRollback.upgrade`,
			"upgrade steps must be a non-empty array",
		);
	}
	if (!Array.isArray(upgradeRollback.rollback) || upgradeRollback.rollback.length === 0) {
		addError(
			errors,
			"UPGRADE_ROLLBACK_MISMATCH",
			`${path}.upgradeRollback.rollback`,
			"rollback steps must be a non-empty array",
		);
	}
}

export function validateThemeRelease(projectRootInput) {
	const projectRoot = resolve(projectRootInput);
	const errors = [];
	const warnings = [];
	const recordPath = join(projectRoot, ...RELEASE_RECORD_RELATIVE_PATH.split("/"));
	const result = {
		valid: false,
		recordPath: RELEASE_RECORD_RELATIVE_PATH,
		projectRoot,
		id: null,
		version: null,
		status: null,
		qaAcceptance: null,
		sourceDigest: null,
		computedSourceDigest: null,
		fileCount: 0,
		errors,
		warnings,
	};

	if (!existsSync(recordPath)) {
		addError(
			errors,
			"RELEASE_RECORD_MISSING",
			RELEASE_RECORD_RELATIVE_PATH,
			"release record does not exist",
		);
		return result;
	}
	const record = readJsonFile(
		recordPath,
		errors,
		"RELEASE_RECORD_PARSE_ERROR",
		RELEASE_RECORD_RELATIVE_PATH,
	);
	if (!isRecord(record)) {
		if (errors.length === 0) {
			addError(
				errors,
				"RELEASE_RECORD_PARSE_ERROR",
				RELEASE_RECORD_RELATIVE_PATH,
				"release record must be a JSON object",
			);
		}
		return result;
	}

	result.id = record.id ?? null;
	result.version = record.version ?? null;
	result.status = record.status ?? null;
	result.qaAcceptance = record.qaAcceptance ?? null;
	result.sourceDigest = typeof record.sourceDigest === "string" ? record.sourceDigest : null;

	validateIdentity(record, projectRoot, errors);
	validateCompatibility(record, projectRoot, errors);

	const sourceFiles = listThemeSourceFiles(projectRoot);
	const hashesByPath = new Map();
	for (const relativePath of sourceFiles) {
		hashesByPath.set(
			relativePath,
			hashFile(join(projectRoot, ...relativePath.split("/"))),
		);
	}
	const computedSourceDigest = computeDigestFromFiles(sourceFiles, hashesByPath);
	result.computedSourceDigest = computedSourceDigest;
	result.fileCount = sourceFiles.length;

	validateEntries(record, projectRoot, isRecord(record.files) ? record.files : {}, errors);
	validateRecordedFiles(record, projectRoot, sourceFiles, hashesByPath, errors);
	validateCapabilities(
		record,
		projectRoot,
		isRecord(record.files) ? record.files : {},
		errors,
	);
	validateDigestPolicy(record, sourceFiles.length, errors);

	if (
		!isRecord(record.digestPolicy) ||
		record.digestPolicy.fileCount !== Object.keys(record.files ?? {}).length
	) {
		addError(
			errors,
			"DIGEST_FILE_COUNT_MISMATCH",
			`${RELEASE_RECORD_RELATIVE_PATH}.digestPolicy.fileCount`,
			`fileCount must match files map length ${Object.keys(record.files ?? {}).length}`,
		);
	}
	if (typeof record.sourceDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(record.sourceDigest)) {
		addError(
			errors,
			"SOURCE_DIGEST_FORMAT_INVALID",
			`${RELEASE_RECORD_RELATIVE_PATH}.sourceDigest`,
			"sourceDigest must be sha256:<64 lowercase hex characters>",
		);
	} else if (record.sourceDigest !== computedSourceDigest) {
		addError(
			errors,
			"SOURCE_DIGEST_MISMATCH",
			`${RELEASE_RECORD_RELATIVE_PATH}.sourceDigest`,
			`expected ${computedSourceDigest}, recorded ${record.sourceDigest}`,
		);
	}

	validateCombinationAndRollback(record, projectRoot, errors);

	result.valid = errors.length === 0;
	return result;
}

function buildUpdatedRecord(projectRoot, record) {
	const sourceFiles = listThemeSourceFiles(projectRoot);
	const hashesByPath = new Map();
	const files = {};
	for (const relativePath of sourceFiles) {
		const hash = hashFile(join(projectRoot, ...relativePath.split("/")));
		hashesByPath.set(relativePath, hash);
		files[relativePath] = hash;
	}
	const updated = structuredClone(record);
	updated.entries = groupEntries(sourceFiles);
	updated.files = files;
	updated.digestPolicy = {
		...DIGEST_POLICY,
		includes: [...DIGEST_POLICY.includes],
		excludes: [...DIGEST_POLICY.excludes],
		fileCount: sourceFiles.length,
	};
	updated.sourceDigest = computeDigestFromFiles(sourceFiles, hashesByPath);
	return updated;
}

function writeFileAtomic(filePath, content) {
	mkdirSync(dirname(filePath), { recursive: true });
	const temporaryPath = `${filePath}.${process.pid}.tmp`;
	writeFileSync(temporaryPath, content, { encoding: "utf8", flag: "w" });
	renameSync(temporaryPath, filePath);
}

function parseCliArgs(argv) {
	const parsed = { root: null, check: false, update: false, json: false, help: false };
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === "--check") parsed.check = true;
		else if (argument === "--update") parsed.update = true;
		else if (argument === "--json") parsed.json = true;
		else if (argument === "--help" || argument === "-h") parsed.help = true;
		else if (argument === "--root") {
			const value = argv[(index += 1)];
			if (value === undefined || value.startsWith("--")) {
				throw new Error("Option --root requires a value");
			}
			parsed.root = value;
		} else if (argument.startsWith("--root=")) {
			parsed.root = argument.slice("--root=".length);
		} else {
			throw new Error(`Unknown option ${argument}`);
		}
	}
	return parsed;
}

function printTextResult(result) {
	const lines = [
		`validate-theme-release: ${result.valid ? "valid" : "invalid"}`,
		`record: ${result.recordPath}`,
		`theme: ${result.id ?? "?"}@${result.version ?? "?"} (${result.status ?? "?"})`,
		`qaAcceptance: ${isRecord(result.qaAcceptance) ? String(result.qaAcceptance.status) : "?"}`,
		`sourceDigest: ${result.sourceDigest ?? "unavailable"}`,
		`computedSourceDigest: ${result.computedSourceDigest ?? "unavailable"}`,
		`files: ${result.fileCount}`,
		`errors: ${result.errors.length}`,
		"",
	];
	process.stdout.write(`${lines.join("\n")}\n`);
	for (const entry of result.errors) {
		process.stderr.write(`[error] ${entry.code} ${entry.path}: ${entry.message}\n`);
	}
}

function main() {
	let args;
	try {
		args = parseCliArgs(process.argv.slice(2));
	} catch (error) {
		process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
		process.exit(2);
	}
	if (args.help) {
		process.stdout.write(helpText);
		process.exit(0);
	}
	const projectRoot = resolve(args.root ?? process.cwd());

	if (args.update) {
		const recordPath = join(projectRoot, ...RELEASE_RECORD_RELATIVE_PATH.split("/"));
		if (!existsSync(recordPath)) {
			process.stderr.write(
				`Release record not found at ${RELEASE_RECORD_RELATIVE_PATH}; cannot update hashes\n`,
			);
			process.exit(1);
		}
		let record;
		try {
			record = JSON.parse(readFileSync(recordPath, "utf8"));
		} catch (error) {
			process.stderr.write(
				`Failed to parse ${RELEASE_RECORD_RELATIVE_PATH}: ${error instanceof Error ? error.message : String(error)}\n`,
			);
			process.exit(1);
		}
		const updated = buildUpdatedRecord(projectRoot, record);
		writeFileAtomic(recordPath, `${JSON.stringify(updated, null, 2)}\n`);
	}

	const result = validateThemeRelease(projectRoot);
	if (args.json) {
		process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
	} else {
		printTextResult(result);
	}
	process.exit(result.valid ? 0 : 1);
}

function normalizeForComparison(filePath) {
	const resolved = resolve(filePath);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

const isDirectExecution =
	process.argv[1] !== undefined &&
	normalizeForComparison(process.argv[1]) ===
		normalizeForComparison(fileURLToPath(import.meta.url));

if (isDirectExecution) {
	main();
}
