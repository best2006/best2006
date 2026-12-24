import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import {
	evaluateDeploymentFacts,
	readDeploymentFacts,
	satisfiesRange,
} from "../../scripts/lib/deployment.mjs";
import { PROJECT_ROOT, readJson } from "./helpers.mjs";

function realFacts() {
	return structuredClone(
		readDeploymentFacts(PROJECT_ROOT, { npmVersion: "11.21.3" }),
	);
}

function codes(result) {
	return new Set(result.errors.map((entry) => entry.code));
}

test("semver helper honors caret, comparator, and OR ranges used by the matrix", () => {
	assert.equal(satisfiesRange("1.8.0", "^1.8.0"), true);
	assert.equal(satisfiesRange("1.9.0", "^1.8.0"), true);
	assert.equal(satisfiesRange("2.0.0", "^1.8.0"), false);
	assert.equal(satisfiesRange("7.5.2", "^7.5.0"), true);
	assert.equal(satisfiesRange("7.5.2", ">=6.0.0-beta.0"), true);
	assert.equal(satisfiesRange("22.23.4", "^22.23.0"), true);
	assert.equal(satisfiesRange("24.22.0", "^22.23.0 || ^24.22.0 || ^26.12.0"), true);
	assert.equal(satisfiesRange("20.19.0", "^22.23.0 || ^24.22.0 || ^26.12.0"), false);
});

test("real local deployment preflight validates versions, official bindings, secrets, region, backup, and rollback", () => {
	const facts = realFacts();
	const result = evaluateDeploymentFacts(facts);
	assert.equal(result.valid, true, result.conflicts.join("\n"));
	assert.deepEqual(result.errors, []);
	assert.equal(result.runtime.nodeSupported, true);
	assert.equal(result.runtime.nodeMinimum, true);
	assert.equal(result.runtime.npmSupported, true);
	assert.match(result.lockfileHash, /^sha256:[0-9a-f]{64}$/);
	assert.equal(result.versions.lockedPackages.emdash, "1.8.0");
	assert.equal(result.versions.lockedPackages["@emdash-cms/cloudflare"], "1.8.0");
	assert.equal(result.versions.lockedPackages.astro, "7.5.2");
	assert.equal(result.versions.lockedPackages["@astrojs/cloudflare"], "15.0.0");
	assert.equal(result.versions.lockedPackages.cf, "1.1.0");
	assert.equal(result.versions.lockedPackages.wrangler, "4.175.0");
	assert.equal(
		result.industryPack.manifestHash,
		result.industryPack.activeManifestHash,
	);

	assert.equal(result.cloudflare.workerName, "my-emdash-site");
	assert.equal(result.cloudflare.d1Binding, "DB");
	assert.equal(result.cloudflare.d1ResourceName, "my-emdash-site");
	assert.equal(result.cloudflare.r2Binding, "MEDIA");
	assert.equal(result.cloudflare.r2ResourceName, "my-emdash-media");
	assert.equal(result.cloudflare.durableObjectBinding, "EMDASH_ROOMS");
	assert.equal(result.cloudflare.durableObjectExportName, "EmDashRoom");
	assert.equal(result.cloudflare.durableObjectExportStorage, "sqlite");
	assert.deepEqual(result.cloudflare.cronSchedules, ["* * * * *"]);
	assert.equal(
		Object.values(result.cloudflare.officialHelpers).every(Boolean),
		true,
	);
	assert.equal(result.astro.outputServer, true);
	assert.equal(result.astro.cloudflareAdapter, true);
	assert.deepEqual(result.astro.d1, {
		binding: "DB",
		session: "disabled",
		coalesce: false,
	});
	assert.deepEqual(result.astro.r2, { binding: "MEDIA", hasPublicUrl: false });

	assert.equal(result.region.performanceHint, "APAC");
	assert.equal(result.region.isChineseMainland, false);
	assert.equal(result.region.mainlandDataResidenceGuaranteed, false);
	assert.equal(result.region.chinaNetworkAvailabilityClaimed, false);
	assert.match(result.region.statement, /not Chinese mainland/i);
	assert.equal(result.backupRollback.backupRequired, true);
	assert.equal(result.backupRollback.jsonBackupIsRecoveryPoint, false);
	assert.equal(result.backupRollback.pairedRestoreRequired, true);
	assert.equal(result.backupRollback.rollbackDrillExecuted, false);
	assert.deepEqual(result.secrets.templateNames, [
		"EMDASH_ENCRYPTION_KEY",
		"CLOUDFLARE_API_TOKEN",
		"CLOUDFLARE_ACCOUNT_ID",
	]);
	const warningCodes = result.warnings.map((entry) => entry.code);
	assert(warningCodes.includes("THEME_RELEASE_UNASSIGNED"));
	assert(warningCodes.includes("ENVIRONMENT_SPLIT_NOT_CONFIGURED"));
	assert(warningCodes.includes("REMOTE_BACKUP_NOT_EXECUTED"));
	assert(warningCodes.includes("ROLLBACK_DRILL_NOT_EXECUTED"));
});

test("EmDash and Cloudflare adapter must remain exactly paired", () => {
	const facts = realFacts();
	facts.lockfile.packages["node_modules/@emdash-cms/cloudflare"].version = "1.7.9";
	const result = evaluateDeploymentFacts(facts);
	assert.equal(result.valid, false);
	const found = codes(result);
	assert(found.has("EMDASH_ADAPTER_VERSION_MISMATCH"));
	assert(found.has("PACKAGE_PAIR_VERSION_MISMATCH"));
});

