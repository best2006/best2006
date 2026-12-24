import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	ENTRY_GROUPS,
	RELEASE_RECORD_RELATIVE_PATH,
	REQUIRED_CAPABILITIES,
	THEME_VERSION,
	validateThemeRelease,
} from "../../scripts/validate-theme-release.mjs";
import { PROJECT_ROOT, readJson, writeJson } from "./helpers.mjs";

const VALIDATOR_SCRIPT = join(PROJECT_ROOT, "scripts", "validate-theme-release.mjs");
const PACKAGE_JSON_VERSION = readJson(join(PROJECT_ROOT, "package.json")).version;

function copyFilter(sourcePath) {
	const normalized = sourcePath.replaceAll("\\", "/");
	const segments = normalized.split("/");
	const base = segments[segments.length - 1];
	if (
		base === ".env" ||
		base.startsWith(".env.") ||
		base === ".dev.vars" ||
		base.startsWith(".dev.vars.") ||
		base.endsWith(".log") ||
		base.endsWith(".db") ||
		base.endsWith(".sqlite") ||
		base.endsWith(".sqlite3") ||
		base.endsWith(".pem") ||
		base.endsWith(".key")
	) {
		return false;
	}
	return !segments.includes("node_modules") && !segments.includes(".astro") && !segments.includes("dist");
}

function createThemeWorkspace(t) {
	const root = mkdtempSync(join(tmpdir(), "ver006-theme-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));

	for (const relativePath of [
		"package.json",
		"package-lock.json",
		RELEASE_RECORD_RELATIVE_PATH,
		"infra/version-matrix.json",
		"src/industry/routes.manifest.json",
		"src/industry/active.json",
		"seed/seed.json",
	]) {
		const target = join(root, ...relativePath.split("/"));
		mkdirSync(join(target, ".."), { recursive: true });
		cpSync(join(PROJECT_ROOT, ...relativePath.split("/")), target);
	}

	cpSync(
		join(PROJECT_ROOT, "industry-packs", "advertising"),
		join(root, "industry-packs", "advertising"),
		{
			recursive: true,
			filter: (sourcePath) =>
				!sourcePath.replaceAll("\\", "/").split("/").includes("tests"),
		},
	);

	for (const directory of Object.values(ENTRY_GROUPS)) {
		cpSync(join(PROJECT_ROOT, ...directory.split("/")), join(root, ...directory.split("/")), {
			recursive: true,
			filter: copyFilter,
		});
	}

	// Re-anchor hashes to the copied fixture so tests stay deterministic while
	// FE-006 and other owners are editing the live workspace in parallel.
	const refresh = runValidatorCli(root, ["--update", "--json"]);
	if (refresh.status !== 0) {
		throw new Error(
			`Failed to build a valid theme fixture baseline (status ${refresh.status}):\n${refresh.stdout}\n${refresh.stderr}`,
		);
	}

	return root;
}

function recordPathFor(root) {
	return join(root, ...RELEASE_RECORD_RELATIVE_PATH.split("/"));
}

function readRecord(root) {
	return readJson(recordPathFor(root));
}

function writeRecord(root, record) {
	writeJson(recordPathFor(root), record);
}

function baselineRecord(root) {
	return structuredClone(readRecord(root));
}

function restoreRecord(root, baseline) {
	writeRecord(root, structuredClone(baseline));
}

function runValidatorCli(root, args = ["--check", "--json"]) {
	return spawnSync(process.execPath, [VALIDATOR_SCRIPT, "--root", root, ...args], {
		cwd: PROJECT_ROOT,
		encoding: "utf8",
		windowsHide: true,
		maxBuffer: 16 * 1024 * 1024,
	});
}

function parseCliResult(result) {
	try {
		return JSON.parse(result.stdout);
	} catch (error) {
		throw new Error(
			`Validator stdout is not JSON (status ${result.status}): ${error instanceof Error ? error.message : String(error)}\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`,
		);
	}
}

function codesFor(result) {
	return new Set(result.errors.map((entry) => entry.code));
}

function validateRecord(root, mutate) {
	const record = baselineRecord(root);
	mutate(record);
	writeRecord(root, record);
	return validateThemeRelease(root);
}

test("valid release record passes --check with a reproducible sourceDigest", (t) => {
	const root = createThemeWorkspace(t);
	const first = runValidatorCli(root);
	assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
	const firstResult = parseCliResult(first);
	assert.equal(firstResult.valid, true);
	assert.deepEqual(firstResult.errors, []);
	assert.equal(firstResult.id, "commercial-theme");
	assert.equal(firstResult.version, THEME_VERSION);
	assert.equal(firstResult.status, "development");
	assert.equal(firstResult.qaAcceptance.status, "not-accepted");
	assert.match(firstResult.sourceDigest, /^sha256:[0-9a-f]{64}$/);
	assert.equal(firstResult.sourceDigest, firstResult.computedSourceDigest);
	assert.ok(firstResult.fileCount > 0);

	const record = readRecord(root);
	assert.equal(record.version, "1.0.0");
	assert.notEqual(record.version, PACKAGE_JSON_VERSION);
	assert.equal(record.projectPackage.version, PACKAGE_JSON_VERSION);
	assert.equal(record.projectPackage.isThemeReleaseVersion, false);
	assert.equal(record.qaAcceptance.status, "not-accepted");
	assert.equal(Object.keys(record.files).length, record.digestPolicy.fileCount);
	for (const group of Object.keys(ENTRY_GROUPS)) {
		assert.ok(Array.isArray(record.entries[group]));
		assert.ok(record.entries[group].length > 0);
	}
	const capabilityIds = new Set(record.capabilities.map((capability) => capability.id));
	for (const requiredId of REQUIRED_CAPABILITIES) {
		assert(capabilityIds.has(requiredId), `missing capability ${requiredId}`);
	}

	const second = runValidatorCli(root);
	assert.equal(second.status, 0);
	assert.equal(second.stdout, first.stdout, "validator output must be deterministic");
});

test("missing entry file or missing entry group is rejected", async (t) => {
	await t.test("deleting a declared entry file fails", (subtest) => {
		const root = createThemeWorkspace(subtest);
		unlinkSync(join(root, "src", "layouts", "Base.astro"));
		const result = validateThemeRelease(root);
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("ENTRY_MISSING"));
		assert(codes.has("FILE_MISSING"));
		assert(codes.has("SOURCE_FILE_UNRECORDED"));
		assert(codes.has("SOURCE_DIGEST_MISMATCH"));
		const cli = runValidatorCli(root);
		assert.equal(cli.status, 1);
	});

	await t.test("declaring an absent entry path fails", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.entries.components.push("src/components/navigation/DoesNotExist.astro");
		});
		assert.equal(result.valid, false);
		assert(codesFor(result).has("ENTRY_MISSING"));
		assert(codesFor(result).has("ENTRY_NOT_HASHED"));
	});

	await t.test("emptying an entry group fails", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.entries.theme = [];
		});
		assert.equal(result.valid, false);
		assert(codesFor(result).has("ENTRY_GROUP_MISSING"));
	});

	await t.test("entry outside its declared group is rejected", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.entries.layouts.push("src/theme/tokens.ts");
		});
		assert.equal(result.valid, false);
		assert(codesFor(result).has("ENTRY_OUTSIDE_GROUP"));
	});
});

