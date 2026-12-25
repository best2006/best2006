import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
	PUBLIC_COLLECTION_IDS,
	REQUIRED_COLLECTION_IDS,
	computeManifestHash,
	validatePackDirectory,
} from "../../scripts/lib/pack-validator.mjs";
import {
	PROJECT_ROOT,
	createWorkspace,
	mutateJson,
	packDirFor,
	readJson,
	writeJson,
} from "./helpers.mjs";

function errorCodes(result) {
	return new Set(result.errors.map((entry) => entry.code));
}

test("real Advertising V1.0 pack passes manifest, reference, relation, and public-scope validation", () => {
	const result = validatePackDirectory(join(PROJECT_ROOT, "industry-packs", "advertising"));
	assert.equal(result.valid, true, result.conflicts.join("\n"));
	assert.deepEqual(result.errors, []);
	assert.match(result.manifestHash, /^sha256:[0-9a-f]{64}$/);
	assert.deepEqual(result.counts, {
		contentTypes: 6,
		taxonomies: 6,
		attributes: 17,
		modules: 10,
		contentCenters: 5,
		relations: 8,
		jsonFiles: 47,
	});
	const matrix = readJson(join(PROJECT_ROOT, "infra", "version-matrix.json"));
	assert.equal(result.manifestHash, matrix.industryPack.manifestHash);
});

test("manifestHash is whitespace-insensitive and changes when machine input changes", (t) => {
	const root = createWorkspace(t);
	const packDir = packDirFor(root);
	const baseline = computeManifestHash(packDir);
	const packPath = join(packDir, "pack.json");
	const pack = readJson(packPath);

	writeJson(packPath, pack, 4);
	assert.equal(computeManifestHash(packDir), baseline);

	pack.description = `${pack.description} hash-probe`;
	writeJson(packPath, pack, 2);
	const changed = computeManifestHash(packDir);
	assert.notEqual(changed, baseline);
	assert.match(changed, /^sha256:[0-9a-f]{64}$/);
});

test("DEMO module keys reject legacy aliases in module ids and primary_module options", async (t) => {
	await t.test("legacy key cannot replace a formal module id", (subtest) => {
		const root = createWorkspace(subtest);
		const packDir = packDirFor(root);
		mutateJson(join(packDir, "pack.json"), (pack) => {
			pack.modules[4].id = "outdoor-facility";
		});
		const result = validatePackDirectory(packDir);
		assert.equal(result.valid, false);
		const codes = errorCodes(result);
		assert(codes.has("LEGACY_MODULE_KEY_AS_ID"));
		assert(codes.has("MODULE_DEMO_ID_DRIFT"));
	});

	await t.test("legacy key cannot enter the primary_module enum", (subtest) => {
		const root = createWorkspace(subtest);
		const packDir = packDirFor(root);
		mutateJson(join(packDir, "dictionaries", "enums.json"), (enums) => {
			const primary = enums.enums.find((entry) => entry.id === "primary_module");
			primary.options.find((option) => option.code === "facility").code =
				"outdoor-facility";
		});
		const result = validatePackDirectory(packDir);
		assert.equal(result.valid, false);
		assert(errorCodes(result).has("DEMO_MODULE_ENUM_MISMATCH"));
	});
});

test("projects remain non-public, non-routable, and free of public centers or components", async (t) => {
	const baseline = validatePackDirectory(
		join(PROJECT_ROOT, "industry-packs", "advertising"),
	);
	assert.equal(baseline.valid, true);
	assert.deepEqual(
		baseline.counts.contentTypes - baseline.counts.contentCenters,
		1,
		"exactly one collection (projects) is internal",
	);
	assert.deepEqual(PUBLIC_COLLECTION_IDS, [
		"products",
		"cases",
		"solutions",
		"services",
		"knowledge",
	]);
	assert.deepEqual([...REQUIRED_COLLECTION_IDS].sort(), [
		"cases",
		"knowledge",
		"products",
		"projects",
		"services",
		"solutions",
	]);

	await t.test("mutating Project public flags is rejected", (subtest) => {
		const root = createWorkspace(subtest);
		const packDir = packDirFor(root);
		mutateJson(join(packDir, "content-types", "projects.json"), (doc) => {
			doc.public = true;
			doc.collection.routable = true;
			doc.collection.urlPattern = "/projects/{slug}";
			doc.governance.publicRoute = true;
			doc.governance.publicSearch = true;
		});
		const result = validatePackDirectory(packDir);
		assert.equal(result.valid, false);
		const codes = errorCodes(result);
		assert(codes.has("PROJECT_PUBLIC_FORBIDDEN"));
		assert(codes.has("PROJECT_ROUTABLE_FORBIDDEN"));
		assert(codes.has("PROJECT_URL_FORBIDDEN"));
		assert(codes.has("PROJECT_PUBLIC_SURFACE_FORBIDDEN"));
	});
});

test("public query scope rejects private, unindexed, and non-scalar filter fields", (t) => {
	const root = createWorkspace(t);
	const packDir = packDirFor(root);
	mutateJson(join(packDir, "content-centers", "cases.json"), (center) => {
		center.filterFields.push("evidence_refs");
	});
	mutateJson(join(packDir, "pack.json"), (pack) => {
		pack.contentCenters.find((center) => center.id === "cases").filterFields.push(
			"evidence_refs",
		);
	});
	const result = validatePackDirectory(packDir);
	assert.equal(result.valid, false);
	const codes = errorCodes(result);
	assert(codes.has("PRIVATE_FILTER_FIELD_FORBIDDEN"));
	assert(codes.has("FILTER_FIELD_NOT_INDEXED"));
	assert(codes.has("NON_SCALAR_FILTER_FIELD"));
	assert(codes.has("PUBLIC_FILTER_SCOPE_DRIFT"));
});

test("missing references and duplicate stable IDs fail validation", (t) => {
	const root = createWorkspace(t);
	const packDir = packDirFor(root);
	unlinkSync(join(packDir, "modules", "storefront.json"));
	mutateJson(join(packDir, "pack.json"), (pack) => {
		pack.taxonomies[1].id = "product_category";
		pack.taxonomies[1].name = "product_category";
	});
	const result = validatePackDirectory(packDir);
	assert.equal(result.valid, false);
	const codes = errorCodes(result);
	assert(codes.has("FILE_REFERENCE_MISSING"));
	assert(codes.has("DUPLICATE_TAXONOMY_ID"));
});