test("unsupported Node/npm versions fail the runtime gate", () => {
	const facts = realFacts();
	facts.runtime.nodeVersion = "v20.19.0";
	facts.runtime.npmVersion = "8.19.0";
	const result = evaluateDeploymentFacts(facts);
	assert.equal(result.valid, false);
	const found = codes(result);
	assert(found.has("NODE_VERSION_UNSUPPORTED"));
	assert(found.has("NODE_VERSION_BELOW_MINIMUM"));
	assert(found.has("NPM_VERSION_UNSUPPORTED"));
});

test("official Worker/D1/R2/DO/Cron helpers are mandatory", async (t) => {
	const replacements = [
		[
			"D1",
			"DB: bindings.d1(",
			"DB: rawD1(",
			"OFFICIAL_D1_BINDING_MISSING",
		],
		[
			"R2",
			"MEDIA: bindings.r2(",
			"MEDIA: rawR2(",
			"OFFICIAL_R2_BINDING_MISSING",
		],
		[
			"DO binding",
			"EMDASH_ROOMS: bindings.durableObject(",
			"EMDASH_ROOMS: rawDurable(",
			"OFFICIAL_DURABLE_OBJECT_BINDING_MISSING",
		],
		[
			"DO export",
			"EmDashRoom: exports.durableObject(",
			"EmDashRoom: rawExport(",
			"OFFICIAL_DURABLE_OBJECT_EXPORT_MISSING",
		],
		[
			"Cron",
			"triggers.scheduled(",
			"triggers.custom(",
			"OFFICIAL_CRON_TRIGGER_MISSING",
		],
	];
	for (const [name, search, replacement, expectedCode] of replacements) {
		await t.test(name, () => {
			const facts = realFacts();
			assert(facts.files.cloudflareConfig.includes(search), `fixture lacks ${search}`);
			facts.files.cloudflareConfig = facts.files.cloudflareConfig.replace(
				search,
				replacement,
			);
			const result = evaluateDeploymentFacts(facts);
			assert.equal(result.valid, false);
			assert(codes(result).has(expectedCode), `missing ${expectedCode}`);
		});
	}
});

test("APAC cannot be mislabeled as Chinese mainland or China Network", () => {
	const facts = realFacts();
	facts.deploymentProfile.region.isChineseMainland = true;
	facts.deploymentProfile.region.statement = "APAC is Chinese mainland.";
	const result = evaluateDeploymentFacts(facts);
	assert.equal(result.valid, false);
	const found = codes(result);
	assert(found.has("APAC_MAINLAND_MISREPRESENTATION"));
	assert(found.has("REGION_STATEMENT_INVALID"));
});

test("secret template values and missing ignore rules fail safely without reading .env", () => {
	const facts = realFacts();
	facts.files.envExample += "\nCLOUDFLARE_API_TOKEN=placeholder-not-real\n";
	facts.files.gitignore = facts.files.gitignore.replace(".dev.vars", "# .dev.vars");
	facts.files.cloudflareConfig += '\nconst apiKey = "placeholder-not-a-secret";\n';
	const result = evaluateDeploymentFacts(facts);
	assert.equal(result.valid, false);
	const found = codes(result);
	assert(found.has("SECRET_TEMPLATE_VALUE_FORBIDDEN"));
	assert(found.has("SECRET_GITIGNORE_RULE_MISSING"));
	assert(found.has("HARDCODED_SECRET_DETECTED"));
});

test("backup and rollback policies reject unsafe shortcuts", () => {
	const facts = realFacts();
	facts.deploymentProfile.backup.jsonBackupIsRecoveryPoint = true;
	facts.deploymentProfile.backup.pairedArtifacts = ["Worker artifact"];
	facts.deploymentProfile.rollback.stopWritesFirst = false;
	facts.deploymentProfile.rollback.workerRollbackIsNotDatabaseRollback = false;
	facts.deploymentProfile.rollback.restoreSteps = ["only one step"];
	const result = evaluateDeploymentFacts(facts);
	assert.equal(result.valid, false);
	const found = codes(result);
	assert(found.has("JSON_BACKUP_MISREPRESENTED"));
	assert(found.has("BACKUP_PAIRED_ARTIFACT_MISSING"));
	assert(found.has("ROLLBACK_SAFETY_FLAG_MISSING"));
	assert(found.has("ROLLBACK_STEPS_INCOMPLETE"));
});

test("stale active registry and version matrix drift are release blockers", () => {
	const facts = realFacts();
	facts.activeRegistry.manifestHash = "sha256:" + "0".repeat(64);
	facts.versionMatrix.packages.emdash.lockedVersion = "1.7.0";
	facts.lockfileHash = "sha256:" + "1".repeat(64);
	const result = evaluateDeploymentFacts(facts);
	assert.equal(result.valid, false);
	const found = codes(result);
	assert(found.has("ACTIVE_MANIFEST_HASH_MISMATCH"));
	assert(found.has("MATRIX_LOCKED_VERSION_MISMATCH"));
	assert(found.has("LOCKFILE_HASH_MISMATCH"));
});

test("version matrix manifestHash matches the generated registry artifact", () => {
	const matrix = readJson(join(PROJECT_ROOT, "infra", "version-matrix.json"));
	const active = readJson(join(PROJECT_ROOT, "src", "industry", "active.json"));
	assert.equal(active.manifestHash, matrix.industryPack.manifestHash);
});