test("version identity and QA acceptance claims are rejected", async (t) => {
	await t.test("project package version 0.0.3 cannot impersonate theme version", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.version = PACKAGE_JSON_VERSION;
		});
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("THEME_VERSION_UNEXPECTED"));
		assert(codes.has("THEME_VERSION_INCOMPATIBLE"));
		assert(codes.has("PROJECT_PACKAGE_VERSION_REUSED"));
	});

	await t.test("incompatible major version is rejected", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.version = "2.0.0";
		});
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("THEME_VERSION_UNEXPECTED"));
		assert(codes.has("THEME_VERSION_INCOMPATIBLE"));
	});

	await t.test("malformed version is rejected", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.version = "v1";
		});
		assert.equal(result.valid, false);
		assert(codesFor(result).has("THEME_VERSION_INVALID"));
	});

	await t.test("project package cannot be marked as the theme release version", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.projectPackage.isThemeReleaseVersion = true;
		});
		assert.equal(result.valid, false);
		assert(codesFor(result).has("PROJECT_PACKAGE_VERSION_MISREPRESENTED"));
	});

	await t.test("development status cannot claim QA acceptance or production release", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.status = "qa-accepted";
			record.qaAcceptance.status = "accepted";
			record.qaAcceptance.acceptedBy = "VER-006";
		});
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("QA_ACCEPTANCE_SELF_CLAIMED"));
		assert(codes.has("THEME_STATUS_INVALID"));
	});
});

