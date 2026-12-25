import assert from "node:assert/strict";
import test from "node:test";
import { validateSeed } from "emdash";
import {
	EXPECTED_COLLECTIONS,
	collection,
	field,
	fragment,
	pack,
	readJsonFromProject,
	readPackJson,
} from "./helpers.mjs";

test("seed.fragment.json validates against EmDash 1.8.0 validateSeed", () => {
	const result = validateSeed(fragment);
	assert.equal(result.valid, true, JSON.stringify(result.errors));
	assert.deepEqual(result.errors, []);
	assert.deepEqual(result.warnings, []);
	assert.equal(fragment.version, "1");
	assert.equal(fragment.defaultLocale, "zh-cn");
	// Schema-only fragment must not overwrite existing site content/settings.
	assert.equal(Object.hasOwn(fragment, "content"), false);
	assert.equal(Object.hasOwn(fragment, "settings"), false);
	assert.equal(Object.hasOwn(fragment, "menus"), false);
});

test("seed/base.seed.json validates and is non-destructive", () => {
	const base = readJsonFromProject("seed/base.seed.json");
	const result = validateSeed(base);
	assert.equal(result.valid, true, JSON.stringify(result.errors));
	assert.equal(base.version, "1");
	assert.deepEqual(base.collections, []);
	assert.deepEqual(base.taxonomies, []);
	assert.deepEqual(base.relations, []);
	assert.deepEqual(base.menus, []);
	assert.deepEqual(base.content, {});
	assert.equal(Object.hasOwn(base, "settings"), false);
	const raw = JSON.stringify(base).toLowerCase();
	assert.equal(raw.includes("advertising"), false);
	assert.equal(raw.includes("products"), false);
	assert.equal(raw.includes('"posts"'), false);
	assert.equal(raw.includes('"pages"'), false);
});

test("existing starter seed/seed.json remains valid", () => {
	const starter = readJsonFromProject("seed/seed.json");
	const result = validateSeed(starter);
	assert.equal(result.valid, true, JSON.stringify(result.errors));
});

test("seed.fragment.json defines exactly six collections", () => {
	assert.deepEqual(fragment.collections.map((item) => item.slug), EXPECTED_COLLECTIONS);
	for (const slug of EXPECTED_COLLECTIONS) {
		const detail = readPackJson(`content-types/${slug}.json`);
		const item = collection(slug);
		assert.deepEqual(item, detail.collection, `${slug} content-types file and seed.fragment must match`);
	}
});

test("projects collection is internal-only: routable false, no public surfaces, server-side ACL + audit required", () => {
	const projects = collection("projects");
	assert.equal(projects.routable, false);
	assert.equal(Object.hasOwn(projects, "urlPattern"), false);
	assert.deepEqual(projects.supports, ["drafts", "revisions"]);
	assert.equal(projects.fields.some((item) => item.searchable === true), false);
	assert.equal(projects.fields.some((item) => item.indexed === true), false);

	// Project must never appear in any public content center, route list or component mapping.
	assert.equal(pack.contentCenters.some((center) => center.collection === "projects"), false);
	const routes = readPackJson("mappings/routes.json");
	assert.deepEqual(routes.projectRoutes, []);
	assert.equal(routes.contentCenterRoutes.some((item) => item.collection === "projects"), false);
	for (const route of routes.contentCenterRoutes) {
		assert.equal(/^\/projects(\/|$)/.test(route.list), false);
		assert.equal(/^\/projects(\/|$)/.test(route.detail), false);
	}
	const components = readPackJson("mappings/components.json");
	assert.equal(components.entityMappings.some((item) => item.collection === "projects"), false);
	const internal = components.internalCollections.find((item) => item.collection === "projects");
	assert.ok(internal);
	assert.equal(internal.publicComponent, null);
	assert.equal(internal.templates, null);

	const governance = readPackJson("governance/projects-access.json");
	assert.equal(governance.publicExposure.publicRoute, false);
	assert.equal(governance.publicExposure.publicSearch, false);
	assert.equal(governance.publicExposure.publicSitemap, false);
	assert.equal(governance.publicExposure.publicReferenceResolution, false);
	assert.equal(governance.publicExposure.publicCache, false);
	assert.equal(governance.publicExposure.publicQueryType, false);
	assert.equal(governance.hiddenIsNotPermission.statement.includes("hidden"), true);
	assert.equal(governance.serverSidePermission.required, true);
	assert.equal(governance.serverSidePermission.enforceByDefault ?? governance.serverSidePermission.denyByDefault, true);
	assert.equal(governance.privateEvidenceStorage.required, true);
	assert.equal(governance.audit.required, true);
	assert.ok(governance.audit.events.length >= 5);
	assert.equal(governance.preview.tokenSufficient, false);

	const projectsInput = readPackJson("content-types/projects.json");
	assert.equal(projectsInput.governance.access, "internal-only-server-side-acl");
	assert.equal(projectsInput.governance.publicRoute, false);
	assert.equal(projectsInput.governance.serverSidePermissionRequired, true);
	assert.equal(projectsInput.governance.privateEvidenceStorageRequired, true);
	assert.equal(projectsInput.governance.auditRequired, true);
	assert.equal(projectsInput.governance.hiddenUsedAsPermission, false);
	assert.equal(projectsInput.governance.previewTokenSufficient, false);
	assert.ok(projectsInput.governance.auditEvents.length >= 5);
});

