import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	addError,
	addWarning,
	canonicalJson,
	isPathInside,
	isRecord,
	isSafeRelativeReference,
	issue,
	readJson,
	readTextIfExists,
	sha256Hex,
	summarizeIssues,
} from "./common.mjs";
import { validatePackDirectory } from "./pack-validator.mjs";

const DIRECT_ENV_ORDER = Object.freeze(["local", "preview", "staging", "production"]);

export function parseSemver(value) {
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
		const leftPart = left[index];
		const rightPart = right[index];
		if (leftPart === undefined) return -1;
		if (rightPart === undefined) return 1;
		const leftNumeric = /^\d+$/.test(leftPart);
		const rightNumeric = /^\d+$/.test(rightPart);
		if (leftNumeric && rightNumeric) {
			const difference = Number(leftPart) - Number(rightPart);
			if (difference !== 0) return difference < 0 ? -1 : 1;
		} else if (leftNumeric !== rightNumeric) {
			return leftNumeric ? -1 : 1;
		} else if (leftPart !== rightPart) {
			return leftPart < rightPart ? -1 : 1;
		}
	}
	return 0;
}

export function compareSemver(leftValue, rightValue) {
	const left = typeof leftValue === "string" ? parseSemver(leftValue) : leftValue;
	const right = typeof rightValue === "string" ? parseSemver(rightValue) : rightValue;
	if (!left || !right) throw new Error("Cannot compare invalid SemVer values");
	for (const key of ["major", "minor", "patch"]) {
		if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
	}
	return comparePrerelease(left.prerelease, right.prerelease);
}