test("compatibility and manifest hash mismatches are rejected", async (t) => {
	await t.test("EmDash runtime version mismatch", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.compatibility.emdash = "1.7.0";
		});
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("EMDASH_VERSION_MISMATCH"));
		assert(codes.has("PACK_EMDASH_INCOMPATIBILITY"));
	});

	await t.test("Cloudflare adapter version mismatch", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.compatibility.emdashAdapter = "1.7.0";
		});
		assert.equal(result.valid, false);
		assert(codesFor(result).has("EMDASH_ADAPTER_VERSION_MISMATCH"));
	});

	await t.test("Astro range incompatible with locked Astro", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.compatibility.astro = "^6.0.0";
		});
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("ASTRO_COMPATIBILITY_MISMATCH"));
		assert(codes.has("ASTRO_SPEC_MISMATCH"));
	});

	await t.test("invalid Astro range", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.compatibility.astro = "not-a-range";
		});
		assert.equal(result.valid, false);
		assert(codesFor(result).has("ASTRO_COMPATIBILITY_RANGE_INVALID"));
	});

	await t.test("Advertising version and manifestHash mismatch", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.compatibility.advertising.version = "0.9.0";
			record.compatibility.advertising.manifestHash = `sha256:${"0".repeat(64)}`;
		});
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("ADVERTISING_VERSION_MISMATCH"));
		assert(codes.has("ADVERTISING_MANIFEST_HASH_MISMATCH"));
	});

	await t.test("version matrix manifest drift is rejected", (subtest) => {
		const root = createThemeWorkspace(subtest);
		writeJson(join(root, "infra", "version-matrix.json"), {
			...readJson(join(root, "infra", "version-matrix.json")),
			industryPack: {
				...readJson(join(root, "infra", "version-matrix.json")).industryPack,
				manifestHash: `sha256:${"0".repeat(64)}`,
			},
		});
		const result = validateThemeRelease(root);
		assert.equal(result.valid, false);
		assert(codesFor(result).has("VERSION_MATRIX_PACK_MISMATCH"));
		assert(codesFor(result).has("ADVERTISING_MANIFEST_HASH_MISMATCH"));
	});
});

test("file changes and digest tampering are detected", async (t) => {
	await t.test("modifying a theme file changes its hash and sourceDigest", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const headerPath = join(root, "src", "components", "navigation", "Header.astro");
		writeFileSync(headerPath, `${readFileSync(headerPath, "utf8")}\n<!-- ver006-change -->\n`, "utf8");
		const result = validateThemeRelease(root);
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("FILE_HASH_MISMATCH"));
		assert(codes.has("FILE_SIZE_MISMATCH"));
		assert(codes.has("SOURCE_DIGEST_MISMATCH"));
		const cli = runValidatorCli(root);
		assert.equal(cli.status, 1);
	});

	await t.test("adding a source file is detected", (subtest) => {
		const root = createThemeWorkspace(subtest);
		writeFileSync(
			join(root, "src", "components", "navigation", "Extra.astro"),
			"<div>new component</div>\n",
			"utf8",
		);
		const result = validateThemeRelease(root);
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("SOURCE_FILE_NOT_RECORDED"));
		assert(codes.has("SOURCE_DIGEST_MISMATCH"));
		assert(codes.has("DIGEST_FILE_COUNT_MISMATCH"));
	});

	await t.test("tampering sourceDigest is detected", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.sourceDigest = `sha256:${"0".repeat(64)}`;
		});
		assert.equal(result.valid, false);
		assert.deepEqual([...codesFor(result)], ["SOURCE_DIGEST_MISMATCH"]);
	});

	await t.test("tampering a recorded file hash is detected", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.files["src/layouts/Base.astro"].sha256 = `sha256:${"0".repeat(64)}`;
		});
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("FILE_HASH_MISMATCH"));
		assert(!codes.has("SOURCE_DIGEST_MISMATCH"));
	});

	await t.test("tampering digest policy or fileCount is detected", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.digestPolicy.fileCount += 1;
			record.digestPolicy.excludes = record.digestPolicy.excludes.filter(
				(entry) => !entry.includes("node_modules"),
			);
		});
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("DIGEST_FILE_COUNT_MISMATCH"));
		assert(codes.has("DIGEST_POLICY_MISMATCH"));
	});
});