test("products keeps main_images (max 4) and detail_images (max 10) as separate repeaters with no save-time minimum", () => {
	const products = collection("products");
	const main = field("products", "main_images");
	const detail = field("products", "detail_images");
	assert.equal(products.fields.some((item) => item.slug === "cover"), false);
	assert.notEqual(main, detail);
	assert.equal(main.type, "repeater");
	assert.equal(detail.type, "repeater");
	assert.equal(main.validation.maxItems, 4);
	assert.equal(detail.validation.maxItems, 10);
	assert.equal(Object.hasOwn(main, "required"), false);
	assert.equal(Object.hasOwn(detail, "required"), false);
	assert.equal(Object.hasOwn(main.validation, "minItems"), false);
	assert.equal(Object.hasOwn(detail.validation, "minItems"), false);
	assert.equal(main.validation.subFields.some((item) => item.type === "image" && item.slug === "image"), true);
	assert.equal(detail.validation.subFields.some((item) => item.type === "image" && item.slug === "image"), true);
	// Neither field is indexed or searchable.
	for (const item of [main, detail]) {
		assert.equal(item.indexed, undefined);
		assert.equal(item.searchable, undefined);
	}
	// Publish-time rules (not save-time) are explicitly declared.
	const publishPolicy = readPackJson("governance/publish-policy.json");
	assert.equal(publishPolicy.saveTime.draftIncompleteAllowed, true);
	const mainRule = publishPolicy.collectionRules.products.find((rule) => rule.id === "products.main_images");
	const detailRule = publishPolicy.collectionRules.products.find((rule) => rule.id === "products.detail_images");
	assert.match(mainRule.rule, /1 <= main_images\.length <= 4/);
	assert.match(detailRule.rule, /detail_images\.length <= 10/);
	assert.equal(publishPolicy.hooks.beforePublish.length > 0, true);
});

test("products exposes the common primary manufacturing process as a scalar filterable attribute", () => {
	const processField = field("products", "manufacturing_process");
	assert.equal(processField.label, "主要制作工艺");
	assert.equal(processField.type, "select");
	assert.equal(processField.indexed, true);
	assert.deepEqual(processField.validation.options, [
		"laser_cutting",
		"welding",
		"bending",
		"engraving",
		"uv_printing",
		"screen_printing",
		"large_format_printing",
		"thermoforming",
		"other",
	]);
	const center = readPackJson("content-centers/products.json");
	assert.ok(center.filterFields.includes("manufacturing_process"));
	const attribute = readPackJson("attributes/attributes.json").attributes.find(
		(item) => item.id === "manufacturing-process",
	);
	assert.equal(attribute.filterable, true);
	assert.equal(attribute.enumDictionary, "manufacturing_process");
	assert.deepEqual(attribute.enumValues, processField.validation.options);
	assert.equal(attribute.storage.fields[0].field, "manufacturing_process");
	assert.equal(attribute.storage.fields[0].fieldType, "select");
	const dictionary = readPackJson("dictionaries/enums.json").enums.find(
		(item) => item.id === "manufacturing_process",
	);
	assert.deepEqual(dictionary.options.map((item) => item.code), processField.validation.options);
});