function satisfiesToken(version, token) {
	if (token === "*") return true;
	const match = /^(>=|<=|>|<|\^)?(v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(token);
	if (!match) return false;
	const operator = match[1] ?? "=";
	const target = parseSemver(match[2]);
	if (!target) return false;
	const comparison = compareSemver(version, target);
	if (operator === "=") return comparison === 0;
	if (operator === ">=") return comparison >= 0;
	if (operator === ">") return comparison > 0;
	if (operator === "<=") return comparison <= 0;
	if (operator === "<") return comparison < 0;
	if (operator === "^") {
		const upper =
			target.major > 0
				? { major: target.major + 1, minor: 0, patch: 0, prerelease: [] }
				: target.minor > 0
					? { major: 0, minor: target.minor + 1, patch: 0, prerelease: [] }
					: { major: 0, minor: 0, patch: target.patch + 1, prerelease: [] };
		return comparison >= 0 && compareSemver(version, upper) < 0;
	}
	return false;
}

export function satisfiesRange(versionValue, rangeValue) {
	const version = parseSemver(versionValue);
	if (!version || typeof rangeValue !== "string") return false;
	return rangeValue.split("||").some((alternative) => {
		const tokens = alternative
			.trim()
			.split(/\s+/)
			.filter(Boolean)
			.map((token) => token.replace(/^(\^|>=|<=|>|<)(v?\d)/, "$1$2"));
		if (tokens.length === 0) return false;
		return tokens.every((token) => satisfiesToken(version, token));
	});
}

function escapeRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripJsComments(source) {
	let output = "";
	let state = "normal";
	let index = 0;
	while (index < source.length) {
		const character = source[index];
		const next = source[index + 1];
		if (state === "normal") {
			if (character === "/" && next === "/") {
				state = "line-comment";
				output += "  ";
				index += 2;
				continue;
			}
			if (character === "/" && next === "*") {
				state = "block-comment";
				output += "  ";
				index += 2;
				continue;
			}
			if (character === '"') state = "double";
			else if (character === "'") state = "single";
			else if (character === "`") state = "template";
			output += character;
			index += 1;
			continue;
		}
		if (state === "line-comment") {
			if (character === "\n") {
				state = "normal";
				output += "\n";
			} else {
				output += " ";
			}
			index += 1;
			continue;
		}
		if (state === "block-comment") {
			if (character === "*" && next === "/") {
				state = "normal";
				output += "  ";
				index += 2;
			} else {
				output += character === "\n" ? "\n" : " ";
				index += 1;
			}
			continue;
		}
		output += character;
		index += 1;
		if (character === "\\") {
			if (index < source.length) {
				output += source[index];
				index += 1;
			}
			continue;
		}
		if (
			(state === "double" && character === '"') ||
			(state === "single" && character === "'") ||
			(state === "template" && character === "`")
		) {
			state = "normal";
		}
	}
	return output;
}

function extractBalanced(source, openIndex, openCharacter, closeCharacter) {
	if (source[openIndex] !== openCharacter) return null;
	let depth = 0;
	let state = "normal";
	for (let index = openIndex; index < source.length; index += 1) {
		const character = source[index];
		const next = source[index + 1];
		if (state !== "normal") {
			if (character === "\\") {
				index += 1;
				continue;
			}
			if (
				(state === "double" && character === '"') ||
				(state === "single" && character === "'") ||
				(state === "template" && character === "`")
			) {
				state = "normal";
			}
			continue;
		}
		if (character === '"') {
			state = "double";
			continue;
		}
		if (character === "'") {
			state = "single";
			continue;
		}
		if (character === "`") {
			state = "template";
			continue;
		}
		if (character === openCharacter) depth += 1;
		if (character === closeCharacter) {
			depth -= 1;
			if (depth === 0) {
				return {
					body: source.slice(openIndex + 1, index),
					raw: source.slice(openIndex, index + 1),
					start: openIndex,
					end: index,
				};
			}
		}
		if (character === openCharacter && next === undefined) return null;
	}
	return null;
}

function extractPropertyObject(source, property) {
	const regex = new RegExp(`\\b${escapeRegExp(property)}\\s*:\\s*\\{`);
	const match = regex.exec(source);
	if (!match) return null;
	return extractBalanced(source, match.index + match[0].length - 1, "{", "}")?.body ?? null;
}

function extractPropertyArray(source, property) {
	const regex = new RegExp(`\\b${escapeRegExp(property)}\\s*:\\s*\\[`);
	const match = regex.exec(source);
	if (!match) return null;
	return extractBalanced(source, match.index + match[0].length - 1, "[", "]")?.body ?? null;
}

function extractCallObject(source, prefix) {
	const regex = new RegExp(`${prefix}\\s*\\(\\s*\\{`);
	const match = regex.exec(source);
	if (!match) return null;
	return extractBalanced(source, match.index + match[0].length - 1, "{", "}")?.body ?? null;
}

function readStringProperty(body, property) {
	if (typeof body !== "string") return null;
	const regex = new RegExp(
		`\\b${escapeRegExp(property)}\\s*:\\s*(["'])([^"']*)\\1`,
	);
	return regex.exec(body)?.[2] ?? null;
}

function readBooleanProperty(body, property) {
	if (typeof body !== "string") return null;
	const regex = new RegExp(`\\b${escapeRegExp(property)}\\s*:\\s*(true|false)\\b`);
	const match = regex.exec(body);
	return match ? match[1] === "true" : null;
}

function readImportNames(source, moduleName) {
	const escaped = escapeRegExp(moduleName);
	const defaultAndNamed = new RegExp(
		`import\\s+([A-Za-z_$][\\w$]*)\\s*,\\s*\\{([^}]*)\\}\\s*from\\s*["']${escaped}["']`,
	).exec(source);
	if (defaultAndNamed) {
		return {
			defaultImport: defaultAndNamed[1],
			names: defaultAndNamed[2]
				.split(",")
				.map((entry) => entry.trim().split(/\s+as\s+/)[0])
				.filter(Boolean),
		};
	}
	const defaultOnly = new RegExp(
		`import\\s+([A-Za-z_$][\\w$]*)\\s+from\\s+["']${escaped}["']`,
	).exec(source);
	const namedOnly = new RegExp(
		`import\\s*\\{([^}]*)\\}\\s*from\\s*["']${escaped}["']`,
	).exec(source);
	return {
		defaultImport: defaultOnly?.[1] ?? null,
		names: namedOnly
			? namedOnly[1]
					.split(",")
					.map((entry) => entry.trim().split(/\s+as\s+/)[0])
					.filter(Boolean)
			: [],
	};
}

function parseCloudflareConfig(source, errors) {
	const parsed = {
		imports: [],
		workerName: null,
		compatibilityDate: null,
		compatibilityFlags: [],
		entrypoint: null,
		d1Binding: null,
		d1ResourceName: null,
		r2Binding: null,
		r2ResourceName: null,
		durableObjectBinding: null,
		durableObjectWorker: null,
		durableObjectExportName: null,
		durableObjectExportStorage: null,
		cronSchedules: [],
		officialHelpers: {
			bindingsD1: false,
			bindingsR2: false,
			bindingsDurableObject: false,
			exportsDurableObject: false,
			triggersScheduled: false,
		},
	};
	if (typeof source !== "string") {
		addError(errors, "CLOUDFLARE_CONFIG_MISSING", "cloudflare.config.ts", "file is missing");
		return parsed;
	}
	const clean = stripJsComments(source);
	const configImport = readImportNames(clean, "cf/config");
	parsed.imports = configImport.names;
	for (const name of ["bindings", "defineConfig", "exports", "triggers"]) {
		if (!configImport.names.includes(name)) {
			addError(
				errors,
				"CLOUDFLARE_OFFICIAL_IMPORT_MISSING",
				"cloudflare.config.ts",
				`missing official cf/config import "${name}"`,
			);
		}
	}
	if (!/\bdefineConfig\s*\(/.test(clean)) {
		addError(errors, "CLOUDFLARE_DEFINE_CONFIG_MISSING", "cloudflare.config.ts", "defineConfig(...) is required");
	}
	const worker = extractPropertyObject(clean, "worker");
	if (worker === null) {
		addError(errors, "WORKER_BLOCK_MISSING", "cloudflare.config.ts", "worker block is missing");
		return parsed;
	}
	parsed.workerName = readStringProperty(worker, "name");
	parsed.compatibilityDate = readStringProperty(worker, "compatibilityDate");
	parsed.entrypoint = readStringProperty(worker, "entrypoint");
	const flags = extractPropertyArray(worker, "compatibilityFlags");
	parsed.compatibilityFlags = flags
		? [...flags.matchAll(/["']([^"']+)["']/g)].map((match) => match[1])
		: [];
	if (!parsed.workerName) {
		addError(errors, "WORKER_NAME_MISSING", "cloudflare.config.ts", "worker.name is required");
	}
	if (!parsed.compatibilityDate || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.compatibilityDate)) {
		addError(
			errors,
			"WORKER_COMPATIBILITY_DATE_INVALID",
			"cloudflare.config.ts",
			"worker.compatibilityDate must use YYYY-MM-DD",
		);
	} else if (parsed.compatibilityDate < "2025-04-01") {
		addError(
			errors,
			"WORKER_COMPATIBILITY_DATE_TOO_OLD",
			"cloudflare.config.ts",
			"nodejs_compat process.env population requires compatibilityDate >= 2025-04-01",
		);
	}
	if (!parsed.compatibilityFlags.includes("nodejs_compat")) {
		addError(
			errors,
			"WORKER_NODEJS_COMPAT_MISSING",
			"cloudflare.config.ts",
			"compatibilityFlags must include nodejs_compat",
		);
	}
	if (parsed.entrypoint !== "./src/worker.ts") {
		addError(
			errors,
			"WORKER_ENTRYPOINT_INVALID",
			"cloudflare.config.ts",
			'worker.entrypoint must be "./src/worker.ts"',
		);
	}
	const env = extractPropertyObject(worker, "env");
	if (env === null) {
		addError(errors, "WORKER_ENV_BLOCK_MISSING", "cloudflare.config.ts", "worker.env block is missing");
		return parsed;
	}

	const d1 = extractCallObject(env, "\\bDB\\s*:\\s*bindings\\.d1");
	if (d1 !== null) {
		parsed.officialHelpers.bindingsD1 = true;
		parsed.d1Binding = "DB";
		parsed.d1ResourceName = readStringProperty(d1, "name");
	}
	if (!parsed.officialHelpers.bindingsD1 || !parsed.d1ResourceName) {
		addError(
			errors,
			"OFFICIAL_D1_BINDING_MISSING",
			"cloudflare.config.ts",
			"DB must use official bindings.d1({ name })",
		);
	}
	const r2 = extractCallObject(env, "\\bMEDIA\\s*:\\s*bindings\\.r2");
	if (r2 !== null) {
		parsed.officialHelpers.bindingsR2 = true;
		parsed.r2Binding = "MEDIA";
		parsed.r2ResourceName = readStringProperty(r2, "name");
	}
	if (!parsed.officialHelpers.bindingsR2 || !parsed.r2ResourceName) {
		addError(
			errors,
			"OFFICIAL_R2_BINDING_MISSING",
			"cloudflare.config.ts",
			"MEDIA must use official bindings.r2({ name })",
		);
	}
	const durableBinding = extractCallObject(
		env,
		"\\bEMDASH_ROOMS\\s*:\\s*bindings\\.durableObject",
	);
	if (durableBinding !== null) {
		parsed.officialHelpers.bindingsDurableObject = true;
		parsed.durableObjectBinding = "EMDASH_ROOMS";
		parsed.durableObjectWorker = readStringProperty(durableBinding, "worker");
		parsed.durableObjectExportName = readStringProperty(durableBinding, "exportName");
	}
	if (
		!parsed.officialHelpers.bindingsDurableObject ||
		!parsed.durableObjectWorker ||
		!parsed.durableObjectExportName
	) {
		addError(
			errors,
			"OFFICIAL_DURABLE_OBJECT_BINDING_MISSING",
			"cloudflare.config.ts",
			"EMDASH_ROOMS must use official bindings.durableObject({ worker, exportName })",
		);
	}

	const exportsBlock = extractPropertyObject(worker, "exports");
	const durableExport =
		exportsBlock === null
			? null
			: extractCallObject(exportsBlock, "\\bEmDashRoom\\s*:\\s*exports\\.durableObject");
	if (durableExport !== null) {
		parsed.officialHelpers.exportsDurableObject = true;
		parsed.durableObjectExportStorage = readStringProperty(durableExport, "storage");
	}
	if (
		!parsed.officialHelpers.exportsDurableObject ||
		!parsed.durableObjectExportStorage
	) {
		addError(
			errors,
			"OFFICIAL_DURABLE_OBJECT_EXPORT_MISSING",
			"cloudflare.config.ts",
			"EmDashRoom must use official exports.durableObject({ storage: \"sqlite\" })",
		);
	}

	const triggersArray = extractPropertyArray(worker, "triggers");
	if (triggersArray !== null) {
		const scheduledRegex = /triggers\.scheduled\s*\(\s*\{/g;
		for (const match of triggersArray.matchAll(scheduledRegex)) {
			const openIndex = match.index + match[0].length - 1;
			const block = extractBalanced(triggersArray, openIndex, "{", "}");
			if (!block) continue;
			parsed.officialHelpers.triggersScheduled = true;
			const schedule = readStringProperty(block.body, "schedule");
			if (schedule) parsed.cronSchedules.push(schedule);
		}
	}
	if (!parsed.officialHelpers.triggersScheduled || parsed.cronSchedules.length === 0) {
		addError(
			errors,
			"OFFICIAL_CRON_TRIGGER_MISSING",
			"cloudflare.config.ts",
			"worker.triggers must declare official triggers.scheduled({ schedule })",
		);
	}
	for (const schedule of parsed.cronSchedules) {
		const fields = schedule.trim().split(/\s+/);
		if (fields.length !== 5) {
			addError(
				errors,
				"CRON_SCHEDULE_INVALID",
				"cloudflare.config.ts",
				`cron schedule "${schedule}" must contain five fields`,
			);
		}
	}
	return parsed;
}

function parseAstroConfig(source, errors) {
	const parsed = {
		outputServer: false,
		cloudflareAdapter: false,
		emdashIntegration: false,
		d1: null,
		r2: null,
	};
	if (typeof source !== "string") {
		addError(errors, "ASTRO_CONFIG_MISSING", "astro.config.mjs", "file is missing");
		return parsed;
	}
	const clean = stripJsComments(source);
	const cloudflareImport = readImportNames(clean, "@astrojs/cloudflare");
	const emdashCloudflareImport = readImportNames(clean, "@emdash-cms/cloudflare");
	const emdashImport = readImportNames(clean, "emdash/astro");
	parsed.outputServer = /\boutput\s*:\s*["']server["']/.test(clean);
	parsed.cloudflareAdapter =
		Boolean(cloudflareImport.defaultImport) &&
		new RegExp(`\\badapter\\s*:\\s*${escapeRegExp(cloudflareImport.defaultImport)}\\s*\\(`).test(clean);
	parsed.emdashIntegration =
		Boolean(emdashImport.defaultImport) &&
		new RegExp(`\\b${escapeRegExp(emdashImport.defaultImport)}\\s*\\(`).test(clean);
	if (!parsed.outputServer) {
		addError(errors, "ASTRO_OUTPUT_NOT_SERVER", "astro.config.mjs", 'output must be "server"');
	}
	if (!parsed.cloudflareAdapter) {
		addError(
			errors,
			"ASTRO_CLOUDFLARE_ADAPTER_MISSING",
			"astro.config.mjs",
			"official @astrojs/cloudflare adapter() is required",
		);
	}
	if (!parsed.emdashIntegration) {
		addError(
			errors,
			"ASTRO_EMDASH_INTEGRATION_MISSING",
			"astro.config.mjs",
			"emdash/astro integration is required",
		);
	}
	if (!emdashCloudflareImport.names.includes("d1")) {
		addError(
			errors,
			"ASTRO_D1_IMPORT_MISSING",
			"astro.config.mjs",
			"must import d1 from @emdash-cms/cloudflare",
		);
	}
	if (!emdashCloudflareImport.names.includes("r2")) {
		addError(
			errors,
			"ASTRO_R2_IMPORT_MISSING",
			"astro.config.mjs",
			"must import r2 from @emdash-cms/cloudflare",
		);
	}
	const d1Body = extractCallObject(clean, "\\bd1");
	if (d1Body !== null) {
		parsed.d1 = {
			binding: readStringProperty(d1Body, "binding"),
			session: readStringProperty(d1Body, "session"),
			coalesce: readBooleanProperty(d1Body, "coalesce"),
		};
	}
	if (
		parsed.d1?.binding !== "DB" ||
		parsed.d1?.session !== "disabled" ||
		parsed.d1?.coalesce !== false
	) {
		addError(
			errors,
			"ASTRO_D1_CONFIG_INVALID",
			"astro.config.mjs",
			'EmDash D1 must remain d1({ binding: "DB", session: "disabled", coalesce: false })',
		);
	}
	const r2Body = extractCallObject(clean, "\\br2");
	if (r2Body !== null) {
		parsed.r2 = {
			binding: readStringProperty(r2Body, "binding"),
			hasPublicUrl: /\bpublicUrl\s*:/.test(r2Body),
		};
	}
	if (parsed.r2?.binding !== "MEDIA") {
		addError(
			errors,
			"ASTRO_R2_CONFIG_INVALID",
			"astro.config.mjs",
			'EmDash storage must remain r2({ binding: "MEDIA" })',
		);
	}
	if (parsed.r2?.hasPublicUrl) {
		addError(
			errors,
			"ASTRO_R2_PUBLIC_URL_UNAPPROVED",
			"astro.config.mjs",
			"publicUrl must not be enabled before public/private media boundary and D3 approval",
		);
	}
	return parsed;
}

function validateWorkerSource(source, errors) {
	if (typeof source !== "string") {
		addError(errors, "WORKER_SOURCE_MISSING", "src/worker.ts", "file is missing");
		return false;
	}
	const clean = stripJsComments(source);
	const valid =
		/export\s*\{[\s\S]*?\bEmDashWorker\s+as\s+default\b[\s\S]*?\}\s*from\s*["']@emdash-cms\/cloudflare\/worker["']/.test(
			clean,
		) && /\bEmDashRoom\b/.test(clean);
	if (!valid) {
		addError(
			errors,
			"WORKER_EXPORT_INVALID",
			"src/worker.ts",
			"must export EmDashWorker as default and EmDashRoom from @emdash-cms/cloudflare/worker",
		);
	}
	return valid;
}

function readJsonSafe(filePath, relativePath, root, errors) {
	if (!existsSync(filePath)) {
		addError(errors, "FILE_MISSING", relativePath, "required file is missing");
		return null;
	}
	try {
		return readJson(filePath);
	} catch (error) {
		addError(
			errors,
			"JSON_PARSE_ERROR",
			relativePath,
			error instanceof Error ? error.message : String(error),
		);
		return null;
	}
}

function detectNpmVersion() {
	const userAgent = process.env.npm_config_user_agent ?? "";
	const fromNpm = /^npm\/([^\s]+)/.exec(userAgent);
	if (fromNpm) return fromNpm[1];
	const isWindows = process.platform === "win32";
	const command = isWindows ? process.env.ComSpec || "cmd.exe" : "npm";
	const args = isWindows ? ["/d", "/s", "/c", "npm --version"] : ["--version"];
	return execFileSync(command, args, {
		encoding: "utf8",
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

export function readDeploymentFacts(rootDirectory, runtimeOverrides = {}) {
	const root = resolve(rootDirectory);
	const readErrors = [];
	const packageJson = readJsonSafe(join(root, "package.json"), "package.json", root, readErrors);
	const lockfile = readJsonSafe(
		join(root, "package-lock.json"),
		"package-lock.json",
		root,
		readErrors,
	);
	const versionMatrix = readJsonSafe(
		join(root, "infra", "version-matrix.json"),
		"infra/version-matrix.json",
		root,
		readErrors,
	);
	const deploymentProfile = readJsonSafe(
		join(root, "infra", "deployment-profile.json"),
		"infra/deployment-profile.json",
		root,
		readErrors,
	);
	const activeRegistry = readJsonSafe(
		join(root, "src", "industry", "active.json"),
		"src/industry/active.json",
		root,
		readErrors,
	);
	const lockfileText = readTextIfExists(join(root, "package-lock.json"));
	const packDir = join(root, "industry-packs", "advertising");
	let packValidation = null;
	try {
		packValidation = validatePackDirectory(packDir);
	} catch (error) {
		addError(
			readErrors,
			"PACK_VALIDATION_EXCEPTION",
			"industry-packs/advertising",
			error instanceof Error ? error.message : String(error),
		);
	}
	const installedPackageNames = new Set([
		...Object.keys(packageJson?.dependencies ?? {}),
		...Object.keys(packageJson?.devDependencies ?? {}),
	]);
	const installedPackages = {};
	for (const name of installedPackageNames) {
		const packagePath = join(root, "node_modules", ...name.split("/"), "package.json");
		if (!existsSync(packagePath)) continue;
		try {
			const installed = readJson(packagePath);
			installedPackages[name] = {
				version: installed.version ?? null,
				engines: installed.engines ?? null,
				peerDependencies: installed.peerDependencies ?? null,
			};
		} catch {
			installedPackages[name] = null;
		}
	}
	let npmVersion = runtimeOverrides.npmVersion ?? null;
	if (npmVersion === null) {
		try {
			npmVersion = detectNpmVersion();
		} catch (error) {
			addError(
				readErrors,
				"NPM_VERSION_UNAVAILABLE",
				"runtime.npm",
				error instanceof Error ? error.message : String(error),
			);
		}
	}
	return {
		root,
		packageJson,
		lockfile,
		lockfileHash: lockfileText === null ? null : `sha256:${sha256Hex(lockfileText)}`,
		versionMatrix,
		deploymentProfile,
		activeRegistry,
		packValidation,
		installedPackages,
		runtime: {
			nodeVersion: runtimeOverrides.nodeVersion ?? process.version,
			npmVersion,
		},
		files: {
			cloudflareConfig: readTextIfExists(join(root, "cloudflare.config.ts")),
			astroConfig: readTextIfExists(join(root, "astro.config.mjs")),
			workerSource: readTextIfExists(join(root, "src", "worker.ts")),
			cloudflareTypes: readTextIfExists(
				join(root, ".cloudflare", "types", "index.d.ts"),
			),
			gitignore: readTextIfExists(join(root, ".gitignore")),
			envExample: readTextIfExists(join(root, "infra", "env.example")),
		},
		readErrors,
	};
}

function validateConfigurationFiles(facts, profile, errors, warnings) {
	const parsed = parseCloudflareConfig(facts.files.cloudflareConfig, errors);
	const astro = parseAstroConfig(facts.files.astroConfig, errors);
	validateWorkerSource(facts.files.workerSource, errors);
	if (
		typeof facts.files.cloudflareTypes === "string" &&
		(!facts.files.cloudflareTypes.includes("Generated by @cloudflare/config") ||
			!facts.files.cloudflareTypes.includes("cf/config"))
	) {
		addError(
			errors,
			"CLOUDFLARE_TYPES_NOT_OFFICIAL",
			".cloudflare/types/index.d.ts",
			"generated types must originate from @cloudflare/config",
		);
	} else if (!facts.files.cloudflareTypes) {
		addWarning(
			warnings,
			"CLOUDFLARE_TYPES_NOT_GENERATED",
			".cloudflare/types/index.d.ts",
			"generated Cloudflare types are absent in this checkout",
		);
	}

	if (isRecord(profile)) {
		if (profile.worker?.configFile !== "cloudflare.config.ts") {
			addError(errors, "PROFILE_WORKER_CONFIG_MISMATCH", "infra/deployment-profile.json.worker.configFile", 'must be "cloudflare.config.ts"');
		}
		if (profile.worker?.entrypoint !== parsed.entrypoint) {
			addError(errors, "PROFILE_WORKER_ENTRYPOINT_MISMATCH", "infra/deployment-profile.json.worker.entrypoint", "must match cloudflare.config.ts");
		}
		if (profile.worker?.name !== parsed.workerName) {
			addError(errors, "PROFILE_WORKER_NAME_MISMATCH", "infra/deployment-profile.json.worker.name", "must match cloudflare.config.ts");
		}
		if (profile.worker?.compatibilityDate !== parsed.compatibilityDate) {
			addError(errors, "PROFILE_COMPATIBILITY_DATE_MISMATCH", "infra/deployment-profile.json.worker.compatibilityDate", "must match cloudflare.config.ts");
		}
		if (!isDeepStrictEqual(profile.worker?.compatibilityFlags, parsed.compatibilityFlags)) {
			addError(errors, "PROFILE_COMPATIBILITY_FLAGS_MISMATCH", "infra/deployment-profile.json.worker.compatibilityFlags", "must match cloudflare.config.ts");
		}
		const bindings = profile.bindings;
		if (bindings?.d1?.bindingName !== parsed.d1Binding || bindings?.d1?.resourceName !== parsed.d1ResourceName) {
			addError(errors, "PROFILE_D1_BINDING_MISMATCH", "infra/deployment-profile.json.bindings.d1", "must match cloudflare.config.ts DB binding");
		}
		if (bindings?.d1?.officialHelper !== "bindings.d1") {
			addError(errors, "PROFILE_D1_HELPER_INVALID", "infra/deployment-profile.json.bindings.d1.officialHelper", "must be bindings.d1");
		}
		if (bindings?.r2?.bindingName !== parsed.r2Binding || bindings?.r2?.resourceName !== parsed.r2ResourceName) {
			addError(errors, "PROFILE_R2_BINDING_MISMATCH", "infra/deployment-profile.json.bindings.r2", "must match cloudflare.config.ts MEDIA binding");
		}
		if (bindings?.r2?.officialHelper !== "bindings.r2" || bindings?.r2?.publicUrlEnabled !== false) {
			addError(errors, "PROFILE_R2_POLICY_INVALID", "infra/deployment-profile.json.bindings.r2", "must use bindings.r2 and leave publicUrl disabled");
		}
		const durable = bindings?.durableObject;
		if (
			durable?.bindingName !== parsed.durableObjectBinding ||
			durable?.workerName !== parsed.durableObjectWorker ||
			durable?.exportName !== parsed.durableObjectExportName ||
			durable?.storage !== parsed.durableObjectExportStorage
		) {
			addError(errors, "PROFILE_DO_BINDING_MISMATCH", "infra/deployment-profile.json.bindings.durableObject", "must match EMDASH_ROOMS/EmDashRoom in cloudflare.config.ts");
		}
		if (
			durable?.officialBindingHelper !== "bindings.durableObject" ||
			durable?.officialExportHelper !== "exports.durableObject"
		) {
			addError(errors, "PROFILE_DO_HELPER_INVALID", "infra/deployment-profile.json.bindings.durableObject", "official durableObject helpers are required");
		}
		const cron = bindings?.cron;
		if (
			cron?.officialHelper !== "triggers.scheduled" ||
			!isDeepStrictEqual(cron?.schedules, parsed.cronSchedules)
		) {
			addError(errors, "PROFILE_CRON_MISMATCH", "infra/deployment-profile.json.bindings.cron", "must match triggers.scheduled in cloudflare.config.ts");
		}
		if (parsed.durableObjectWorker !== parsed.workerName) {
			addError(errors, "DO_WORKER_NAME_MISMATCH", "cloudflare.config.ts", "durable object worker must match worker.name");
		}
		if (parsed.durableObjectExportName !== "EmDashRoom") {
			addError(errors, "DO_EXPORT_NAME_INVALID", "cloudflare.config.ts", "durable object exportName must be EmDashRoom");
		}
		if (parsed.durableObjectExportStorage !== "sqlite") {
			addError(errors, "DO_STORAGE_INVALID", "cloudflare.config.ts", "EmDashRoom must use sqlite-backed durable object storage");
		}
	}
	if (astro.d1 && parsed.d1Binding && astro.d1.binding !== parsed.d1Binding) {
		addError(errors, "ASTRO_CF_D1_BINDING_MISMATCH", "astro.config.mjs", "EmDash D1 binding must match cloudflare.config.ts");
	}
	if (astro.r2 && parsed.r2Binding && astro.r2.binding !== parsed.r2Binding) {
		addError(errors, "ASTRO_CF_R2_BINDING_MISMATCH", "astro.config.mjs", "EmDash R2 binding must match cloudflare.config.ts");
	}
	return { cloudflare: parsed, astro };
}

function validatePackAndRegistry(facts, matrix, errors, warnings) {
	const packMatrix = matrix?.industryPack;
	const validation = facts.packValidation;
	if (!isRecord(packMatrix)) {
		addError(errors, "MATRIX_INDUSTRY_PACK_MISSING", "infra/version-matrix.json.industryPack", "industry pack pin is required");
		return;
	}
	if (!isRecord(validation)) {
		addError(errors, "PACK_VALIDATION_UNAVAILABLE", "industry-packs/advertising", "pack validation did not run");
		return;
	}
	if (!validation.valid) {
		addError(errors, "PACK_VALIDATION_FAILED", "industry-packs/advertising", validation.conflicts.join("; "));
	}
	if (validation.packId !== packMatrix.id || validation.packVersion !== packMatrix.version) {
		addError(errors, "PACK_VERSION_MISMATCH", "infra/version-matrix.json.industryPack", "matrix pack id/version must match validated pack");
	}
	if (validation.manifestHash !== packMatrix.manifestHash) {
		addError(errors, "MANIFEST_HASH_MISMATCH", "infra/version-matrix.json.industryPack.manifestHash", "pack manifestHash differs from pinned matrix value");
	}
	const active = facts.activeRegistry;
	if (!isRecord(active)) {
		addError(errors, "ACTIVE_REGISTRY_MISSING", "src/industry/active.json", "run compose-seed before deployment validation");
	} else {
		if (active.packId !== packMatrix.id || active.packVersion !== packMatrix.version) {
			addError(errors, "ACTIVE_PACK_MISMATCH", "src/industry/active.json", "packId/packVersion must match version matrix");
		}
		if (active.manifestHash !== validation.manifestHash) {
			addError(errors, "ACTIVE_MANIFEST_HASH_MISMATCH", "src/industry/active.json.manifestHash", "active.json is stale relative to pack manifestHash");
		}
		if (!Array.isArray(active.modules) || active.modules.length !== 10) {
			addError(errors, "ACTIVE_MODULE_COUNT_INVALID", "src/industry/active.json.modules", "must contain ten modules");
		}
		if (!Array.isArray(active.contentCenters) || active.contentCenters.length !== 5) {
			addError(errors, "ACTIVE_CENTER_COUNT_INVALID", "src/industry/active.json.contentCenters", "must contain five public content centers");
		}
		if (!Array.isArray(active.conflicts) || active.conflicts.length !== 0) {
			addError(errors, "ACTIVE_CONFLICTS_NONEMPTY", "src/industry/active.json.conflicts", "active registry conflicts must be empty");
		}
	}
	if (matrix?.themeRelease?.version === null || matrix?.themeRelease?.status !== "released") {
		addWarning(
			warnings,
			"THEME_RELEASE_UNASSIGNED",
			"infra/version-matrix.json.themeRelease",
			"generic theme release version is not assigned; package 0.0.3 does not prove Advertising compatibility.theme >=1.0.0 <2.0.0",
		);
	}
}

function validateRegion(profile, errors) {
	const region = profile?.region;
	if (!isRecord(region)) {
		addError(errors, "REGION_POLICY_MISSING", "infra/deployment-profile.json.region", "region policy is required");
		return region;
	}
	if (region.performanceHint !== "APAC") {
		addError(errors, "REGION_HINT_INVALID", "infra/deployment-profile.json.region.performanceHint", 'must be "APAC"');
	}
	for (const flag of [
		"isChineseMainland",
		"mainlandDataResidenceGuaranteed",
		"chinaNetworkAvailabilityClaimed",
	]) {
		if (region[flag] !== false) {
			addError(errors, "APAC_MAINLAND_MISREPRESENTATION", `infra/deployment-profile.json.region.${flag}`, "must be false; APAC must not be described as Chinese mainland/China Network");
		}
	}
	if (
		typeof region.statement !== "string" ||
		!/\bnot\b/i.test(region.statement) ||
		/\bAPAC\s+(?:is|equals|=)\s+(?:Chinese mainland|China mainland|mainland China)\b/i.test(region.statement)
	) {
		addError(errors, "REGION_STATEMENT_INVALID", "infra/deployment-profile.json.region.statement", "statement must explicitly deny APAC-as-mainland equivalence");
	}
	return region;
}

function validateEnvironmentIsolation(profile, warnings, errors) {
	const isolation = profile?.environmentIsolation;
	if (!isRecord(isolation)) {
		addError(errors, "ENVIRONMENT_ISOLATION_MISSING", "infra/deployment-profile.json.environmentIsolation", "must define environment isolation policy");
		return;
	}
	if (isolation.required !== true) {
		addError(errors, "ENVIRONMENT_ISOLATION_NOT_REQUIRED", "infra/deployment-profile.json.environmentIsolation.required", "must be true");
	}
	if (isolation.currentConfigurationProvidesNamedEnvironments !== true) {
		addWarning(
			warnings,
			"ENVIRONMENT_SPLIT_NOT_CONFIGURED",
			"infra/deployment-profile.json.environmentIsolation",
			"cloudflare.config.ts currently declares one baseline resource set; isolated named environments remain a D3 prerequisite",
		);
	}
	for (const environmentName of DIRECT_ENV_ORDER) {
		const environment = isolation.environments?.[environmentName];
		if (!isRecord(environment)) {
			addError(errors, "ENVIRONMENT_POLICY_MISSING", `infra/deployment-profile.json.environmentIsolation.environments.${environmentName}`, "environment policy is required");
			continue;
		}
		if (environmentName === "local") {
			if (environment.resourceNamesMatchBaseline !== true) {
				addError(errors, "LOCAL_BASELINE_POLICY_INVALID", "infra/deployment-profile.json.environmentIsolation.environments.local", "local environment must identify the baseline resource names");
			}
		} else {
			if (environment.isolatedResourcesRequired !== true) {
				addError(errors, "ENVIRONMENT_ISOLATION_DISABLED", `infra/deployment-profile.json.environmentIsolation.environments.${environmentName}`, "isolated resources are required");
			}
			if (environment.resourceNamesMatchBaseline !== false) {
				addError(errors, "ENVIRONMENT_RESOURCE_REUSE", `infra/deployment-profile.json.environmentIsolation.environments.${environmentName}`, "must not reuse baseline resource names");
			}
		}
		if (environment.deploymentApproved !== false) {
			addError(errors, "DEPLOYMENT_APPROVAL_OUT_OF_SCOPE", `infra/deployment-profile.json.environmentIsolation.environments.${environmentName}.deploymentApproved`, "no environment deployment is approved by this local preflight");
		}
	}
}

function validateSecretsAndEnvironment(facts, profile, errors) {
	const config = profile?.environmentAndSecrets;
	if (!isRecord(config)) {
		addError(errors, "SECRET_INVENTORY_MISSING", "infra/deployment-profile.json.environmentAndSecrets", "secret policy is required");
		return { namesInTemplate: [] };
	}
	if (config.templateFile !== "infra/env.example") {
		addError(errors, "SECRET_TEMPLATE_PATH_INVALID", "infra/deployment-profile.json.environmentAndSecrets.templateFile", 'must be "infra/env.example"');
	}
	if (!Array.isArray(config.inventory) || config.inventory.length === 0) {
		addError(errors, "SECRET_INVENTORY_EMPTY", "infra/deployment-profile.json.environmentAndSecrets.inventory", "inventory must not be empty");
	}
	const template = facts.files.envExample;
	const namesInTemplate = [];
	if (typeof template !== "string") {
		addError(errors, "SECRET_TEMPLATE_MISSING", "infra/env.example", "names-only environment template is missing");
	} else {
		for (const [lineIndex, rawLine] of template.split(/\r?\n/).entries()) {
			const line = rawLine.trim();
			if (line.length === 0 || line.startsWith("#")) continue;
			const normalized = line.replace(/^export\s+/, "");
			const equalsIndex = normalized.indexOf("=");
			if (equalsIndex <= 0) {
				addError(errors, "SECRET_TEMPLATE_LINE_INVALID", `infra/env.example:${lineIndex + 1}`, "non-comment lines must be NAME=");
				continue;
			}
			const name = normalized.slice(0, equalsIndex).trim();
			const value = normalized.slice(equalsIndex + 1).trim();
			if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
				addError(errors, "SECRET_TEMPLATE_NAME_INVALID", `infra/env.example:${lineIndex + 1}`, `invalid variable name "${name}"`);
			}
			if (value.length > 0) {
				addError(errors, "SECRET_TEMPLATE_VALUE_FORBIDDEN", `infra/env.example:${lineIndex + 1}`, "tracked template must not contain any value");
			}
			namesInTemplate.push(name);
		}
	}
	const inventoryNames = [];
	for (const entry of config.inventory ?? []) {
		if (!expectSecretField(entry?.name, errors, "SECRET_INVENTORY_NAME_INVALID")) continue;
		inventoryNames.push(entry.name);
		if (!namesInTemplate.includes(entry.name)) {
			addError(errors, "SECRET_TEMPLATE_NAME_MISSING", "infra/env.example", `missing inventory variable ${entry.name}`);
		}
		if (entry.trackedInRepository !== false) {
			addError(errors, "SECRET_TRACKED_IN_REPOSITORY", "infra/deployment-profile.json.environmentAndSecrets.inventory", `${entry.name} must set trackedInRepository=false`);
		}
		if (entry.kind === "worker-secret" && entry.backupRequired !== true) {
			addError(errors, "WORKER_SECRET_BACKUP_NOT_REQUIRED", "infra/deployment-profile.json.environmentAndSecrets.inventory", `${entry.name} must require an independent backup`);
		}
		if (typeof entry.rotation !== "string" || entry.rotation.trim().length === 0) {
			addError(errors, "SECRET_ROTATION_POLICY_MISSING", "infra/deployment-profile.json.environmentAndSecrets.inventory", `${entry.name} must document rotation`);
		}
	}
	if (new Set(inventoryNames).size !== inventoryNames.length) {
		addError(errors, "SECRET_INVENTORY_DUPLICATE", "infra/deployment-profile.json.environmentAndSecrets.inventory", "duplicate secret/environment name");
	}
	const gitignore = facts.files.gitignore;
	if (typeof gitignore !== "string") {
		addError(errors, "GITIGNORE_MISSING", ".gitignore", "secret ignore rules are required");
	} else {
		const lines = new Set(gitignore.split(/\r?\n/).map((line) => line.trim()));
		for (const pattern of [".env", ".env.*", ".dev.vars", ".dev.vars.*"]) {
			if (!lines.has(pattern)) {
				addError(errors, "SECRET_GITIGNORE_RULE_MISSING", ".gitignore", `must ignore ${pattern}`);
			}
		}
	}
	for (const [relativePath, source] of [
		["cloudflare.config.ts", facts.files.cloudflareConfig],
		["astro.config.mjs", facts.files.astroConfig],
		["src/worker.ts", facts.files.workerSource],
	]) {
		if (typeof source !== "string") continue;
		const clean = stripJsComments(source);
		if (
			/\b(?:[a-z0-9_]*(?:secret|token|api[_-]?key|password|encryption[_-]?key)[a-z0-9_]*)\s*[:=]\s*["'][^"']{4,}["']/i.test(
				clean,
			)
		) {
			addError(errors, "HARDCODED_SECRET_DETECTED", relativePath, "possible hardcoded secret literal in tracked configuration");
		}
	}
	return { namesInTemplate };
}

function expectSecretField(value, errors, code) {
	if (typeof value !== "string" || value.trim().length === 0) {
		addError(errors, code, "infra/deployment-profile.json.environmentAndSecrets.inventory", "must contain a non-empty name");
		return false;
	}
	return true;
}

function validateBackupAndRollback(profile, errors, warnings) {
	const backup = profile?.backup;
	if (!isRecord(backup)) {
		addError(errors, "BACKUP_POLICY_MISSING", "infra/deployment-profile.json.backup", "backup policy is required");
	} else {
		if (backup.requiredBeforeAnyApprovedReleaseOrMigration !== true) {
			addError(errors, "BACKUP_NOT_REQUIRED", "infra/deployment-profile.json.backup.requiredBeforeAnyApprovedReleaseOrMigration", "must be true");
		}
		if (backup.jsonBackupIsRecoveryPoint !== false) {
			addError(errors, "JSON_BACKUP_MISREPRESENTED", "infra/deployment-profile.json.backup.jsonBackupIsRecoveryPoint", "must be false");
		}
		if (backup.restoreValidationRequired !== true) {
			addError(errors, "RESTORE_VALIDATION_NOT_REQUIRED", "infra/deployment-profile.json.backup.restoreValidationRequired", "must be true");
		}
		const artifactText = (backup.pairedArtifacts ?? []).join(" ");
		for (const [token, label] of [
			["Worker", "Worker artifact"],
			["D1", "D1 recovery point/dump"],
			["R2", "R2 object backup"],
			["Secret", "independent Secret backup"],
			["manifestHash", "pack manifestHash"],
		]) {
			if (!artifactText.includes(token)) {
				addError(errors, "BACKUP_PAIRED_ARTIFACT_MISSING", "infra/deployment-profile.json.backup.pairedArtifacts", `must include ${label}`);
			}
		}
		if (backup.remoteBackupExecuted !== false) {
			addError(errors, "REMOTE_BACKUP_CLAIM_OUT_OF_SCOPE", "infra/deployment-profile.json.backup.remoteBackupExecuted", "must be false in this local preflight");
		} else {
			addWarning(warnings, "REMOTE_BACKUP_NOT_EXECUTED", "infra/deployment-profile.json.backup.remoteBackupExecuted", "no remote backup has been created or verified");
		}
	}
	const rollback = profile?.rollback;
	if (!isRecord(rollback)) {
		addError(errors, "ROLLBACK_POLICY_MISSING", "infra/deployment-profile.json.rollback", "rollback policy is required");
	} else {
		for (const flag of [
			"stopWritesFirst",
			"workerRollbackIsNotDatabaseRollback",
			"pairedRestoreRequired",
			"forwardOnlyMigrations",
		]) {
			if (rollback[flag] !== true) {
				addError(errors, "ROLLBACK_SAFETY_FLAG_MISSING", `infra/deployment-profile.json.rollback.${flag}`, "must be true");
			}
		}
		if (!Array.isArray(rollback.restoreSteps) || rollback.restoreSteps.length < 4) {
			addError(errors, "ROLLBACK_STEPS_INCOMPLETE", "infra/deployment-profile.json.rollback.restoreSteps", "at least four ordered recovery steps are required");
		}
		if (rollback.rollbackDrillExecuted !== false) {
			addError(errors, "ROLLBACK_DRILL_CLAIM_OUT_OF_SCOPE", "infra/deployment-profile.json.rollback.rollbackDrillExecuted", "must be false in this local preflight");
		} else {
			addWarning(warnings, "ROLLBACK_DRILL_NOT_EXECUTED", "infra/deployment-profile.json.rollback.rollbackDrillExecuted", "rollback and paired restore have not been drilled");
		}
	}
}

export function evaluateDeploymentFacts(facts) {
	const errors = [...(facts.readErrors ?? [])];
	const warnings = [];
	const packageJson = facts.packageJson;
	const lockfile = facts.lockfile;
	const matrix = facts.versionMatrix;
	const profile = facts.deploymentProfile;
	const runtimeChecks = {};
	const packageVersions = {};

	if (!isRecord(packageJson)) {
		addError(errors, "PACKAGE_JSON_INVALID", "package.json", "package.json must be a JSON object");
	}
	if (!isRecord(lockfile)) {
		addError(errors, "LOCKFILE_INVALID", "package-lock.json", "package-lock.json must be a JSON object");
	}
	if (!isRecord(matrix)) {
		addError(errors, "VERSION_MATRIX_INVALID", "infra/version-matrix.json", "version matrix must be a JSON object");
	}
	if (!isRecord(profile)) {
		addError(errors, "DEPLOYMENT_PROFILE_INVALID", "infra/deployment-profile.json", "deployment profile must be a JSON object");
	}

	if (isRecord(matrix) && isRecord(packageJson) && isRecord(lockfile)) {
		if (lockfile.lockfileVersion !== matrix.lockfile?.lockfileVersion) {
			addError(errors, "LOCKFILE_VERSION_MISMATCH", "package-lock.json.lockfileVersion", `expected ${matrix.lockfile?.lockfileVersion}`);
		}
		if (
			matrix.lockfile?.sha256 &&
			facts.lockfileHash !== matrix.lockfile.sha256
		) {
			addError(
				errors,
				"LOCKFILE_HASH_MISMATCH",
				"package-lock.json",
				"lockfile hash differs from the pinned version matrix",
			);
		}
		if (lockfile.name !== packageJson.name || lockfile.version !== packageJson.version) {
			addError(errors, "LOCKFILE_PROJECT_IDENTITY_MISMATCH", "package-lock.json", "root name/version must match package.json");
		}
		const rootLockPackage = lockfile.packages?.[""];
		if (
			!isRecord(rootLockPackage) ||
			!isDeepStrictEqual(rootLockPackage.dependencies ?? {}, packageJson.dependencies ?? {}) ||
			!isDeepStrictEqual(rootLockPackage.devDependencies ?? {}, packageJson.devDependencies ?? {})
		) {
			addError(errors, "LOCKFILE_ROOT_MISMATCH", "package-lock.json.packages['']", "root dependency ranges must match package.json");
		}
		const declared = {
			...(packageJson.dependencies ?? {}),
			...(packageJson.devDependencies ?? {}),
		};
		for (const [name, spec] of Object.entries(declared)) {
			const lockEntry = lockfile.packages?.[`node_modules/${name}`];
			if (!isRecord(lockEntry) || typeof lockEntry.version !== "string") {
				addError(errors, "LOCK_PACKAGE_MISSING", "package-lock.json", `missing locked package ${name}`);
				continue;
			}
			packageVersions[name] = lockEntry.version;
			if (!satisfiesRange(lockEntry.version, spec)) {
				addError(errors, "LOCK_VERSION_OUT_OF_RANGE", `package-lock.json:${name}`, `${lockEntry.version} does not satisfy ${spec}`);
			}
			if (typeof lockEntry.integrity !== "string" || lockEntry.integrity.length === 0) {
				addError(errors, "LOCK_INTEGRITY_MISSING", `package-lock.json:${name}`, "resolved package must carry an integrity value");
			}
			const pinned = matrix.packages?.[name];
			if (!isRecord(pinned)) {
				addError(errors, "MATRIX_PACKAGE_MISSING", "infra/version-matrix.json.packages", `direct dependency ${name} is not recorded in the version matrix`);
			} else {
				if (pinned.spec !== spec) {
					addError(errors, "MATRIX_SPEC_MISMATCH", `infra/version-matrix.json.packages.${name}.spec`, `expected package.json spec ${spec}`);
				}
				if (pinned.lockedVersion !== lockEntry.version) {
					addError(errors, "MATRIX_LOCKED_VERSION_MISMATCH", `infra/version-matrix.json.packages.${name}.lockedVersion`, `expected ${lockEntry.version}`);
				}
			}
			const installed = facts.installedPackages?.[name];
			if (!isRecord(installed)) {
				addError(errors, "INSTALLED_PACKAGE_MISSING", `node_modules/${name}`, "package is not installed; run approved clean install before build");
			} else if (installed.version !== lockEntry.version) {
				addError(errors, "INSTALLED_VERSION_DRIFT", `node_modules/${name}`, `installed ${installed.version} differs from lockfile ${lockEntry.version}`);
			}
		}
		for (const matrixName of Object.keys(matrix.packages ?? {})) {
			if (!Object.hasOwn(declared, matrixName)) {
				addError(errors, "MATRIX_PACKAGE_NOT_DECLARED", `infra/version-matrix.json.packages.${matrixName}`, "matrix package is not a direct package.json dependency");
			}
		}

		for (const pairing of matrix.pairing ?? []) {
			const versions = (pairing.packages ?? []).map((name) => packageVersions[name]);
			if (
				versions.length === 0 ||
				versions.some((version) => typeof version !== "string") ||
				!versions.every((version) => version === versions[0])
			) {
				addError(errors, "PACKAGE_PAIR_VERSION_MISMATCH", "infra/version-matrix.json.pairing", `${pairing.id ?? "pairing"} requires exact same versions`);
			}
			if (pairing.expected && versions.some((version) => version !== pairing.expected)) {
				addError(errors, "PACKAGE_PAIR_EXPECTED_VERSION", "infra/version-matrix.json.pairing", `${pairing.id ?? "pairing"} must remain pinned at ${pairing.expected}`);
			}
		}
		const emdashVersion = packageVersions.emdash;
		const adapterVersion = packageVersions["@emdash-cms/cloudflare"];
		if (emdashVersion !== adapterVersion) {
			addError(errors, "EMDASH_ADAPTER_VERSION_MISMATCH", "package-lock.json", `emdash ${emdashVersion} and @emdash-cms/cloudflare ${adapterVersion} must be identical`);
		}
		if (emdashVersion !== matrix.industryPack?.compatibility?.emdash) {
			addError(errors, "EMDASH_PACK_COMPATIBILITY_MISMATCH", "package-lock.json", `emdash ${emdashVersion} does not satisfy pack compatibility ${matrix.industryPack?.compatibility?.emdash}`);
		}
		const adapterInstalled = facts.installedPackages?.["@emdash-cms/cloudflare"];
		const emdashInstalled = facts.installedPackages?.emdash;
		const astroVersion = packageVersions.astro;
		const wranglerVersion = packageVersions.wrangler;
		if (isRecord(adapterInstalled?.peerDependencies)) {
			for (const [name, range] of [
				["emdash", emdashVersion],
				["astro", astroVersion],
				["wrangler", wranglerVersion],
			]) {
				const peerRange = adapterInstalled.peerDependencies[name];
				if (peerRange && !satisfiesRange(range, peerRange)) {
					addError(errors, "ADAPTER_PEER_MISMATCH", "node_modules/@emdash-cms/cloudflare/package.json", `peer ${name} ${peerRange} is not satisfied by ${range}`);
				}
			}
		}
		if (isRecord(emdashInstalled?.peerDependencies)) {
			const astroPeer = emdashInstalled.peerDependencies.astro;
			if (astroPeer && !satisfiesRange(astroVersion, astroPeer)) {
				addError(errors, "EMDASH_ASTRO_PEER_MISMATCH", "node_modules/emdash/package.json", `Astro ${astroVersion} does not satisfy ${astroPeer}`);
			}
		}
	}

	if (isRecord(matrix) && isRecord(facts.runtime)) {
		const nodeVersion = facts.runtime.nodeVersion;
		const npmVersion = facts.runtime.npmVersion;
		const node = parseSemver(nodeVersion);
		const npm = parseSemver(npmVersion);
		runtimeChecks.nodeVersion = nodeVersion;
		runtimeChecks.npmVersion = npmVersion;
		runtimeChecks.nodeSupported =
			Boolean(node) &&
			(matrix.runtime?.node?.supportedRanges ?? []).some((range) =>
				satisfiesRange(nodeVersion, range),
			);
		runtimeChecks.nodeMinimum =
			Boolean(node) &&
			satisfiesRange(nodeVersion, `>=${matrix.runtime?.node?.minimum ?? "0.0.0"}`);
		runtimeChecks.npmSupported =
			Boolean(npm) &&
			satisfiesRange(npmVersion, `>=${matrix.runtime?.npm?.minimum ?? "0.0.0"}`);
		if (!runtimeChecks.nodeSupported) {
			addError(errors, "NODE_VERSION_UNSUPPORTED", "runtime.node", `${nodeVersion} is outside supported ranges ${JSON.stringify(matrix.runtime?.node?.supportedRanges ?? [])}`);
		}
		if (!runtimeChecks.nodeMinimum) {
			addError(errors, "NODE_VERSION_BELOW_MINIMUM", "runtime.node", `${nodeVersion} is below ${matrix.runtime?.node?.minimum}`);
		}
		if (!runtimeChecks.npmSupported) {
			addError(errors, "NPM_VERSION_UNSUPPORTED", "runtime.npm", `${npmVersion} is below ${matrix.runtime?.npm?.minimum}`);
		}
	}

	const configuration = validateConfigurationFiles(facts, profile, errors, warnings);
	validatePackAndRegistry(facts, matrix, errors, warnings);
	const region = validateRegion(profile, errors);
	validateEnvironmentIsolation(profile, warnings, errors);
	const secrets = validateSecretsAndEnvironment(facts, profile, errors);
	validateBackupAndRollback(profile, errors, warnings);

	if (isRecord(profile?.deploymentApproval)) {
		if (profile.deploymentApproval.productionReleaseApproved !== false) {
			addError(errors, "PRODUCTION_RELEASE_NOT_APPROVED", "infra/deployment-profile.json.deploymentApproval.productionReleaseApproved", "must be false");
		}
		if (profile.deploymentApproval.remoteOperationsExecuted !== false) {
			addError(errors, "REMOTE_OPERATIONS_CLAIM_OUT_OF_SCOPE", "infra/deployment-profile.json.deploymentApproval.remoteOperationsExecuted", "must be false");
		}
	}
	if (profile?.scope !== "local-static-preflight-only") {
		addError(errors, "DEPLOYMENT_SCOPE_INVALID", "infra/deployment-profile.json.scope", 'must be "local-static-preflight-only"');
	}

	return {
		valid: errors.length === 0,
		level: "D0/D1-static-local",
		scope: profile?.scope ?? null,
		manifestHash: facts.packValidation?.manifestHash ?? null,
		lockfileHash: facts.lockfileHash,
		runtime: {
			...runtimeChecks,
			required: matrix?.runtime ?? null,
		},
		versions: {
			project: packageJson?.version ?? null,
			lockedPackages: packageVersions,
		},
		industryPack: {
			id: facts.packValidation?.packId ?? null,
			version: facts.packValidation?.packVersion ?? null,
			manifestHash: facts.packValidation?.manifestHash ?? null,
			activeManifestHash: facts.activeRegistry?.manifestHash ?? null,
		},
		cloudflare: configuration.cloudflare,
		astro: configuration.astro,
		region,
		environmentIsolation: profile?.environmentIsolation ?? null,
		secrets: {
			templateNames: secrets.namesInTemplate,
			inventoryCount: profile?.environmentAndSecrets?.inventory?.length ?? 0,
		},
		backupRollback: {
			backupRequired: profile?.backup?.requiredBeforeAnyApprovedReleaseOrMigration ?? null,
			jsonBackupIsRecoveryPoint: profile?.backup?.jsonBackupIsRecoveryPoint ?? null,
			pairedRestoreRequired: profile?.rollback?.pairedRestoreRequired ?? null,
			rollbackDrillExecuted: profile?.rollback?.rollbackDrillExecuted ?? null,
		},
		errors,
		warnings,
		conflicts: summarizeIssues(errors, "error"),
		warningMessages: summarizeIssues(warnings, "warning"),
	};
}

export function validateDeploymentFromRoot(rootDirectory, runtimeOverrides = {}) {
	const facts = readDeploymentFacts(rootDirectory, runtimeOverrides);
	return evaluateDeploymentFacts(facts);
}