test("excluded artifacts, logs, databases, secrets, API endpoints, and the record itself are not digested", (t) => {
	const root = createThemeWorkspace(t);
	const baseline = validateThemeRelease(root);
	assert.equal(baseline.valid, true);

	const excludedFiles = [
		["node_modules/probe/index.js", "module.exports = 1;\n"],
		[".astro/probe.txt", "cache\n"],
		["dist/probe.txt", "build output\n"],
		[".wrangler/probe.txt", "state\n"],
		[".cloudflare/probe.txt", "state\n"],
		["debug.log", "log line\n"],
		["src/components/debug.log", "log line\n"],
		[".env", "PROBE_SECRET=not-a-real-secret\n"],
		[".env.local", "PROBE_SECRET=not-a-real-secret\n"],
		[".dev.vars", "PROBE_SECRET=not-a-real-secret\n"],
		["src/theme/.env", "PROBE_SECRET=not-a-real-secret\n"],
		["src/theme/.env.local", "PROBE_SECRET=not-a-real-secret\n"],
		["src/theme/.dev.vars", "PROBE_SECRET=not-a-real-secret\n"],
		["data.db", "not a real database\n"],
		["src/theme/local.sqlite", "not a real database\n"],
		["src/theme/private.key", "not a real key\n"],
		["src/pages/api/inquiry.ts", "// host endpoint is outside theme digest\n"],
	];
	for (const [relativePath, content] of excludedFiles) {
		const target = join(root, ...relativePath.split("/"));
		mkdirSync(join(target, ".."), { recursive: true });
		writeFileSync(target, content, "utf8");
	}

	// Reformatting the release record itself must not alter the theme digest.
	const record = readRecord(root);
	writeFileSync(recordPathFor(root), `${JSON.stringify(record, null, 4)}\n`, "utf8");

	const result = validateThemeRelease(root);
	assert.equal(result.valid, true, JSON.stringify(result.errors, null, 2));
	assert.equal(result.sourceDigest, baseline.sourceDigest);
	assert.equal(result.fileCount, baseline.fileCount);
	assert.equal(result.files, undefined);
});

test("capability, combination, and upgrade/rollback metadata are validated", async (t) => {
	await t.test("removing or duplicating a required capability fails", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.capabilities = record.capabilities.filter(
				(capability) => capability.id !== "forms.inquiry",
			);
			record.capabilities.push(structuredClone(record.capabilities[0]));
		});
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("CAPABILITY_MISSING"));
		assert(codes.has("CAPABILITY_DUPLICATE"));
	});

	await t.test("capability entry missing from files fails", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.capabilities[0].entries.push("src/theme/missing-token-file.ts");
		});
		assert.equal(result.valid, false);
		assert(codesFor(result).has("CAPABILITY_ENTRY_MISSING"));
	});

	await t.test("combination mismatch and unsafe rollback claims fail", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const result = validateRecord(root, (record) => {
			record.combination.industryPack.manifestHash = `sha256:${"0".repeat(64)}`;
			record.upgradeRollback.jsonBackupIsRecoveryPoint = true;
			record.upgradeRollback.productionApproved = true;
			record.upgradeRollback.remoteOperationsExecuted = true;
		});
		const codes = codesFor(result);
		assert.equal(result.valid, false);
		assert(codes.has("COMBINATION_MISMATCH"));
		assert(codes.has("UPGRADE_ROLLBACK_MISMATCH"));
	});

	await t.test("received version output hash drift fails", (subtest) => {
		const root = createThemeWorkspace(subtest);
		const activePath = join(root, "src", "industry", "active.json");
		writeFileSync(activePath, `${readFileSync(activePath, "utf8")}\n`, "utf8");
		const result = validateThemeRelease(root);
		assert.equal(result.valid, false);
		assert(codesFor(result).has("HANDOFF_ARTIFACT_HASH_MISMATCH"));
	});
});

test("--update refreshes entries, hashes, and sourceDigest while preserving release gates", (t) => {
	const root = createThemeWorkspace(t);
	const before = parseCliResult(runValidatorCli(root));
	assert.equal(before.valid, true);

	const newFile = join(root, "src", "components", "navigation", "Extra.astro");
	const extraContent = "<nav>extra</nav>\n";
	writeFileSync(newFile, extraContent, "utf8");
	const stale = runValidatorCli(root);
	assert.equal(stale.status, 1);

	const updatedCli = runValidatorCli(root, ["--update", "--json"]);
	assert.equal(updatedCli.status, 0, `${updatedCli.stdout}\n${updatedCli.stderr}`);
	const updated = parseCliResult(updatedCli);
	assert.equal(updated.valid, true);
	assert.notEqual(updated.sourceDigest, before.sourceDigest);
	assert.equal(updated.sourceDigest, updated.computedSourceDigest);
	assert.equal(updated.qaAcceptance.status, "not-accepted");
	assert.equal(updated.status, "development");

	const record = readRecord(root);
	assert(record.entries.components.includes("src/components/navigation/Extra.astro"));
	assert.equal(
		record.files["src/components/navigation/Extra.astro"].bytes,
		Buffer.byteLength(extraContent, "utf8"),
	);
	assert.equal(record.digestPolicy.fileCount, Object.keys(record.files).length);

	const recheck = runValidatorCli(root);
	assert.equal(recheck.status, 0);
	assert.equal(parseCliResult(recheck).sourceDigest, updated.sourceDigest);
	assert(existsSync(newFile));
});