test("knowledge exposes optional explicit related_processes linked to the product process filter", () => {
	const relatedField = field("knowledge", "related_processes");
	const processField = field("products", "manufacturing_process");
	assert.equal(relatedField.label, "关联工艺");
	assert.equal(relatedField.type, "multiSelect");
	assert.deepEqual(relatedField.validation.options, processField.validation.options);
	const attribute = readPackJson("attributes/attributes.json").attributes.find(
		(item) => item.id === "related-processes",
	);
	assert.ok(attribute);
	assert.equal(attribute.dataType, "multi-enum");
	assert.equal(attribute.enumDictionary, "manufacturing_process");
	assert.equal(attribute.filterable, false);
	assert.equal(attribute.comparable, false);
	assert.deepEqual(attribute.appliesTo, ["knowledge"]);
	assert.equal(attribute.storage.fields[0].field, "related_processes");
	assert.equal(attribute.storage.fields[0].fieldType, "multiSelect");
	const center = readPackJson("content-centers/knowledge.json");
	assert.equal(center.filterFields.includes("related_processes"), false);
	assert.equal(center.excludedFilterFields.includes("related_processes"), true);
});

test("cases is separate from projects and requires linked Project XOR approved independent source", () => {
	const cases = collection("cases");
	const projects = collection("projects");
	assert.notEqual(cases.slug, projects.slug);
	assert.equal(cases.routable, true);
	const projectRef = field("cases", "project");
	assert.equal(projectRef.type, "reference");
	assert.deepEqual(projectRef.validation, {
		relation: "project_cases",
		relationSide: "child",
		multiple: false,
	});
	assert.equal(Object.hasOwn(projectRef, "required"), false);

	const policy = readPackJson("governance/case-source-policy.json");
	assert.equal(policy.sourceModes.linked_project.requiredRelation, "project_cases");
	assert.equal(policy.sourceModes.linked_project.side, "child");
	assert.equal(policy.sourceModes.approved_independent_source.allowedOnlyWhen.includes("zero project links"), true);
	assert.equal(policy.publishChecks.hook, "content:beforePublish");
	assert.equal(policy.publishChecks.rules.some((rule) => rule.id === "case.source_present"), true);

	const casesGov = readPackJson("content-types/cases.json");
	const sourceXorRule = casesGov.publishPolicy.rules.find((rule) => rule.id === "cases.source_xor");
	assert.ok(sourceXorRule, "cases publish policy must declare cases.source_xor");
	assert.equal(sourceXorRule.rule.includes("XOR"), true);
	assert.equal(casesGov.governance.linkedProjectDataPublic, false);
	const casesField = field("cases", "independent_source_approved");
	assert.equal(casesField.type, "boolean");
});

test("relations have explicit direction, cardinality, publicness and published-target rules", () => {
	const projectCases = fragment.relations.find((item) => item.slug === "project_cases");
	assert.ok(projectCases);
	assert.equal(projectCases.parentCollection, "projects");
	assert.equal(projectCases.childCollection, "cases");
	assert.equal(projectCases.maxChildrenPerParent, null);
	assert.equal(projectCases.maxParentsPerChild, 1);

	const expected = {
		project_cases: ["projects", "cases", null, 1, false],
		related_products: ["products", "products", 4, null, true],
		related_cases: ["cases", "cases", 6, null, true],
		related_services: ["services", "services", 4, null, true],
		related_knowledge: ["knowledge", "knowledge", 6, null, true],
		solution_products: ["solutions", "products", 12, null, true],
		solution_cases: ["solutions", "cases", 8, null, true],
		solution_services: ["solutions", "services", 8, null, true],
	};
	assert.equal(fragment.relations.length, Object.keys(expected).length);
	assert.equal(pack.relations.length, Object.keys(expected).length);
	for (const [slug, [parent, child, maxChildren, maxParents, isPublic]] of Object.entries(expected)) {
		const seedRelation = fragment.relations.find((item) => item.slug === slug);
		assert.ok(seedRelation, `seed relation ${slug} missing`);
		assert.equal(seedRelation.parentCollection, parent);
		assert.equal(seedRelation.childCollection, child);
		assert.equal(seedRelation.maxChildrenPerParent, maxChildren);
		assert.equal(seedRelation.maxParentsPerChild, maxParents);

		const manifestRelation = pack.relations.find((item) => item.slug === slug);
		assert.ok(manifestRelation, `manifest relation ${slug} missing`);
		assert.equal(manifestRelation.parentCollection, parent);
		assert.equal(manifestRelation.childCollection, child);
		assert.equal(manifestRelation.direction, "parent-to-child");
		assert.equal(manifestRelation.public, isPublic);
		assert.equal(manifestRelation.publishedTargetsOnly, true);
		assert.equal(manifestRelation.draftTargetBehavior, "omit");
		assert.deepEqual(manifestRelation.cardinality, {
			maxChildrenPerParent: maxChildren,
			maxParentsPerChild: maxParents,
		});
		if (isPublic) {
			assert.equal(manifestRelation.publicResolution, "published-targets-only");
			assert.ok(manifestRelation.fieldOnParent, `${slug} must declare parent field`);
		} else {
			assert.equal(manifestRelation.publicResolution, "never");
		}
	}

	// Reference fields bind to the right relation side, and every public relation is used by a field.
	for (const slug of Object.keys(expected).filter((name) => name !== "project_cases")) {
		const manifestRelation = pack.relations.find((item) => item.slug === slug);
		const parent = collection(manifestRelation.parentCollection);
		const bound = parent.fields.find((item) => item.type === "reference" && item.validation?.relation === slug);
		assert.ok(bound, `parent field for ${slug} missing on ${manifestRelation.parentCollection}`);
		assert.equal(bound.validation.relationSide, manifestRelation.fieldOnParent === undefined ? undefined : "parent");
	}
});

