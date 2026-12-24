import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
	EXPECTED_MODULES,
	PACK_DIR,
	PROJECT_ROOT,
	pack,
	packFileExists,
	readJsonFromProject,
	readPackJson,
} from "./helpers.mjs";

test("all industry-pack JSON files parse", () => {
	const files = [
		"pack.json",
		"seed.fragment.json",
		"content-types/products.json",
		"content-types/projects.json",
		"content-types/cases.json",
		"content-types/solutions.json",
		"content-types/services.json",
		"content-types/knowledge.json",
		"taxonomies/product_category.json",
		"taxonomies/case_category.json",
		"taxonomies/solution_category.json",
		"taxonomies/knowledge_category.json",
		"taxonomies/service_category.json",
		"taxonomies/tag.json",
		"attributes/attributes.json",
		"mappings/routes.json",
		"mappings/components.json",
		"dictionaries/enums.json",
		"dictionaries/units.json",
		"dictionaries/locales.json",
		"dictionaries/display-aliases.json",
		"dictionaries/tag-synonyms.json",
		"templates/enterprise-drafts.json",
		"governance/projects-access.json",
		"governance/case-source-policy.json",
		"governance/publish-policy.json",
		"governance/ai-demo-policy.json",
		"governance/unique-constraints.json",
		"governance/taxonomy-governance.json",
		"migrations/module-key-aliases.json",
		"migrations/plan.json",
	];
	for (const file of files) {
		assert.doesNotThrow(() => readPackJson(file), `${file} must be valid JSON`);
	}
	for (const module of EXPECTED_MODULES) {
		assert.doesNotThrow(() => readPackJson(`modules/${module.id}.json`), `modules/${module.id}.json must exist and parse`);
	}
	// Base seed and template pack also parse.
	assert.doesNotThrow(() => readJsonFromProject("seed/base.seed.json"));
	assert.doesNotThrow(() => readJsonFromProject("industry-packs/_template/pack.json"));
});

test("pack.json declares identity, version and compatibility", () => {
	assert.equal(pack.id, "advertising");
	assert.equal(typeof pack.name, "string");
	assert.ok(pack.name.length > 0);
	assert.match(pack.version, /^\d+\.\d+\.\d+$/);
	assert.equal(pack.schemaVersion, 1);
	assert.equal(pack.status, "active");
	assert.equal(typeof pack.description, "string");
	assert.ok(pack.description.length > 0);
});

test("Manifest exposes all required collection arrays as non-empty real entries", () => {
	const requiredArrays = [
		"contentTypes",
		"taxonomies",
		"attributes",
		"modules",
		"contentCenters",
		"mappings",
		"assets",
		"migrations",
		"locales",
	];
	for (const key of requiredArrays) {
		assert.ok(Array.isArray(pack[key]), `${key} must be an array`);
		assert.ok(pack[key].length > 0, `${key} must not be empty`);
	}

	for (const ct of pack.contentTypes) {
		assert.ok(ct.id && ct.slug && ct.label, "contentType id/slug/label required");
		assert.ok(packFileExists(ct.file), `contentTypes file missing: ${ct.file}`);
		const detail = readPackJson(ct.file);
		assert.equal(detail.id, ct.id);
		assert.equal(detail.collection.slug, ct.slug);
	}
	for (const tax of pack.taxonomies) {
		assert.ok(tax.id && tax.name && tax.label, "taxonomy id/name/label required");
		assert.ok(packFileExists(tax.file), `taxonomy file missing: ${tax.file}`);
		const detail = readPackJson(tax.file);
		assert.equal(detail.id, tax.id);
		assert.equal(detail.seed.name, tax.name);
	}
	for (const attr of pack.attributes) {
		assert.ok(attr.id && attr.label && attr.dataType, "attribute id/label/dataType required");
		assert.ok(packFileExists(attr.file), `attribute file missing: ${attr.file}`);
	}
	for (const mod of pack.modules) {
		assert.ok(mod.code && mod.id && mod.name && mod.type, "module identity required");
		assert.ok(packFileExists(mod.file), `module file missing: ${mod.file}`);
		const detail = readPackJson(mod.file);
		assert.equal(detail.code, mod.code);
		assert.equal(detail.id, mod.id);
	}
	for (const center of pack.contentCenters) {
		assert.ok(center.id && center.collection && center.route, "content center identity required");
		assert.ok(packFileExists(center.file), `content center file missing: ${center.file}`);
	}
	for (const mapping of pack.mappings) {
		assert.ok(mapping.id && mapping.file, "mapping id/file required");
		assert.ok(packFileExists(mapping.file), `mapping file missing: ${mapping.file}`);
		const detail = readPackJson(mapping.file);
		assert.ok(Array.isArray(detail.entityMappings) || Array.isArray(detail.contentCenterRoutes));
	}
	for (const asset of pack.assets) {
		assert.ok(asset.id && asset.domain && asset.source, "asset id/domain/source required");
		assert.ok(Array.isArray(asset.files) && asset.files.length > 0);
		for (const file of asset.files) assert.ok(packFileExists(file), `asset file missing: ${file}`);
	}
	for (const migration of pack.migrations) {
		assert.ok(migration.id && migration.file, "migration id/file required");
		assert.ok(packFileExists(migration.file), `migration file missing: ${migration.file}`);
	}
});

test("compatibility.emdash is pinned to verified 1.8.0", () => {
	assert.deepEqual(pack.compatibility, {
		theme: ">=1.0.0 <2.0.0",
		emdash: "1.8.0",
	});
});

test("Manifest lists six content types, five content centers and eight relations", () => {
	assert.deepEqual(
		pack.contentTypes.map((item) => item.id),
		["products", "projects", "cases", "solutions", "services", "knowledge"],
	);
	assert.deepEqual(
		pack.contentCenters.map((item) => item.id),
		["products", "cases", "solutions", "services", "knowledge"],
	);
	assert.equal(pack.relations.length, 8);
	assert.equal(pack.contentCenters.some((center) => center.collection === "projects"), false);
});

test("_template/pack.json is the generic copy starting point", () => {
	const template = readJsonFromProject("industry-packs/_template/pack.json");
	const requiredKeys = [
		"id",
		"name",
		"version",
		"schemaVersion",
		"status",
		"compatibility",
		"contentTypes",
		"taxonomies",
		"attributes",
		"modules",
		"contentCenters",
		"mappings",
		"assets",
		"migrations",
		"locales",
	];
	for (const key of requiredKeys) {
		assert.ok(Object.hasOwn(template, key), `template pack missing ${key}`);
	}
	assert.deepEqual(template.compatibility.emdash, "1.8.0");
	assert.equal(template.template.isTemplate, true);
	const raw = readFileSync(resolve(PACK_DIR, "..", "_template", "pack.json"), "utf8").toLowerCase();
	for (const forbidden of ["advertising", "p01", "storefront", "outdoor-facility", "metal-facade", "digital-display"]) {
		assert.equal(raw.includes(forbidden), false, `template pack must not contain "${forbidden}"`);
	}
	assert.ok(raw.includes("复制本文件") || raw.includes("copy"), "template must instruct copying itself as starting point");
});

test("astro.config.mjs uses D1 session disabled and coalesce false (only intended config change)", () => {
	const config = readFileSync(resolve(PROJECT_ROOT, "astro.config.mjs"), "utf8");
	assert.ok(config.includes('d1({ binding: "DB", session: "disabled", coalesce: false })'));
	assert.equal(config.includes('session: "auto"'), false);
	assert.ok(config.includes('output: "server"'));
	assert.ok(config.includes('r2({ binding: "MEDIA" })'));
});
