import assert from "node:assert/strict";
import test from "node:test";
import { EXPECTED_MODULES, field, pack, readPackJson, readJsonFromProject } from "./helpers.mjs";

test("ten modules use DEMO formal keys, codes P01–P10 and required types/defaults", () => {
	assert.equal(pack.modules.length, 10);
	assert.equal(pack.modules.length, EXPECTED_MODULES.length);
	const moduleIds = pack.modules.map((item) => item.id);
	for (const expected of EXPECTED_MODULES) {
		const manifest = pack.modules.find((item) => item.id === expected.id);
		assert.ok(manifest, `module ${expected.id} missing from Manifest`);
		assert.equal(manifest.code, expected.code);
		assert.equal(manifest.type, expected.type);
		assert.equal(manifest.defaultEnabled, expected.type === "core");
		// Default enablement is core only (P01/P02/P03/P04/P06/P10 = 6 core modules).
		assert.equal(pack.modules.filter((item) => item.defaultEnabled).length, 6);
		assert.equal(pack.modules.filter((item) => item.defaultEnabled).every((item) => item.type === "core"), true);

		const detail = readPackJson(`modules/${expected.id}.json`);
		assert.equal(detail.code, expected.code);
		assert.equal(detail.id, expected.id);
		assert.equal(detail.type, expected.type);
		assert.equal(detail.defaultEnabled, expected.type === "core");
		assert.equal(detail.offBehavior, "hide-entry-preserve-data");
		assert.deepEqual(detail.defaultState, {
			supported: true,
			enabled: expected.type === "core",
			capabilityVerified: false,
			publicClaimAllowed: false,
		});
		assert.equal(detail.enablementPolicy.capabilityVerification, expected.type === "core" ? "before-public-claim" : "before-enable");
		assert.equal(typeof detail.boundary, "string");
		assert.ok(detail.boundary.length > 10);
		// Dependencies reference formal ids only and required collections exist in the fragment.
		for (const dependency of detail.dependencies) {
			assert.ok(moduleIds.includes(dependency), `${expected.id} has unknown dependency ${dependency}`);
		}
		for (const item of detail.requiredCollections) {
			assert.ok(pack.contentTypes.some((ct) => ct.id === item), `${expected.id} references unknown collection ${item}`);
		}
		for (const center of detail.contentCenters) {
			assert.ok(pack.contentCenters.some((c) => c.id === center), `${expected.id} references unknown content center ${center}`);
			assert.notEqual(center, "projects");
		}
	}
	assert.deepEqual(moduleIds, EXPECTED_MODULES.map((item) => item.id));
});

test("module dependencies stay within formal IDs, follow P01–P10 order and are acyclic", () => {
	const byId = new Map(pack.modules.map((item) => [item.id, item]));
	const codeOrder = new Map(EXPECTED_MODULES.map((item, index) => [item.id, index]));
	for (const mod of pack.modules) {
		const detail = readPackJson(mod.file);
		for (const dependency of detail.dependencies) {
			assert.ok(byId.has(dependency));
			assert.ok(codeOrder.get(dependency) < codeOrder.get(mod.id), `${mod.id} depends on later module ${dependency}`);
		}
	}
	assert.deepEqual(readPackJson("modules/letters.json").dependencies, ["storefront"]);
	assert.deepEqual(readPackJson("modules/lightbox.json").dependencies, ["storefront"]);
	assert.deepEqual(readPackJson("modules/display.json").dependencies, ["lightbox"]);
	assert.deepEqual(readPackJson("modules/metal.json").dependencies, ["storefront"]);
	assert.deepEqual(readPackJson("modules/site-pack.json").dependencies, ["printing"]);
	assert.deepEqual(readPackJson("modules/storefront.json").dependencies, []);
});