test("taxonomies match required shape: hierarchies, single-level, optional service and shared flat tag", () => {
	const byName = new Map(fragment.taxonomies.map((item) => [item.name, item]));
	assert.equal(fragment.taxonomies.length, 6);
	const product = byName.get("product_category");
	const cases = byName.get("case_category");
	const solution = byName.get("solution_category");
	const knowledge = byName.get("knowledge_category");
	const service = byName.get("service_category");
	const tag = byName.get("tag");
	for (const item of [product, cases, solution, knowledge, service, tag]) assert.ok(item);

	assert.equal(product.hierarchical, true);
	assert.equal(cases.hierarchical, true);
	assert.equal(solution.hierarchical, true);
	assert.equal(knowledge.hierarchical, true);
	assert.equal(service.hierarchical, false);
	assert.equal(tag.hierarchical, false);

	// Product categories ship with parent/child terms; the case and solution
	// scenario taxonomies are now hierarchical-capable but start as roots.
	assert.ok(product.terms.some((term) => term.parent), "product_category needs child terms");
	for (const term of product.terms.slice(0, 5)) assert.ok(term.slug && term.label);
	assert.deepEqual(cases.terms.map((term) => term.slug).sort(), [
		"store", "mall", "office", "park", "hospital", "culture", "campus", "municipal", "transport", "site",
	].sort());
	for (const term of service.terms) {
		assert.equal(term.parent, undefined, `${term.slug} must stay single-level`);
	}
	const knowledgeTop = knowledge.terms.filter((term) => !term.parent);
	assert.deepEqual(knowledgeTop.map((term) => term.label), [
		"产品选型与应用",
		"材料与构件知识",
		"制作工艺与技术",
		"设计与技术深化",
		"报价采购与项目管理",
		"安装施工与工程验收",
		"维护保养与故障处理",
	]);
	assert.equal(knowledgeTop.length, 7);
	assert.deepEqual(knowledgeTop.map((term) => term.slug), [
		"product_selection_application",
		"material_component",
		"making_process_technology",
		"design_technical_development",
		"quote_procurement_project",
		"installation_acceptance",
		"maintenance_troubleshooting",
	]);
	for (const term of tag.terms) {
		assert.equal(term.parent, undefined);
		assert.match(term.slug, /^[a-z][a-z0-9_]*$/);
	}
	assert.deepEqual(tag.collections, ["products", "cases", "solutions", "services", "knowledge"]);
	assert.equal(readPackJson("taxonomies/service_category.json").optional, true);
	// Taxonomy detail files must carry the same seed definition as the fragment.
	for (const tax of pack.taxonomies) {
		assert.deepEqual(readPackJson(tax.file).seed, byName.get(tax.name));
	}
});

test("attributes use stable IDs, controlled units/enums and scalar-first filtering rules", () => {
	const { attributes, conventions } = readPackJson("attributes/attributes.json");
	assert.ok(Array.isArray(attributes) && attributes.length >= 12);
	assert.ok(Array.isArray(conventions.publicStatuses));
	const ids = new Set();
	const enumDict = new Map(
		readPackJson("dictionaries/enums.json").enums.map((item) => [item.id, new Set(item.options.map((option) => option.code))]),
	);
	const units = new Set(readPackJson("dictionaries/units.json").units.map((item) => item.id));
	const dataTypes = new Set(conventions.dataTypes);
	const publicStatuses = new Set(conventions.publicStatuses);

	for (const attr of attributes) {
		assert.match(attr.id, /^[a-z][a-z0-9-]*$/, `invalid attribute id ${attr.id}`);
		assert.equal(ids.has(attr.id), false, `duplicate attribute ${attr.id}`);
		ids.add(attr.id);
		assert.ok(dataTypes.has(attr.dataType), `unknown dataType ${attr.dataType}`);
		assert.ok(publicStatuses.has(attr.public), `unknown public status ${attr.public}`);
		if (attr.unit !== null) assert.ok(units.has(attr.unit), `unit ${attr.unit} must exist in units dictionary`);
		if (attr.enumDictionary !== null) {
			const codes = enumDict.get(attr.enumDictionary);
			assert.ok(codes, `enum dictionary ${attr.enumDictionary} missing`);
			assert.deepEqual([...attr.enumValues].sort(), [...codes].sort(), `enum values mismatch for ${attr.id}`);
		}
		const isNonScalar = ["multi-enum", "structured"].includes(attr.dataType);
		if (isNonScalar) {
			assert.equal(attr.filterable, false, `${attr.id} must not be filterable`);
			assert.equal(attr.comparable, false, `${attr.id} must not be comparable`);
		}
		if (attr.filterable || attr.comparable) {
			assert.equal(["string", "number", "integer", "boolean", "datetime", "enum", "range", "measurement"].includes(attr.dataType), true);
		}
		for (const stored of attr.storage.fields) {
			const storedField = field(stored.collection, stored.field);
			assert.equal(storedField.type, stored.fieldType);
			assert.equal(Boolean(storedField.indexed), Boolean(stored.indexed));
		}
	}
	for (const id of ["primary-module", "material", "light-source-type", "power-watt", "certifications", "finish-options"]) {
		assert.ok(ids.has(id), `expected attribute ${id}`);
	}
	assert.equal(ids.has("outdoor-facility"), false);
});

test("schema does not rely on EmDash 1.8.0 unique:true or multiSelect min/max guarantees", () => {
	for (const item of fragment.collections) {
		for (const single of item.fields) {
			assert.notEqual(single.unique, true, `${item.slug}.${single.slug} must not set unique:true`);
		}
	}
	// No multiSelect field declares min/max options in validation; multiSelect is never indexed/filterable.
	const nonIndexable = new Set(["multiSelect", "text", "portableText", "json", "repeater", "blocks", "image", "file"]);
	for (const item of fragment.collections) {
		for (const single of item.fields) {
			if (single.type === "multiSelect") {
				assert.equal(single.indexed, undefined, `${item.slug}.${single.slug} multiSelect must not be indexed`);
				assert.equal(single.validation?.minItems, undefined);
				assert.equal(single.validation?.maxItems, undefined);
				assert.equal(single.validation?.min, undefined);
				assert.equal(single.validation?.max, undefined);
			}
			if (single.indexed === true) {
				assert.equal(nonIndexable.has(single.type), false, `${item.slug}.${single.slug} (${single.type}) cannot be indexed in EmDash 1.8.0`);
			}
			if (single.searchable === true) {
				assert.equal(["string", "text", "portableText"].includes(single.type), true, `${item.slug}.${single.slug} searchable type unexpected`);
			}
			if (single.type === "reference") {
				assert.notEqual(single.indexed, true, `${item.slug}.${single.slug} bound relation reference fields are storageless and cannot be indexed`);
			}
		}
	}
	const uniquePolicy = readPackJson("governance/unique-constraints.json");
	assert.equal(uniquePolicy.constraints.some((item) => item.emDashUnique === true), false);
	for (const constraint of uniquePolicy.constraints.filter((item) => ["products.model_no", "projects.project_no"].includes(item.id))) {
		assert.equal(constraint.emDashUnique, false);
		assert.ok(constraint.enforcement.length > 0);
	}
});