test("legacy spec keys are migration aliases only, never formal module IDs", () => {
	const aliases = readPackJson("migrations/module-key-aliases.json").aliases;
	assert.deepEqual(aliases, {
		"outdoor-facility": "facility",
		"metal-facade": "metal",
		"digital-display": "display",
	});
	const legacyKeys = Object.keys(aliases);
	const formalIds = pack.modules.map((item) => item.id);
	for (const legacy of legacyKeys) {
		assert.equal(formalIds.includes(legacy), false, `${legacy} must not be a formal module ID`);
		assert.equal(pack.modules.some((item) => item.code === legacy), false);
		assert.ok(formalIds.includes(aliases[legacy]));
	}

	// Formal ID surfaces must not use legacy keys as machine ids. Only the declared migration
	// alias section (moduleKeyAliases / migrations) and the alias map file may mention them.
	const formalOnly = { ...pack };
	delete formalOnly.moduleKeyAliases;
	delete formalOnly.migrations;
	for (const key of ["contentTypes", "taxonomies", "attributes", "modules", "dictionaries", "templates", "governance"]) {
		delete formalOnly[key];
	}
	const formalText = JSON.stringify(formalOnly).toLowerCase();
	assert.equal(formalText.includes("outdoor-facility"), false);
	assert.equal(formalText.includes("metal-facade"), false);
	assert.equal(formalText.includes("digital-display"), false);

	for (const legacy of legacyKeys) {
		assert.equal(JSON.stringify(readPackJson("mappings/routes.json")).includes(legacy), false);
		assert.equal(JSON.stringify(readPackJson("mappings/components.json")).includes(legacy), false);
		for (const center of pack.contentCenters) {
			assert.equal(JSON.stringify(readPackJson(center.file)).includes(legacy), false);
		}
		for (const mod of pack.modules) {
			assert.notEqual(mod.id, legacy);
			assert.equal(readPackJson(mod.file).dependencies.includes(legacy), false);
		}
	}
	const aliasFile = readPackJson("migrations/module-key-aliases.json");
	assert.equal(aliasFile.direction, "legacy-to-formal");
	assert.equal(aliasFile.executedByBE01, false);
});

test("P01 display aliases exist only as display names, not machine keys; enum dictionary uses formal IDs", () => {
	const aliases = readPackJson("dictionaries/display-aliases.json");
	assert.deepEqual(Object.keys(aliases.moduleDisplayAliases), ["storefront"]);
	assert.ok(aliases.moduleDisplayAliases.storefront.includes("门头店招与商业门面"));
	assert.equal(aliases.canonicalDisplayNames.storefront, "门头招牌与商业门面");
	const enums = readPackJson("dictionaries/enums.json").enums;
	const moduleEnum = enums.find((item) => item.id === "primary_module");
	assert.deepEqual(
		moduleEnum.options.map((option) => option.code),
		["general", ...EXPECTED_MODULES.map((item) => item.id)],
	);
	for (const option of moduleEnum.options) {
		assert.equal(option.label.toLowerCase().includes("店招与商业门面"), false);
	}
});

test("module states are separate dimensions; package never asserts enterprise capability", () => {
	for (const mod of pack.modules) {
		const detail = readPackJson(mod.file);
		assert.deepEqual(Object.keys(detail.defaultState).sort(), [
			"capabilityVerified",
			"enabled",
			"publicClaimAllowed",
			"supported",
		]);
		assert.equal(detail.defaultState.capabilityVerified, false, `${mod.id} must not claim capability verified by default`);
		assert.equal(detail.defaultState.publicClaimAllowed, false, `${mod.id} must not allow public claim by default`);
		assert.equal(detail.publicRules.publicClaimRequiresVerifiedCapability, true);
		assert.equal(detail.publicRules.hideEntryWhenDisabled, true);
		assert.equal(detail.publicRules.preserveAdminDataWhenDisabled, true);
		for (const required of mod.requiredCollections) {
			const exists = pack.contentTypes.some((ct) => ct.id === required);
			assert.equal(exists, true);
		}
	}
	// Primary module select includes general + all 10 formal IDs.
	const options = field("products", "primary_module").validation.options;
	assert.deepEqual(options, ["general", ...EXPECTED_MODULES.map((item) => item.id)]);
});

test("conditional/optional module boundaries retain facility, metal and display restrictions", () => {
	const facility = readPackJson("modules/facility.json");
	const metal = readPackJson("modules/metal.json");
	const display = readPackJson("modules/display.json");
	const printing = readPackJson("modules/printing.json");
	const sitePack = readPackJson("modules/site-pack.json");

	assert.ok(facility.boundary.includes("不包含媒体广告位库存"));
	assert.ok(metal.boundary.includes("装饰配套构件"));
	assert.ok(metal.boundary.includes("专业幕墙"));
	assert.ok(metal.boundary.includes("不得宣称专业幕墙设计、施工或总承包能力"));
	assert.ok(metal.boundary.includes("没有证据和资质审核时"));
	assert.equal(metal.publicRules.prohibitedUnverifiedClaims.length >= 2, true);
	assert.ok(display.boundary.includes("可选业务"));
	assert.ok(printing.boundary.includes("不扩展为媒体广告投放"));
	assert.ok(sitePack.boundary.includes("公开案例遵守 case-source-policy"));

	const publishPolicy = readPackJson("governance/publish-policy.json");
	assert.ok(publishPolicy.moduleBoundaries.metal.includes("专业幕墙"));
	assert.ok(publishPolicy.moduleBoundaries.facility.includes("不含媒体广告位库存"));
});

test("content centers never expose projects and use explicit routes and scalar filters", () => {
	const routes = readPackJson("mappings/routes.json");
	assert.equal(routes.contentCenterRoutes.length, 5);
	for (const route of routes.contentCenterRoutes) {
		assert.notEqual(route.collection, "projects");
		assert.ok(route.list.startsWith("/"));
		assert.ok(route.detail.includes("[slug]"));
		assert.ok(route.taxonomyRoutes.some((item) => item.taxonomy === "tag" && item.indexable === false));
	}
	const forbidden = routes.forbiddenRoutePatterns.map((item) => item.pattern);
	assert.ok(forbidden.includes("/projects"));
	assert.ok(forbidden.includes("/projects/[slug]"));
	assert.ok(forbidden.includes("/[slug]"));

	for (const center of pack.contentCenters) {
		const detail = readPackJson(center.file);
		assert.equal(detail.publicOnly, true);
		assert.equal(detail.publishedOnly, true);
		assert.equal(detail.collection, center.collection);
		assert.equal(detail.route, center.route);
		assert.ok(detail.detailRoute.includes("[slug]"));
		assert.deepEqual(detail.locales, pack.locales);
		assert.equal(JSON.stringify(detail).includes("/projects"), false);

		const centerCollection = pack.contentTypes.find((ct) => ct.id === detail.collection);
		assert.ok(centerCollection);
		const fieldsBySlug = new Map(
			readPackJson(`content-types/${detail.collection}.json`).collection.fields.map((item) => [item.slug, item]),
		);
		for (const filterField of detail.filterFields) {
			const schemaField = fieldsBySlug.get(filterField);
			assert.ok(schemaField, `${detail.id} filter ${filterField} must exist`);
			assert.equal(schemaField.indexed, true, `${detail.id} filter ${filterField} must be an indexed scalar field`);
			assert.equal(["multiSelect", "text", "portableText", "json", "repeater", "blocks", "reference"].includes(schemaField.type), false);
		}
	}
	// Shared tag never exposes root-level /tag.
	const productsCenter = readPackJson("content-centers/products.json");
	assert.equal(productsCenter.taxonomies.includes("tag"), true);
	const tagRoute = productsCenter.taxonomyRoutes.find((item) => item.taxonomy === "tag");
	assert.equal(tagRoute.listRoute, "/products/tag/[slug]");
	assert.equal(tagRoute.indexable, false);
});

test("pack.json assets/mappings/templates/governance sections reference existing files", () => {
	assert.deepEqual(pack.governance.publishHooks, [
		"content:beforePublish",
		"content:beforeSchedule",
		"content:beforeUnpublish",
	]);
	for (const path of Object.values(pack.governance).filter((value) => typeof value === "string")) {
		assert.ok(readPackJson(path));
	}
	const manifestFile = readJsonFromProject("industry-packs/advertising/pack.json");
	assert.equal(manifestFile.id, "advertising");
});
