import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { validateSeed } from "emdash";
import {
	addError,
	addWarning,
	canonicalJson,
	canonicalize,
	isPathInside,
	isRecord,
	isSafeRelativeReference,
	issue,
	listJsonFiles,
	readJson,
	sha256Tagged,
	summarizeIssues,
	toPosix,
} from "./common.mjs";
import {
	buildContentRouteEntries,
	validateGeneratedRoutes,
	validateRoutePolicy,
} from "./route-policy.mjs";

export const PUBLIC_COLLECTION_IDS = Object.freeze([
	"products",
	"cases",
	"solutions",
	"services",
	"knowledge",
]);

export const REQUIRED_COLLECTION_IDS = Object.freeze([
	...PUBLIC_COLLECTION_IDS.slice(0, 5),
	"projects",
]);

export const EXPECTED_MODULE_CODES = Object.freeze([
	"P01",
	"P02",
	"P03",
	"P04",
	"P05",
	"P06",
	"P07",
	"P08",
	"P09",
	"P10",
]);

export const FORMAL_MODULE_IDS = Object.freeze([
	"storefront",
	"letters",
	"lightbox",
	"wayfinding",
	"facility",
	"printing",
	"landscape",
	"metal",
	"display",
	"site-pack",
]);

export const LEGACY_MODULE_KEYS = Object.freeze([
	"outdoor-facility",
	"metal-facade",
	"digital-display",
]);

export const CONTENT_ORIGIN_VALUES = Object.freeze([
	"enterprise_authored",
	"ai_assisted_draft",
	"template_draft",
	"demo_draft",
]);

const EXPECTED_MODULES = Object.freeze([
	{ code: "P01", id: "storefront", type: "core", defaultEnabled: true },
	{ code: "P02", id: "letters", type: "core", defaultEnabled: true },
	{ code: "P03", id: "lightbox", type: "core", defaultEnabled: true },
	{ code: "P04", id: "wayfinding", type: "core", defaultEnabled: true },
	{ code: "P05", id: "facility", type: "conditional", defaultEnabled: false },
	{ code: "P06", id: "printing", type: "core", defaultEnabled: true },
	{ code: "P07", id: "landscape", type: "optional", defaultEnabled: false },
	{ code: "P08", id: "metal", type: "conditional", defaultEnabled: false },
	{ code: "P09", id: "display", type: "optional", defaultEnabled: false },
	{ code: "P10", id: "site-pack", type: "core", defaultEnabled: true },
]);

const EXPECTED_TAXONOMY_IDS = Object.freeze([
	"product_category",
	"case_category",
	"solution_category",
	"knowledge_category",
	"service_category",
	"tag",
]);

const SCALAR_QUERY_FIELD_TYPES = new Set([
	"string",
	"text",
	"number",
	"integer",
	"boolean",
	"datetime",
	"select",
]);

const SCALAR_ATTRIBUTE_TYPES = new Set([
	"string",
	"number",
	"integer",
	"boolean",
	"datetime",
	"enum",
	"measurement",
	"range",
]);

const ALLOWED_MODULE_TYPES = new Set(["core", "conditional", "optional"]);
const ALLOWED_PUBLIC_ATTRIBUTE_STATES = new Set(["public", "conditional", "internal"]);
const ALLOWED_CAPABILITY_POLICIES = new Set(["before-enable", "before-public-claim"]);

const FORBIDDEN_FILTER_NAMES = new Set([
	"project",
	"projects",
	"project_id",
	"project_no",
	"evidence_refs",
	"image_authorization_refs",
	"independent_source_evidence_refs",
	"independent_source_policy_ref",
	"internal_notes",
	"client_contact",
	"site_address",
	"contract_refs",
	"authorization_refs",
	"authorization_scope",
	"source_owner",
	"public_claim_status",
]);

const FORBIDDEN_FILTER_PATTERN =
	/(?:evidence|internal|contract|authorization|credential|secret|private|project)/i;

const FRAGMENT_FORBIDDEN_ROOT_KEYS = Object.freeze([
	"settings",
	"menus",
	"widgetAreas",
	"redirects",
	"sections",
	"bylines",
	"content",
]);

const STABLE_ID_PATTERN = /^[a-z][a-z0-9-]*$/;
const STABLE_SNAKE_ID_PATTERN = /^[a-z][a-z0-9_]*$/;
const FIELD_SLUG_PATTERN = /^[a-z][a-z0-9_]*$/;
const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function finalize(issues, context, extra = {}) {
	const errors = issues.filter((entry) => entry.severity === "error");
	const warnings = issues.filter((entry) => entry.severity === "warning");
	return {
		valid: errors.length === 0,
		packId: context.pack?.id ?? null,
		packVersion: context.pack?.version ?? null,
		manifestHash: context.manifestHash ?? null,
		counts: {
			contentTypes: Array.isArray(context.pack?.contentTypes) ? context.pack.contentTypes.length : 0,
			taxonomies: Array.isArray(context.pack?.taxonomies) ? context.pack.taxonomies.length : 0,
			attributes: Array.isArray(context.pack?.attributes) ? context.pack.attributes.length : 0,
			modules: Array.isArray(context.pack?.modules) ? context.pack.modules.length : 0,
			contentCenters: Array.isArray(context.pack?.contentCenters)
				? context.pack.contentCenters.length
				: 0,
			relations: Array.isArray(context.pack?.relations) ? context.pack.relations.length : 0,
			jsonFiles: context.documents?.size ?? 0,
		},
		errors,
		warnings,
		conflicts: summarizeIssues(issues, "error"),
		warningMessages: summarizeIssues(issues, "warning"),
		...extra,
	};
}

function expect(condition, issues, code, path, message) {
	if (!condition) addError(issues, code, path, message);
	return condition;
}

function expectEqual(actual, expected, issues, code, path, message) {
	if (!isDeepStrictEqual(actual, expected)) {
		addError(issues, code, path, message);
		return false;
	}
	return true;
}

function expectString(value, issues, code, path) {
	return expect(
		typeof value === "string" && value.trim().length > 0,
		issues,
		code,
		path,
		"must be a non-empty string",
	);
}

function expectUnique(values, issues, code, path, label) {
	const seen = new Set();
	for (const value of values) {
		if (typeof value !== "string" || value.length === 0) {
			addError(issues, `${code}_INVALID`, path, `${label} must be a non-empty string`);
			continue;
		}
		if (seen.has(value)) {
			addError(issues, code, path, `duplicate ${label} "${value}"`);
		}
		seen.add(value);
	}
	return seen;
}

function readDocuments(packDir, issues) {
	const documents = new Map();
	if (!existsSync(packDir)) {
		addError(issues, "PACK_DIRECTORY_MISSING", toPosix(packDir), "industry pack directory does not exist");
		return documents;
	}
	for (const absolutePath of listJsonFiles(packDir, { excludedDirectories: ["tests"] })) {
		const relativePath = toPosix(relative(packDir, absolutePath));
		try {
			documents.set(relativePath, readJson(absolutePath));
		} catch (error) {
			addError(
				issues,
				"JSON_PARSE_ERROR",
				relativePath,
				error instanceof Error ? error.message : String(error),
			);
		}
	}
	return documents;
}

export function computeManifestHashFromDocuments(documents) {
	const files = {};
	for (const relativePath of [...documents.keys()].sort()) {
		files[relativePath] = canonicalize(documents.get(relativePath));
	}
	return sha256Tagged(
		canonicalJson({
			hashSchema: "multi-industry-theme.industry-pack-manifest.v1",
			files,
		}),
	);
}

export function computeManifestHash(packDir) {
	const issues = [];
	const documents = readDocuments(resolve(packDir), issues);
	if (issues.length > 0) {
		throw new Error(summarizeIssues(issues).join("; "));
	}
	if (!documents.has("pack.json")) {
		throw new Error(`pack.json not found in ${packDir}`);
	}
	return computeManifestHashFromDocuments(documents);
}

export function loadPackContext(packDir) {
	const root = resolve(packDir);
	const loadIssues = [];
	const documents = readDocuments(root, loadIssues);
	const pack = documents.get("pack.json") ?? null;
	const seedFragment = documents.get("seed.fragment.json") ?? null;
	const manifestHash =
		loadIssues.length === 0 && pack !== null ? computeManifestHashFromDocuments(documents) : null;
	return { packDir: root, documents, pack, seedFragment, manifestHash, loadIssues };
}

function resolveJsonPointer(root, pointer) {
	if (typeof pointer !== "string" || !pointer.startsWith("#")) return undefined;
	if (pointer === "#") return root;
	if (!pointer.startsWith("#/")) return undefined;
	const segments = pointer
		.slice(2)
		.split("/")
		.map((segment) => decodeURIComponent(segment).replaceAll("~1", "/").replaceAll("~0", "~"));
	let current = root;
	for (const segment of segments) {
		if (Array.isArray(current)) {
			if (!/^(0|[1-9]\d*)$/.test(segment)) return undefined;
			current = current[Number(segment)];
		} else if (isRecord(current)) {
			current = current[segment];
		} else {
			return undefined;
		}
	}
	return current;
}

function validateSeedFragment(seedFragment, pack, issues, seedFragmentPath) {
	if (!isRecord(seedFragment)) {
		addError(issues, "SEED_FRAGMENT_MISSING", seedFragmentPath, "seed fragment must be a JSON object");
		return {
			collections: new Map(),
			taxonomies: new Map(),
			relationBySlug: new Map(),
		};
	}
	expectEqual(seedFragment.version, "1", issues, "SEED_FRAGMENT_VERSION", seedFragmentPath, "version must be \"1\"");
	expectEqual(
		seedFragment.defaultLocale,
		pack?.defaultLocale,
		issues,
		"SEED_FRAGMENT_LOCALE",
		seedFragmentPath,
		"defaultLocale must match pack.json",
	);
	for (const forbiddenKey of FRAGMENT_FORBIDDEN_ROOT_KEYS) {
		if (Object.hasOwn(seedFragment, forbiddenKey)) {
			addError(
				issues,
				"SEED_FRAGMENT_UNSAFE_KEY",
				`${seedFragmentPath}.${forbiddenKey}`,
				"industry seed fragments must be schema-only and must not contain content, settings, menus, or widgets",
			);
		}
	}
	const emdashValidation = validateSeed(seedFragment);
	for (const message of emdashValidation.errors) {
		addError(issues, "EMDASH_SEED_INVALID", seedFragmentPath, message);
	}
	for (const message of emdashValidation.warnings) {
		addWarning(issues, "EMDASH_SEED_WARNING", seedFragmentPath, message);
	}

	const collections = new Map();
	const collectionSlugs = [];
	if (Array.isArray(seedFragment.collections)) {
		for (const [index, collection] of seedFragment.collections.entries()) {
			const path = `${seedFragmentPath}.collections[${index}]`;
			if (!isRecord(collection) || typeof collection.slug !== "string") {
				addError(issues, "COLLECTION_INVALID", path, "collection must be an object with a slug");
				continue;
			}
			collectionSlugs.push(collection.slug);
			collections.set(collection.slug, collection);
			const fields = Array.isArray(collection.fields) ? collection.fields : [];
			expect(
				fields.length > 0,
				issues,
				"COLLECTION_FIELDS_EMPTY",
				`${path}.fields`,
				"collection must define at least one field",
			);
			const fieldSlugs = [];
			for (const [fieldIndex, field] of fields.entries()) {
				const fieldPath = `${path}.fields[${fieldIndex}]`;
				if (!isRecord(field)) {
					addError(issues, "FIELD_INVALID", fieldPath, "field must be an object");
					continue;
				}
				if (
					!expectString(field.slug, issues, "FIELD_SLUG_INVALID", `${fieldPath}.slug`) ||
					!expectString(field.type, issues, "FIELD_TYPE_INVALID", `${fieldPath}.type`)
				) {
					continue;
				}
				if (!FIELD_SLUG_PATTERN.test(field.slug) || field.slug.length > 63) {
					addError(
						issues,
						"FIELD_SLUG_UNSTABLE",
						`${fieldPath}.slug`,
						"field slug must be lowercase snake_case and at most 63 characters",
					);
				}
				fieldSlugs.push(field.slug);
				expect(
					field.unique !== true,
					issues,
					"UNIQUE_FLAG_UNSUPPORTED",
					fieldPath,
					"must not rely on EmDash unique:true; enforce uniqueness in application/plugin validation",
				);
			}
			expectUnique(fieldSlugs, issues, "DUPLICATE_FIELD_SLUG", `${path}.fields`, "field slug");
		}
	} else {
		addError(issues, "SEED_COLLECTIONS_INVALID", `${seedFragmentPath}.collections`, "collections must be an array");
	}
	expectUnique(collectionSlugs, issues, "DUPLICATE_COLLECTION_SLUG", `${seedFragmentPath}.collections`, "collection slug");
	expectEqual(
		[...collections.keys()].sort(),
		[...REQUIRED_COLLECTION_IDS].sort(),
		issues,
		"COLLECTION_SET_MISMATCH",
		`${seedFragmentPath}.collections`,
		`expected exactly: ${REQUIRED_COLLECTION_IDS.join(", ")}`,
	);

	const taxonomies = new Map();
	const taxonomyNames = [];
	if (Array.isArray(seedFragment.taxonomies)) {
		for (const [index, taxonomy] of seedFragment.taxonomies.entries()) {
			const path = `${seedFragmentPath}.taxonomies[${index}]`;
			if (!isRecord(taxonomy) || typeof taxonomy.name !== "string") {
				addError(issues, "TAXONOMY_INVALID", path, "taxonomy must be an object with a name");
				continue;
			}
			taxonomyNames.push(taxonomy.name);
			taxonomies.set(taxonomy.name, taxonomy);
			const terms = Array.isArray(taxonomy.terms) ? taxonomy.terms : [];
			const termSlugs = [];
			for (const [termIndex, term] of terms.entries()) {
				const termPath = `${path}.terms[${termIndex}]`;
				if (!isRecord(term) || typeof term.slug !== "string" || typeof term.label !== "string") {
					addError(issues, "TAXONOMY_TERM_INVALID", termPath, "term must include string slug and label");
					continue;
				}
				if (!STABLE_SNAKE_ID_PATTERN.test(term.slug) || term.slug.length > 48) {
					addError(
						issues,
						"TAXONOMY_TERM_SLUG_UNSTABLE",
						`${termPath}.slug`,
						"term slug must be lowercase snake_case and at most 48 characters",
					);
				}
				termSlugs.push(term.slug);
			}
			expectUnique(termSlugs, issues, "DUPLICATE_TAXONOMY_TERM", `${path}.terms`, "term slug");
		}
	} else {
		addError(issues, "SEED_TAXONOMIES_INVALID", `${seedFragmentPath}.taxonomies`, "taxonomies must be an array");
	}
	expectUnique(taxonomyNames, issues, "DUPLICATE_TAXONOMY", `${seedFragmentPath}.taxonomies`, "taxonomy name");
	expectEqual(
		[...taxonomies.keys()].sort(),
		[...EXPECTED_TAXONOMY_IDS].sort(),
		issues,
		"TAXONOMY_SET_MISMATCH",
		`${seedFragmentPath}.taxonomies`,
		`expected exactly: ${EXPECTED_TAXONOMY_IDS.join(", ")}`,
	);

	const relationBySlug = new Map();
	const relationSlugs = [];
	if (Array.isArray(seedFragment.relations)) {
		for (const [index, relation] of seedFragment.relations.entries()) {
			const path = `${seedFragmentPath}.relations[${index}]`;
			if (!isRecord(relation) || typeof relation.slug !== "string") {
				addError(issues, "RELATION_INVALID", path, "relation must be an object with a slug");
				continue;
			}
			relationSlugs.push(relation.slug);
			relationBySlug.set(relation.slug, relation);
			expect(
				collections.has(relation.parentCollection) && collections.has(relation.childCollection),
				issues,
				"RELATION_COLLECTION_MISSING",
				path,
				"relation endpoints must reference declared collections",
			);
		}
	} else {
		addError(issues, "SEED_RELATIONS_INVALID", `${seedFragmentPath}.relations`, "relations must be an array");
	}
	expectUnique(relationSlugs, issues, "DUPLICATE_RELATION", `${seedFragmentPath}.relations`, "relation slug");
	return { collections, taxonomies, relationBySlug };
}

function validateLocales(pack, getDoc, issues) {
	const config = pack.localeConfig;
	if (!isRecord(config)) {
		addError(issues, "LOCALE_CONFIG_INVALID", "pack.json.localeConfig", "localeConfig must be an object");
		return;
	}
	expectEqual(config.defaultLocale, pack.defaultLocale, issues, "LOCALE_DEFAULT_MISMATCH", "pack.json.localeConfig.defaultLocale", "must match pack.defaultLocale");
	expectEqual(config.prefixDefaultLocale, false, issues, "LOCALE_PREFIX_INVALID", "pack.json.localeConfig.prefixDefaultLocale", "must be false");
	expect(
		Array.isArray(config.rtlLocales) && config.rtlLocales.includes("ar"),
		issues,
		"RTL_LOCALE_MISSING",
		"pack.json.localeConfig.rtlLocales",
		"must include ar",
	);
	const doc = getDoc(config.file, "pack.json.localeConfig.file");
	if (!isRecord(doc)) return;
	const codes = Array.isArray(doc.locales) ? doc.locales.map((entry) => entry?.code) : [];
	expectEqual(codes, pack.locales, issues, "LOCALE_FILE_MISMATCH", `${config.file}.locales`, "locale codes must match pack.locales");
	expectEqual(doc.defaultLocale, pack.defaultLocale, issues, "LOCALE_FILE_DEFAULT_MISMATCH", `${config.file}.defaultLocale`, "must match pack.defaultLocale");
	expectEqual(doc.prefixDefaultLocale, false, issues, "LOCALE_FILE_PREFIX_INVALID", `${config.file}.prefixDefaultLocale`, "must be false");
	const arabic = doc.locales?.find((entry) => entry?.code === "ar");
	expectEqual(arabic?.dir, "rtl", issues, "LOCALE_AR_DIRECTION", `${config.file}.locales[ar].dir`, "must be rtl");
}

function validateContentTypes(pack, getDoc, seedData, issues) {
	const types = Array.isArray(pack.contentTypes) ? pack.contentTypes : [];
	const ids = [];
	const slugs = [];
	const docsBySlug = new Map();
	for (const [index, contentType] of types.entries()) {
		const path = `pack.json.contentTypes[${index}]`;
		if (!isRecord(contentType)) {
			addError(issues, "CONTENT_TYPE_INVALID", path, "content type must be an object");
			continue;
		}
		if (!expectString(contentType.id, issues, "CONTENT_TYPE_ID_INVALID", `${path}.id`) ||
			!expectString(contentType.slug, issues, "CONTENT_TYPE_SLUG_INVALID", `${path}.slug`)) {
			continue;
		}
		ids.push(contentType.id);
		slugs.push(contentType.slug);
		if (!STABLE_ID_PATTERN.test(contentType.slug)) {
			addError(issues, "CONTENT_TYPE_SLUG_UNSTABLE", `${path}.slug`, "slug must be lowercase kebab-case");
		}
		expectEqual(contentType.id, contentType.slug, issues, "CONTENT_TYPE_ID_DRIFT", path, "id and slug must match");
		const doc = getDoc(contentType.file, `${path}.file`);
		if (!isRecord(doc) || !isRecord(doc.collection)) continue;
		docsBySlug.set(contentType.slug, doc);
		const collection = doc.collection;
		const seedCollection = seedData.collections.get(contentType.slug);
		seedData.collectionTaxonomies.set(contentType.slug, contentType.taxonomies);
		expectEqual(doc.id, contentType.id, issues, "CONTENT_TYPE_FILE_ID_DRIFT", `${contentType.file}.id`, "must match manifest id");
		expectEqual(doc.label, contentType.label, issues, "CONTENT_TYPE_LABEL_DRIFT", `${contentType.file}.label`, "must match manifest label");
		expectEqual(doc.public, contentType.public, issues, "CONTENT_TYPE_PUBLIC_DRIFT", `${contentType.file}.public`, "must match manifest public flag");
		expectEqual(collection.slug, contentType.slug, issues, "COLLECTION_SLUG_DRIFT", `${contentType.file}.collection.slug`, "must match manifest slug");
		expectEqual(collection.routable, contentType.routable, issues, "COLLECTION_ROUTABLE_DRIFT", `${contentType.file}.collection.routable`, "must match manifest routable flag");
		expectEqual(collection.urlPattern ?? null, contentType.urlPattern ?? null, issues, "COLLECTION_URL_DRIFT", `${contentType.file}.collection.urlPattern`, "must match manifest urlPattern");
		expectEqual(collection.supports, contentType.supports, issues, "COLLECTION_SUPPORTS_DRIFT", `${contentType.file}.collection.supports`, "must match manifest supports");
		expectEqual(doc.taxonomies, contentType.taxonomies, issues, "CONTENT_TYPE_TAXONOMY_DRIFT", `${contentType.file}.taxonomies`, "must match manifest taxonomies");
		expectEqual(
			Array.isArray(collection.fields) ? collection.fields.length : -1,
			contentType.fieldCount,
			issues,
			"CONTENT_TYPE_FIELD_COUNT_DRIFT",
			`${contentType.file}.collection.fields`,
			"field count must match manifest",
		);
		if (seedCollection) {
			expectEqual(collection, seedCollection, issues, "SEED_COLLECTION_DRIFT", `${contentType.file}.collection`, "must exactly match seed.fragment.json collection");
		} else {
			addError(issues, "SEED_COLLECTION_MISSING", "seed.fragment.json.collections", `collection "${contentType.slug}" is missing`);
		}
		if (typeof contentType.seedFragmentRef === "string" && contentType.seedFragmentRef.startsWith("#/collections/")) {
			const refSlug = contentType.seedFragmentRef.slice("#/collections/".length);
			expectEqual(refSlug, contentType.slug, issues, "SEED_FRAGMENT_REF_MISMATCH", `${path}.seedFragmentRef`, "collection reference must name the same slug");
		} else {
			const resolved = resolveJsonPointer(seedData.root, contentType.seedFragmentRef);
			expectEqual(resolved, seedCollection, issues, "SEED_FRAGMENT_REF_INVALID", `${path}.seedFragmentRef`, "must resolve to the matching collection");
		}
		if (contentType.public) {
			expect(
				contentType.routable === true && collection.routable === true,
				issues,
				"PUBLIC_COLLECTION_NOT_ROUTABLE",
				path,
				"public collections must be routable",
			);
			expectEqual(doc.governance?.draftIncompleteAllowed, true, issues, "DRAFT_POLICY_MISSING", `${contentType.file}.governance`, "public collections must allow incomplete drafts");
		} else {
			expectEqual(contentType.routable, false, issues, "INTERNAL_COLLECTION_ROUTABLE", path, "internal collections must not be routable");
			expectEqual(contentType.urlPattern, null, issues, "INTERNAL_COLLECTION_URL", path, "internal collections must not declare a URL pattern");
		}
		const collectionFields = Array.isArray(collection.fields) ? collection.fields : [];
		const fieldsBySlug = new Map(collectionFields.map((field) => [field.slug, field]));
		if (contentType.public) {
			const primaryModule = fieldsBySlug.get("primary_module");
			expect(
				isRecord(primaryModule) && primaryModule.type === "select" && primaryModule.indexed === true,
				issues,
				"PRIMARY_MODULE_FIELD_INVALID",
				`${contentType.file}.collection.fields.primary_module`,
				"public collections require indexed select field primary_module",
			);
			expectEqual(
				primaryModule?.validation?.options,
				["general", ...FORMAL_MODULE_IDS],
				issues,
				"DEMO_MODULE_OPTIONS_INVALID",
				`${contentType.file}.collection.fields.primary_module.validation.options`,
				"primary_module options must be general plus the ten DEMO formal module keys",
			);
		}
		const originField = fieldsBySlug.get("content_origin");
		if (originField) {
			expectEqual(
				originField.validation?.options,
				CONTENT_ORIGIN_VALUES,
				issues,
				"CONTENT_ORIGIN_OPTIONS_INVALID",
				`${contentType.file}.collection.fields.content_origin.validation.options`,
				"content_origin options must match ai-demo-policy originValues",
			);
		}
	}
	expectUnique(ids, issues, "DUPLICATE_CONTENT_TYPE_ID", "pack.json.contentTypes", "content type id");
	expectUnique(slugs, issues, "DUPLICATE_CONTENT_TYPE_SLUG", "pack.json.contentTypes", "content type slug");
	expectEqual(
		[...slugs].sort(),
		[...REQUIRED_COLLECTION_IDS].sort(),
		issues,
		"CONTENT_TYPE_SET_MISMATCH",
		"pack.json.contentTypes",
		`expected exactly: ${REQUIRED_COLLECTION_IDS.join(", ")}`,
	);
	const projectType = types.find((entry) => entry?.id === "projects");
	const projectDoc = docsBySlug.get("projects");
	if (projectType) {
		expectEqual(projectType.public, false, issues, "PROJECT_PUBLIC_FORBIDDEN", "pack.json.contentTypes[projects].public", "projects must be internal");
		expectEqual(projectType.routable, false, issues, "PROJECT_ROUTABLE_FORBIDDEN", "pack.json.contentTypes[projects].routable", "projects must not be routable");
		expectEqual(projectType.urlPattern, null, issues, "PROJECT_URL_FORBIDDEN", "pack.json.contentTypes[projects].urlPattern", "projects must not declare a URL");
		expectEqual(projectType.taxonomies, [], issues, "PROJECT_TAXONOMY_FORBIDDEN", "pack.json.contentTypes[projects].taxonomies", "projects must not expose taxonomy routes");
	}
	if (projectDoc) {
		const governance = projectDoc.governance ?? {};
		expectEqual(projectDoc.public, false, issues, "PROJECT_PUBLIC_FORBIDDEN", "content-types/projects.json.public", "projects must be internal");
		expectEqual(projectDoc.collection?.routable, false, issues, "PROJECT_ROUTABLE_FORBIDDEN", "content-types/projects.json.collection.routable", "projects must not be routable");
		expectEqual(projectDoc.collection?.urlPattern, undefined, issues, "PROJECT_URL_FORBIDDEN", "content-types/projects.json.collection.urlPattern", "projects must not declare a URL");
		for (const flag of [
			"publicRoute",
			"publicSearch",
			"publicSitemap",
			"publicReferenceResolution",
		]) {
			expectEqual(governance[flag], false, issues, "PROJECT_PUBLIC_SURFACE_FORBIDDEN", `content-types/projects.json.governance.${flag}`, "must be false");
		}
		expectEqual(governance.serverSidePermissionRequired, true, issues, "PROJECT_PERMISSION_MISSING", "content-types/projects.json.governance.serverSidePermissionRequired", "must be true");
		expectEqual(governance.privateEvidenceStorageRequired, true, issues, "PROJECT_PRIVATE_STORAGE_MISSING", "content-types/projects.json.governance.privateEvidenceStorageRequired", "must be true");
		expectEqual(governance.auditRequired, true, issues, "PROJECT_AUDIT_MISSING", "content-types/projects.json.governance.auditRequired", "must be true");
		expectEqual(governance.previewTokenSufficient, false, issues, "PROJECT_PREVIEW_TOKEN_UNSAFE", "content-types/projects.json.governance.previewTokenSufficient", "must be false");
		expectEqual(governance.hiddenUsedAsPermission, false, issues, "PROJECT_HIDDEN_NOT_PERMISSION", "content-types/projects.json.governance.hiddenUsedAsPermission", "must be false");
	}
	return { docsBySlug };
}

function validateTaxonomies(pack, getDoc, seedData, issues) {
	const taxonomies = Array.isArray(pack.taxonomies) ? pack.taxonomies : [];
	const ids = [];
	for (const [index, taxonomy] of taxonomies.entries()) {
		const path = `pack.json.taxonomies[${index}]`;
		if (!isRecord(taxonomy) || typeof taxonomy.id !== "string") {
			addError(issues, "TAXONOMY_MANIFEST_INVALID", path, "taxonomy must be an object with id");
			continue;
		}
		ids.push(taxonomy.id);
		expectEqual(taxonomy.name, taxonomy.id, issues, "TAXONOMY_ID_DRIFT", path, "name must equal id");
		expect(
			STABLE_SNAKE_ID_PATTERN.test(taxonomy.id),
			issues,
			"TAXONOMY_ID_UNSTABLE",
			`${path}.id`,
			"taxonomy id must be lowercase snake_case",
		);
		const doc = getDoc(taxonomy.file, `${path}.file`);
		const seedTaxonomy = seedData.taxonomies.get(taxonomy.id);
		if (!isRecord(doc) || !isRecord(doc.seed)) continue;
		expectEqual(doc.id, taxonomy.id, issues, "TAXONOMY_FILE_ID_DRIFT", `${taxonomy.file}.id`, "must match manifest id");
		expectEqual(doc.optional, taxonomy.optional, issues, "TAXONOMY_OPTIONAL_DRIFT", `${taxonomy.file}.optional`, "must match manifest optional flag");
		expectEqual(doc.seed, seedTaxonomy, issues, "SEED_TAXONOMY_DRIFT", `${taxonomy.file}.seed`, "must exactly match seed.fragment.json taxonomy");
		expectEqual(seedTaxonomy?.name, taxonomy.name, issues, "TAXONOMY_NAME_DRIFT", `seed.fragment.json.taxonomies.${taxonomy.id}.name`, "must match manifest name");
		expectEqual(seedTaxonomy?.label, taxonomy.label, issues, "TAXONOMY_LABEL_DRIFT", `seed.fragment.json.taxonomies.${taxonomy.id}.label`, "must match manifest label");
		expectEqual(seedTaxonomy?.hierarchical, taxonomy.hierarchical, issues, "TAXONOMY_HIERARCHY_DRIFT", `seed.fragment.json.taxonomies.${taxonomy.id}.hierarchical`, "must match manifest hierarchical flag");
		expectEqual(seedTaxonomy?.collections, taxonomy.collections, issues, "TAXONOMY_COLLECTION_DRIFT", `seed.fragment.json.taxonomies.${taxonomy.id}.collections`, "must match manifest collections");
		expectEqual(seedTaxonomy?.locale, taxonomy.defaultLocale, issues, "TAXONOMY_LOCALE_DRIFT", `seed.fragment.json.taxonomies.${taxonomy.id}.locale`, "must match manifest defaultLocale");
		expectEqual(seedTaxonomy?.terms?.length, taxonomy.termCount, issues, "TAXONOMY_TERM_COUNT_DRIFT", path, "termCount must match seed fragment");
		expectEqual(
			resolveJsonPointer(seedData.root, taxonomy.seedFragmentRef),
			seedTaxonomy,
			issues,
			"SEED_FRAGMENT_REF_INVALID",
			`${path}.seedFragmentRef`,
			"must resolve to the matching taxonomy in seed.fragment.json",
		);
		for (const collectionSlug of taxonomy.collections ?? []) {
			expect(
				seedData.collections.has(collectionSlug),
				issues,
				"TAXONOMY_COLLECTION_MISSING",
				path,
				`taxonomy collection "${collectionSlug}" does not exist`,
			);
		}
	}
	expectUnique(ids, issues, "DUPLICATE_TAXONOMY_ID", "pack.json.taxonomies", "taxonomy id");
	expectEqual(
		[...ids].sort(),
		[...EXPECTED_TAXONOMY_IDS].sort(),
		issues,
		"TAXONOMY_MANIFEST_SET_MISMATCH",
		"pack.json.taxonomies",
		`expected exactly: ${EXPECTED_TAXONOMY_IDS.join(", ")}`,
	);

	for (const collection of seedData.collections.values()) {
		const declared = Array.isArray(collection.taxonomies) ? collection.taxonomies : [];
		for (const taxonomyName of declared) {
			const taxonomy = seedData.taxonomies.get(taxonomyName);
			expect(
				Boolean(taxonomy),
				issues,
				"COLLECTION_TAXONOMY_UNKNOWN",
				`seed.fragment.json.collections.${collection.slug}.taxonomies`,
				`taxonomy "${taxonomyName}" is not declared`,
			);
			if (taxonomy) {
				expect(
					taxonomy.collections?.includes(collection.slug),
					issues,
					"TAXONOMY_COLLECTION_ASYMMETRY",
					`seed.fragment.json.taxonomies.${taxonomyName}.collections`,
					`must include collection "${collection.slug}"`,
				);
			}
		}
	}
}

function validateAttributes(pack, getDoc, seedData, issues) {
	const attributes = Array.isArray(pack.attributes) ? pack.attributes : [];
	const ids = [];
	const enumDoc = isRecord(pack.dictionaries) ? getDoc(pack.dictionaries.enums, "pack.json.dictionaries.enums") : null;
	const unitsDoc = isRecord(pack.dictionaries) ? getDoc(pack.dictionaries.units, "pack.json.dictionaries.units") : null;
	const enumCodes = new Map(
		(Array.isArray(enumDoc?.enums) ? enumDoc.enums : []).map((entry) => [
			entry?.id,
			Array.isArray(entry?.options) ? entry.options.map((option) => option?.code) : [],
		]),
	);
	const unitIds = new Set(
		(Array.isArray(unitsDoc?.units) ? unitsDoc.units : []).map((entry) => entry?.id),
	);
	for (const [index, attribute] of attributes.entries()) {
		const path = `pack.json.attributes[${index}]`;
		if (!isRecord(attribute) || typeof attribute.id !== "string") {
			addError(issues, "ATTRIBUTE_INVALID", path, "attribute must be an object with id");
			continue;
		}
		ids.push(attribute.id);
		expect(
			STABLE_ID_PATTERN.test(attribute.id),
			issues,
			"ATTRIBUTE_ID_UNSTABLE",
			`${path}.id`,
			"attribute id must be lowercase kebab-case",
		);
		const doc = getDoc(attribute.file, `${path}.file`);
		const docAttribute = Array.isArray(doc?.attributes)
			? doc.attributes.find((entry) => entry?.id === attribute.id)
			: null;
		if (!docAttribute) {
			addError(issues, "ATTRIBUTE_FILE_REF_MISSING", `${attribute.file}`, `attribute "${attribute.id}" is not defined in its referenced file`);
			continue;
		}
		for (const key of [
			"label",
			"dataType",
			"unit",
			"enumDictionary",
			"filterable",
			"comparable",
			"public",
			"appliesTo",
		]) {
			expectEqual(docAttribute[key], attribute[key], issues, "ATTRIBUTE_MANIFEST_DRIFT", `${path}.${key}`, `must match ${attribute.file}`);
		}
		expect(
			ALLOWED_PUBLIC_ATTRIBUTE_STATES.has(attribute.public),
			issues,
			"ATTRIBUTE_PUBLIC_STATE_INVALID",
			`${path}.public`,
			"public must be public, conditional, or internal",
		);
		if (attribute.filterable) {
			expect(
				SCALAR_ATTRIBUTE_TYPES.has(attribute.dataType),
				issues,
				"NON_SCALAR_ATTRIBUTE_FILTERABLE",
				path,
				"only scalar attributes may be filterable",
			);
			expect(
				attribute.public !== "internal",
				issues,
				"INTERNAL_ATTRIBUTE_FILTERABLE",
				path,
				"internal attributes must not be publicly filterable",
			);
		}
		if (["multi-enum", "range"].includes(attribute.dataType) && attribute.dataType === "multi-enum") {
			expect(
				attribute.filterable === false && attribute.comparable === false,
				issues,
				"MULTI_ENUM_FILTERABLE",
				path,
				"multi-enum attributes must not be filterable or comparable",
			);
		}
		expect(
			attribute.appliesTo.every((collection) => seedData.collections.has(collection)),
			issues,
			"ATTRIBUTE_COLLECTION_UNKNOWN",
			`${path}.appliesTo`,
			"all appliesTo entries must reference known collections",
		);
		if (attribute.unit !== null) {
			expect(
				unitIds.has(attribute.unit),
				issues,
				"ATTRIBUTE_UNIT_UNKNOWN",
				`${path}.unit`,
				`unit "${attribute.unit}" is not declared in dictionaries/units.json`,
			);
		}
		if (attribute.enumDictionary !== null) {
			expect(
				enumCodes.has(attribute.enumDictionary),
				issues,
				"ATTRIBUTE_ENUM_UNKNOWN",
				`${path}.enumDictionary`,
				`enum dictionary "${attribute.enumDictionary}" is not declared`,
			);
			expectEqual(
				docAttribute.enumValues,
				enumCodes.get(attribute.enumDictionary),
				issues,
				"ATTRIBUTE_ENUM_VALUES_DRIFT",
				`${attribute.file}.attributes.${attribute.id}.enumValues`,
				"must match controlled enum dictionary option codes",
			);
		}
		const storage = docAttribute.storage;
		if (isRecord(storage) && Array.isArray(storage.fields)) {
			for (const binding of storage.fields) {
				const seedCollection = seedData.collections.get(binding?.collection);
				const field = seedCollection?.fields?.find((entry) => entry.slug === binding?.field);
				expect(
					Boolean(field),
					issues,
					"ATTRIBUTE_STORAGE_FIELD_MISSING",
					`${attribute.file}.attributes.${attribute.id}.storage`,
					`storage target ${binding?.collection}.${binding?.field} does not exist`,
				);
				if (!field) continue;
				expectEqual(binding.fieldType, field.type, issues, "ATTRIBUTE_STORAGE_TYPE_DRIFT", `${attribute.file}.attributes.${attribute.id}.storage`, `fieldType must match ${binding.collection}.${binding.field}`);
				expectEqual(Boolean(binding.indexed), Boolean(field.indexed), issues, "ATTRIBUTE_STORAGE_INDEX_DRIFT", `${attribute.file}.attributes.${attribute.id}.storage`, `indexed must match ${binding.collection}.${binding.field}`);
				expect(
					attribute.appliesTo.includes(binding.collection),
					issues,
					"ATTRIBUTE_STORAGE_COLLECTION_NOT_APPLIED",
					`${attribute.file}.attributes.${attribute.id}.storage`,
					`binding collection "${binding.collection}" must be listed in appliesTo`,
				);
			}
		}
	}
	expectUnique(ids, issues, "DUPLICATE_ATTRIBUTE_ID", "pack.json.attributes", "attribute id");
}

function validateModules(pack, getDoc, seedData, issues) {
	const modules = Array.isArray(pack.modules) ? pack.modules : [];
	const publicCenters = new Set(PUBLIC_COLLECTION_IDS);
	const moduleDocs = new Map();
	const ids = [];
	if (modules.length !== EXPECTED_MODULES.length) {
		addError(issues, "MODULE_COUNT_MISMATCH", "pack.json.modules", `expected ${EXPECTED_MODULES.length} modules, found ${modules.length}`);
	}
	for (const [index, module] of modules.entries()) {
		const path = `pack.json.modules[${index}]`;
		if (!isRecord(module) || typeof module.id !== "string") {
			addError(issues, "MODULE_INVALID", path, "module must be an object with id");
			continue;
		}
		ids.push(module.id);
		const expected = EXPECTED_MODULES[index];
		if (!expected) {
			addError(issues, "MODULE_UNEXPECTED", path, `unexpected module "${module.id}"`);
		} else {
			expectEqual(module.code, expected.code, issues, "MODULE_DEMO_CODE_DRIFT", `${path}.code`, `expected ${expected.code}`);
			expectEqual(module.id, expected.id, issues, "MODULE_DEMO_ID_DRIFT", `${path}.id`, `expected ${expected.id}`);
			expectEqual(module.type, expected.type, issues, "MODULE_DEMO_TYPE_DRIFT", `${path}.type`, `expected ${expected.type}`);
			expectEqual(module.defaultEnabled, expected.defaultEnabled, issues, "MODULE_DEMO_DEFAULT_DRIFT", `${path}.defaultEnabled`, `expected ${expected.defaultEnabled}`);
		}
		expect(
			STABLE_ID_PATTERN.test(module.id) && !LEGACY_MODULE_KEYS.includes(module.id),
			issues,
			"LEGACY_MODULE_KEY_AS_ID",
			`${path}.id`,
			"module id must be a formal DEMO module key",
		);
		expect(
			ALLOWED_MODULE_TYPES.has(module.type),
			issues,
			"MODULE_TYPE_INVALID",
			`${path}.type`,
			"module type must be core, conditional, or optional",
		);
		expectString(module.name, issues, "MODULE_NAME_MISSING", `${path}.name`);
		expectEqual(module.offBehavior, "hide-entry-preserve-data", issues, "MODULE_OFF_BEHAVIOR_INVALID", `${path}.offBehavior`, "must hide public entries while preserving data");
		for (const collectionSlug of [...(module.requiredCollections ?? []), ...(module.contentCenters ?? [])]) {
			expect(
				seedData.collections.has(collectionSlug),
				issues,
				"MODULE_COLLECTION_UNKNOWN",
				path,
				`module references unknown collection "${collectionSlug}"`,
			);
		}
		for (const center of module.contentCenters ?? []) {
			expect(
				publicCenters.has(center),
				issues,
				"PROJECT_MODULE_CENTER_FORBIDDEN",
				`${path}.contentCenters`,
				"modules must not expose the internal projects collection as a content center",
			);
		}
		const doc = getDoc(module.file, `${path}.file`);
		if (!isRecord(doc)) continue;
		moduleDocs.set(module.id, doc);
		for (const key of [
			"code",
			"id",
			"name",
			"type",
			"requiredCollections",
			"contentCenters",
			"dependencies",
			"defaultEnabled",
			"offBehavior",
		]) {
			expectEqual(doc[key], module[key], issues, "MODULE_FILE_DRIFT", `${module.file}.${key}`, "must match pack.json");
		}
		const state = doc.defaultState;
		expect(
			isRecord(state) &&
				state.supported === true &&
				state.enabled === module.defaultEnabled &&
				state.capabilityVerified === false &&
				state.publicClaimAllowed === false,
			issues,
			"MODULE_DEFAULT_STATE_INVALID",
			`${module.file}.defaultState`,
			"DEMO defaults require supported=true, enabled=defaultEnabled, capabilityVerified=false, publicClaimAllowed=false",
		);
		const expectedCapability =
			module.type === "core" ? "before-public-claim" : "before-enable";
		expectEqual(
			doc.enablementPolicy?.capabilityVerification,
			expectedCapability,
			issues,
			"MODULE_CAPABILITY_POLICY_INVALID",
			`${module.file}.enablementPolicy.capabilityVerification`,
			`must be ${expectedCapability}`,
		);
		expect(
			ALLOWED_CAPABILITY_POLICIES.has(doc.enablementPolicy?.capabilityVerification),
			issues,
			"CAPABILITY_POLICY_UNKNOWN",
			`${module.file}.enablementPolicy.capabilityVerification`,
			"unknown capability verification policy",
		);
		expectString(doc.boundary, issues, "MODULE_BOUNDARY_MISSING", `${module.file}.boundary`);
	}
	expectUnique(ids, issues, "DUPLICATE_MODULE_ID", "pack.json.modules", "module id");
	expectEqual(
		ids,
		[...FORMAL_MODULE_IDS],
		issues,
		"DEMO_MODULE_ORDER_OR_SET_MISMATCH",
		"pack.json.modules",
		"modules must be exactly P01..P10 with the ten DEMO formal keys in order",
	);

	const moduleById = new Map(modules.filter(isRecord).map((module) => [module.id, module]));
	for (const module of moduleById.values()) {
		const dependencies = Array.isArray(module.dependencies) ? module.dependencies : [];
		expectUnique(dependencies, issues, "DUPLICATE_MODULE_DEPENDENCY", `pack.json.modules.${module.id}.dependencies`, "dependency");
		for (const dependency of dependencies) {
			expect(
				moduleById.has(dependency) && !LEGACY_MODULE_KEYS.includes(dependency),
				issues,
				"MODULE_DEPENDENCY_UNKNOWN",
				`pack.json.modules.${module.id}.dependencies`,
				`dependency "${dependency}" must be a formal module id`,
			);
			if (dependency === module.id) {
				addError(issues, "MODULE_SELF_DEPENDENCY", `pack.json.modules.${module.id}.dependencies`, "module cannot depend on itself");
			}
			const target = moduleById.get(dependency);
			if (module.defaultEnabled && target && target.defaultEnabled === false) {
				addError(
					issues,
					"MODULE_ENABLED_DEPENDENCY_DISABLED",
					`pack.json.modules.${module.id}.dependencies`,
					`default-enabled module cannot depend on default-disabled "${dependency}"`,
				);
			}
		}
	}
	const visiting = new Set();
	const visited = new Set();
	function detectCycle(id) {
		if (visiting.has(id)) {
			addError(issues, "MODULE_DEPENDENCY_CYCLE", `pack.json.modules.${id}.dependencies`, "module dependency cycle detected");
			return;
		}
		if (visited.has(id)) return;
		visiting.add(id);
		for (const dependency of moduleById.get(id)?.dependencies ?? []) {
			if (moduleById.has(dependency)) detectCycle(dependency);
		}
		visiting.delete(id);
		visited.add(id);
	}
	for (const id of moduleById.keys()) detectCycle(id);

	const enums = isRecord(pack.dictionaries)
		? getDoc(pack.dictionaries.enums, "pack.json.dictionaries.enums")
		: null;
	const primaryEnum = enums?.enums?.find((entry) => entry?.id === "primary_module");
	expectEqual(
		primaryEnum?.options?.map((option) => option?.code),
		["general", ...FORMAL_MODULE_IDS],
		issues,
		"DEMO_MODULE_ENUM_MISMATCH",
		"dictionaries/enums.json.primary_module.options",
		"primary_module enum must contain general plus formal DEMO keys only",
	);
	return { moduleDocs };
}

function validateContentCenters(pack, getDoc, seedData, modules, issues) {
	const centers = Array.isArray(pack.contentCenters) ? pack.contentCenters : [];
	const byId = new Map();
	const ids = [];
	const moduleById = new Map((pack.modules ?? []).map((module) => [module?.id, module]));
	for (const [index, center] of centers.entries()) {
		const path = `pack.json.contentCenters[${index}]`;
		if (!isRecord(center) || typeof center.id !== "string") {
			addError(issues, "CONTENT_CENTER_INVALID", path, "content center must be an object with id");
			continue;
		}
		ids.push(center.id);
		if (!expectString(center.collection, issues, "CONTENT_CENTER_COLLECTION_INVALID", `${path}.collection`)) {
			continue;
		}
		expectEqual(center.id, center.collection, issues, "CONTENT_CENTER_ID_DRIFT", path, "center id must equal collection");
		expect(
			PUBLIC_COLLECTION_IDS.includes(center.collection),
			issues,
			"CONTENT_CENTER_NOT_PUBLIC",
			`${path}.collection`,
			"content centers are only allowed for the five public collections",
		);
		const seedCollection = seedData.collections.get(center.collection);
		if (!seedCollection) {
			addError(issues, "CONTENT_CENTER_COLLECTION_MISSING", path, `collection "${center.collection}" does not exist`);
			continue;
		}
		const doc = getDoc(center.file, `${path}.file`);
		if (!isRecord(doc)) continue;
		byId.set(center.id, { manifest: center, doc });
		for (const key of [
			"id",
			"collection",
			"route",
			"listRoute",
			"detailRoute",
			"listTemplate",
			"detailTemplate",
			"taxonomies",
			"filterFields",
			"locales",
			"indexable",
		]) {
			expectEqual(doc[key], center[key], issues, "CONTENT_CENTER_MANIFEST_DRIFT", `${center.file}.${key}`, "must match pack.json");
		}
		expectEqual(center.route, `/${center.id}`, issues, "CONTENT_CENTER_ROUTE_INVALID", `${path}.route`, `expected /${center.id}`);
		expectEqual(center.listRoute, `/${center.id}/`, issues, "CONTENT_CENTER_LIST_ROUTE_INVALID", `${path}.listRoute`, `expected /${center.id}/`);
		expectEqual(center.detailRoute, `/${center.id}/[slug]`, issues, "CONTENT_CENTER_DETAIL_ROUTE_INVALID", `${path}.detailRoute`, `expected /${center.id}/[slug]`);
		expectEqual(doc.publicOnly, true, issues, "CONTENT_CENTER_NOT_PUBLIC_ONLY", `${center.file}.publicOnly`, "must be true");
		expectEqual(doc.publishedOnly, true, issues, "CONTENT_CENTER_NOT_PUBLISHED_ONLY", `${center.file}.publishedOnly`, "must be true");
		expectEqual(doc.publicDataOnly, true, issues, "CONTENT_CENTER_PUBLIC_DATA_FLAG", `${center.file}.publicDataOnly`, "must be true");
		expectString(doc.publishGate, issues, "CONTENT_CENTER_PUBLISH_GATE_MISSING", `${center.file}.publishGate`);
		expectEqual(
			[...(center.locales ?? [])].sort(),
			[...(pack.locales ?? [])].sort(),
			issues,
			"CONTENT_CENTER_LOCALES_MISMATCH",
			`${path}.locales`,
			"must support every pack locale",
		);
		expect(center.locales?.includes(pack.defaultLocale), issues, "CONTENT_CENTER_DEFAULT_LOCALE_MISSING", `${path}.locales`, "must include defaultLocale");
		expectEqual(
			doc.taxonomies,
			seedData.collectionTaxonomies.get(center.collection),
			issues,
			"CONTENT_CENTER_TAXONOMY_DRIFT",
			`${center.file}.taxonomies`,
			"must match collection taxonomies",
		);

		const fields = Array.isArray(seedCollection.fields) ? seedCollection.fields : [];
		const fieldBySlug = new Map(fields.map((field) => [field.slug, field]));
		const filterFields = Array.isArray(center.filterFields) ? center.filterFields : [];
		expectUnique(filterFields, issues, "DUPLICATE_FILTER_FIELD", `${path}.filterFields`, "filter field");
		for (const filterField of filterFields) {
			const field = fieldBySlug.get(filterField);
			expect(Boolean(field), issues, "FILTER_FIELD_MISSING", `${path}.filterFields`, `field "${filterField}" does not exist on ${center.collection}`);
			expect(
				!FORBIDDEN_FILTER_NAMES.has(filterField) && !FORBIDDEN_FILTER_PATTERN.test(filterField),
				issues,
				"PRIVATE_FILTER_FIELD_FORBIDDEN",
				`${path}.filterFields`,
				`private/internal field "${filterField}" must not be exposed as a public filter`,
			);
			if (field) {
				expectEqual(field.indexed, true, issues, "FILTER_FIELD_NOT_INDEXED", `${path}.filterFields`, `field "${filterField}" must be indexed`);
				expect(
					SCALAR_QUERY_FIELD_TYPES.has(field.type),
					issues,
					"NON_SCALAR_FILTER_FIELD",
					`${path}.filterFields`,
					`field "${filterField}" has non-scalar type "${field.type}"`,
				);
			}
		}
		const expectedFilterFields = fields
			.filter(
				(field) =>
					field?.indexed === true &&
					SCALAR_QUERY_FIELD_TYPES.has(field.type) &&
					field.slug !== "public_claim_status",
			)
			.map((field) => field.slug);
		expectEqual(
			[...filterFields].sort(),
			[...expectedFilterFields].sort(),
			issues,
			"PUBLIC_FILTER_SCOPE_DRIFT",
			`${path}.filterFields`,
			"public scalar filter scope must equal indexed scalar fields excluding forced public_claim_status gate",
		);
		const excludedFilterFields = Array.isArray(doc.excludedFilterFields)
			? doc.excludedFilterFields
			: [];
		for (const excluded of excludedFilterFields) {
			expect(
				fieldBySlug.has(excluded),
				issues,
				"EXCLUDED_FILTER_FIELD_UNKNOWN",
				`${center.file}.excludedFilterFields`,
				`excluded field "${excluded}" does not exist`,
			);
			expect(
				!filterFields.includes(excluded),
				issues,
				"EXCLUDED_FILTER_FIELD_EXPOSED",
				`${center.file}.excludedFilterFields`,
				`"${excluded}" is both excluded and exposed`,
			);
		}
		for (const neverExpose of doc.neverExpose ?? []) {
			expect(
				!filterFields.includes(neverExpose),
				issues,
				"NEVER_EXPOSE_FILTERED",
				`${center.file}.neverExpose`,
				`neverExpose field "${neverExpose}" must not be a public filter`,
			);
		}

		const taxonomyRoutes = Array.isArray(doc.taxonomyRoutes) ? doc.taxonomyRoutes : [];
		const routedTaxonomies = taxonomyRoutes.map((route) => route?.taxonomy);
		expectUnique(routedTaxonomies, issues, "DUPLICATE_TAXONOMY_ROUTE", `${center.file}.taxonomyRoutes`, "taxonomy route");
		expectEqual(
			[...routedTaxonomies].sort(),
			[...(doc.taxonomies ?? [])].sort(),
			issues,
			"CONTENT_CENTER_TAXONOMY_ROUTE_MISMATCH",
			`${center.file}.taxonomyRoutes`,
			"taxonomyRoutes must cover each collection taxonomy exactly once",
		);
		for (const [taxIndex, taxonomyRoute] of taxonomyRoutes.entries()) {
			const taxonomyPath = `${center.file}.taxonomyRoutes[${taxIndex}]`;
			expect(
				doc.taxonomies?.includes(taxonomyRoute?.taxonomy),
				issues,
				"TAXONOMY_ROUTE_UNKNOWN",
				taxonomyPath,
				"route taxonomy must be declared by the content center",
			);
			expect(
				taxonomyRoute?.indexable === false || taxonomyRoute?.indexable === "by-audit",
				issues,
				"TAXONOMY_ROUTE_INDEXABLE_INVALID",
				`${taxonomyPath}.indexable`,
				"indexable must be false or by-audit",
			);
			expect(
				typeof taxonomyRoute?.noindexByDefault === "boolean",
				issues,
				"TAXONOMY_ROUTE_NOINDEX_INVALID",
				`${taxonomyPath}.noindexByDefault`,
				"must be a boolean",
			);
		}

		const declaredModules = Array.isArray(doc.moduleIds) ? doc.moduleIds : [];
		expectUnique(declaredModules, issues, "DUPLICATE_CENTER_MODULE", `${center.file}.moduleIds`, "module id");
		for (const moduleId of declaredModules) {
			expect(
				moduleById.has(moduleId) && !LEGACY_MODULE_KEYS.includes(moduleId),
				issues,
				"CENTER_MODULE_UNKNOWN",
				`${center.file}.moduleIds`,
				`"${moduleId}" is not a formal DEMO module key`,
			);
		}
		for (const module of moduleById.values()) {
			if (module?.contentCenters?.includes(center.id)) {
				expect(
					declaredModules.includes(module.id),
					issues,
					"CENTER_MODULE_MISSING",
					`${center.file}.moduleIds`,
					`must include module "${module.id}" which declares this content center`,
				);
			}
		}
		const pagination = doc.pagination;
		expect(
			isRecord(pagination) &&
				pagination.mode === "cursor" &&
				Number.isInteger(pagination.defaultLimit) &&
				Number.isInteger(pagination.maxLimit) &&
				pagination.defaultLimit > 0 &&
				pagination.maxLimit >= pagination.defaultLimit,
			issues,
			"CONTENT_CENTER_PAGINATION_INVALID",
			`${center.file}.pagination`,
			"must declare cursor pagination with positive defaultLimit <= maxLimit",
		);
	}
	expectUnique(ids, issues, "DUPLICATE_CONTENT_CENTER_ID", "pack.json.contentCenters", "content center id");
	expectEqual(
		[...ids].sort(),
		[...PUBLIC_COLLECTION_IDS].sort(),
		issues,
		"CONTENT_CENTER_SET_MISMATCH",
		"pack.json.contentCenters",
		"content centers must exist exactly for the five public collections",
	);
	return byId;
}

function validateRelations(pack, getDoc, seedData, issues) {
	const relations = Array.isArray(pack.relations) ? pack.relations : [];
	const slugs = [];
	const relationBySlug = new Map();
	for (const [index, relation] of relations.entries()) {
		const path = `pack.json.relations[${index}]`;
		if (!isRecord(relation) || typeof relation.slug !== "string") {
			addError(issues, "RELATION_MANIFEST_INVALID", path, "relation must be an object with slug");
			continue;
		}
		slugs.push(relation.slug);
		relationBySlug.set(relation.slug, relation);
		expect(
			STABLE_SNAKE_ID_PATTERN.test(relation.slug),
			issues,
			"RELATION_SLUG_UNSTABLE",
			`${path}.slug`,
			"relation slug must be lowercase snake_case",
		);
		const parent = seedData.collections.get(relation.parentCollection);
		const child = seedData.collections.get(relation.childCollection);
		expect(Boolean(parent), issues, "RELATION_PARENT_MISSING", path, `parent collection "${relation.parentCollection}" does not exist`);
		expect(Boolean(child), issues, "RELATION_CHILD_MISSING", path, `child collection "${relation.childCollection}" does not exist`);
		if (!parent || !child) continue;
		const parentField = parent.fields?.find((field) => field.slug === relation.fieldOnParent);
		expect(
			parentField?.type === "reference" &&
				parentField.validation?.relation === relation.slug &&
				parentField.validation?.relationSide === "parent",
			issues,
			"RELATION_PARENT_FIELD_INVALID",
			`${path}.fieldOnParent`,
			"parent relation field must exist as a reference bound to this relation on the parent side",
		);
		if (relation.fieldOnChild !== null) {
			const childField = child.fields?.find((field) => field.slug === relation.fieldOnChild);
			expect(
				childField?.type === "reference" &&
					childField.validation?.relation === relation.slug &&
					childField.validation?.relationSide === "child",
				issues,
				"RELATION_CHILD_FIELD_INVALID",
				`${path}.fieldOnChild`,
				"child relation field must exist as a reference bound to this relation on the child side",
			);
		}
		expect(
			relation.cardinality?.maxChildrenPerParent === null ||
				(Number.isInteger(relation.cardinality?.maxChildrenPerParent) && relation.cardinality.maxChildrenPerParent > 0),
			issues,
			"RELATION_CARDINALITY_INVALID",
			`${path}.cardinality.maxChildrenPerParent`,
			"must be null or a positive integer",
		);
		expect(
			relation.cardinality?.maxParentsPerChild === null ||
				(Number.isInteger(relation.cardinality?.maxParentsPerChild) && relation.cardinality.maxParentsPerChild > 0),
			issues,
			"RELATION_CARDINALITY_INVALID",
			`${path}.cardinality.maxParentsPerChild`,
			"must be null or a positive integer",
		);
		expectEqual(relation.direction, "parent-to-child", issues, "RELATION_DIRECTION_UNSUPPORTED", `${path}.direction`, "must be parent-to-child");
		expectEqual(relation.publishedTargetsOnly, true, issues, "RELATION_TARGET_POLICY_INVALID", `${path}.publishedTargetsOnly`, "must be true");
		expectEqual(relation.draftTargetBehavior, "omit", issues, "RELATION_DRAFT_POLICY_INVALID", `${path}.draftTargetBehavior`, "must be omit");
		expect(
			typeof relation.public === "boolean",
			issues,
			"RELATION_PUBLIC_FLAG_INVALID",
			`${path}.public`,
			"must be an explicit boolean",
		);
		const touchesProject =
			relation.parentCollection === "projects" || relation.childCollection === "projects";
		if (touchesProject) {
			expectEqual(relation.public, false, issues, "PROJECT_RELATION_PUBLIC", `${path}.public`, "any relation touching projects must never be public");
			expectEqual(relation.publicResolution, "never", issues, "PROJECT_RELATION_RESOLUTION", `${path}.publicResolution`, "must be never");
		} else if (relation.public === true) {
			expectEqual(relation.publicResolution, "published-targets-only", issues, "RELATION_RESOLUTION_INVALID", `${path}.publicResolution`, "public relations must resolve published targets only");
		} else if (relation.public === false) {
			expectEqual(relation.publicResolution, "never", issues, "RELATION_RESOLUTION_INVALID", `${path}.publicResolution`, "non-public relations must resolve never");
		}
		const seedRelation = seedData.relationBySlug.get(relation.slug);
		expect(Boolean(seedRelation), issues, "SEED_RELATION_MISSING", "seed.fragment.json.relations", `relation "${relation.slug}" is missing`);
		if (seedRelation) {
			expectEqual(seedRelation.parentCollection, relation.parentCollection, issues, "SEED_RELATION_DRIFT", `seed.fragment.json.relations.${relation.slug}`, "parentCollection drift");
			expectEqual(seedRelation.childCollection, relation.childCollection, issues, "SEED_RELATION_DRIFT", `seed.fragment.json.relations.${relation.slug}`, "childCollection drift");
			expectEqual(seedRelation.maxChildrenPerParent, relation.cardinality?.maxChildrenPerParent, issues, "SEED_RELATION_CARDINALITY_DRIFT", `seed.fragment.json.relations.${relation.slug}`, "maxChildrenPerParent drift");
			expectEqual(seedRelation.maxParentsPerChild, relation.cardinality?.maxParentsPerChild, issues, "SEED_RELATION_CARDINALITY_DRIFT", `seed.fragment.json.relations.${relation.slug}`, "maxParentsPerChild drift");
		}
	}
	expectUnique(slugs, issues, "DUPLICATE_RELATION_SLUG", "pack.json.relations", "relation slug");
	expectEqual(
		[...slugs].sort(),
		[...seedData.relationBySlug.keys()].sort(),
		issues,
		"RELATION_SET_MISMATCH",
		"pack.json.relations",
		"manifest relations must exactly match seed fragment relations",
	);
	expect(relationBySlug.has("project_cases"), issues, "PROJECT_RELATION_MISSING", "pack.json.relations", "project_cases relation is required");
	return relationBySlug;
}

function validateMappings(pack, getDoc, centers, relations, issues) {
	const mappings = Array.isArray(pack.mappings) ? pack.mappings : [];
	for (const [index, mapping] of mappings.entries()) {
		if (
			!isRecord(mapping) ||
			!expectString(mapping.file, issues, "MAPPING_FILE_MISSING", `pack.json.mappings[${index}].file`)
		) {
			continue;
		}
		getDoc(mapping.file, `pack.json.mappings[${index}].file`);
	}
	const routesDoc = getDoc("mappings/routes.json", "pack.json.mappings");
	if (isRecord(routesDoc)) {
		const policy = validateRoutePolicy(routesDoc, issues);
		const mappedRoutes = Array.isArray(routesDoc.contentCenterRoutes)
			? routesDoc.contentCenterRoutes
			: [];
		expectEqual(
			mappedRoutes.length,
			centers.size,
			issues,
			"ROUTE_MAPPING_CENTER_COUNT_MISMATCH",
			"mappings/routes.json.contentCenterRoutes",
			"must contain exactly one entry per public content center",
		);
		for (const [centerId, center] of centers) {
			const mapping = mappedRoutes.find((entry) => entry?.center === centerId);
			if (!mapping) {
				addError(issues, "ROUTE_MAPPING_CENTER_MISSING", "mappings/routes.json.contentCenterRoutes", `missing route mapping for "${centerId}"`);
				continue;
			}
			expectEqual(mapping.collection, center.doc.collection, issues, "ROUTE_MAPPING_COLLECTION_DRIFT", `mappings/routes.json.contentCenterRoutes.${centerId}`, "collection drift");
			expectEqual(mapping.list, center.doc.listRoute, issues, "ROUTE_MAPPING_LIST_DRIFT", `mappings/routes.json.contentCenterRoutes.${centerId}.list`, "list route drift");
			expectEqual(mapping.detail, center.doc.detailRoute, issues, "ROUTE_MAPPING_DETAIL_DRIFT", `mappings/routes.json.contentCenterRoutes.${centerId}.detail`, "detail route drift");
			const expectedTaxonomyRoutes = (center.doc.taxonomyRoutes ?? []).map((entry) => ({
				taxonomy: entry.taxonomy,
				list: entry.listRoute,
				indexable: entry.indexable,
				noindexByDefault: entry.noindexByDefault,
			}));
			expectEqual(
				mapping.taxonomyRoutes,
				expectedTaxonomyRoutes,
				issues,
				"ROUTE_MAPPING_TAXONOMY_DRIFT",
				`mappings/routes.json.contentCenterRoutes.${centerId}.taxonomyRoutes`,
				"taxonomy routes must exactly match content-centers/*.json",
			);
		}
		const centerDocs = [...centers.values()].map((entry) => entry.doc);
		const routeEntries = buildContentRouteEntries(centerDocs);
		validateGeneratedRoutes(routeEntries, policy.reserved, issues);
	}

	const components = getDoc("mappings/components.json", "pack.json.mappings");
	if (isRecord(components)) {
		const entityMappings = Array.isArray(components.entityMappings)
			? components.entityMappings
			: [];
		expectEqual(
			entityMappings.map((entry) => entry?.collection).sort(),
			[...PUBLIC_COLLECTION_IDS].sort(),
			issues,
			"COMPONENT_MAPPING_SET_MISMATCH",
			"mappings/components.json.entityMappings",
			"must map exactly the five public collections",
		);
		for (const [centerId, center] of centers) {
			const mapping = entityMappings.find((entry) => entry?.collection === centerId);
			expectEqual(mapping?.center, centerId, issues, "COMPONENT_MAPPING_CENTER_DRIFT", `mappings/components.json.entityMappings.${centerId}`, "center must match collection");
			expectEqual(
				mapping?.templates,
				{ list: center.doc.listTemplate, detail: center.doc.detailTemplate },
				issues,
				"COMPONENT_MAPPING_TEMPLATE_DRIFT",
				`mappings/components.json.entityMappings.${centerId}.templates`,
				"templates must match content center definitions",
			);
			for (const template of [center.doc.listTemplate, center.doc.detailTemplate]) {
				expect(
					isRecord(components.templates?.[template]),
					issues,
					"GENERIC_TEMPLATE_MISSING",
					"mappings/components.json.templates",
					`template "${template}" must be declared`,
				);
			}
		}
		const internalProjects = (components.internalCollections ?? []).find(
			(entry) => entry?.collection === "projects",
		);
		expect(Boolean(internalProjects), issues, "PROJECT_COMPONENT_MAPPING_MISSING", "mappings/components.json.internalCollections", "projects must be explicitly internal");
		if (internalProjects) {
			expectEqual(internalProjects.publicComponent, null, issues, "PROJECT_COMPONENT_PUBLIC", "mappings/components.json.internalCollections.projects.publicComponent", "must be null");
			expectEqual(internalProjects.templates, null, issues, "PROJECT_TEMPLATE_PUBLIC", "mappings/components.json.internalCollections.projects.templates", "must be null");
			expectString(internalProjects.reason, issues, "PROJECT_INTERNAL_REASON_MISSING", "mappings/components.json.internalCollections.projects.reason");
		}
		expectEqual(components.moduleVisibility?.selectorField, "primary_module", issues, "MODULE_SELECTOR_DRIFT", "mappings/components.json.moduleVisibility.selectorField", "must be primary_module");
		expectEqual(components.moduleVisibility?.generalFallback, "general", issues, "MODULE_FALLBACK_DRIFT", "mappings/components.json.moduleVisibility.generalFallback", "must be general");
		const expectedPublicRelations = [...relations.values()]
			.filter((relation) => relation.public === true)
			.map((relation) => relation.slug)
			.sort();
		const expectedNonPublicRelations = [...relations.values()]
			.filter((relation) => relation.public === false)
			.map((relation) => relation.slug)
			.sort();
		expectEqual(
			[...(components.relationRendering?.publicRelations ?? [])].sort(),
			expectedPublicRelations,
			issues,
			"PUBLIC_RELATION_MAPPING_MISMATCH",
			"mappings/components.json.relationRendering.publicRelations",
			"must match public relations",
		);
		expectEqual(
			[...(components.relationRendering?.nonPublicRelations ?? [])].sort(),
			expectedNonPublicRelations,
			issues,
			"NON_PUBLIC_RELATION_MAPPING_MISMATCH",
			"mappings/components.json.relationRendering.nonPublicRelations",
			"must match non-public relations",
		);
	}
}

function validateDictionariesAndMigrations(pack, getDoc, seedData, issues) {
	const legacyAliasesDoc = getDoc("migrations/module-key-aliases.json", "migrations/module-key-aliases.json");
	expectEqual(pack.moduleKeyAliases, legacyAliasesDoc?.aliases, issues, "LEGACY_MODULE_ALIAS_DRIFT", "pack.json.moduleKeyAliases", "must match migrations/module-key-aliases.json");
	if (isRecord(legacyAliasesDoc)) {
		expectEqual(legacyAliasesDoc.direction, "legacy-to-formal", issues, "LEGACY_ALIAS_DIRECTION", "migrations/module-key-aliases.json.direction", "must be legacy-to-formal");
		expectEqual(
			[...(legacyAliasesDoc.legacyKeys ?? [])].sort(),
			[...LEGACY_MODULE_KEYS].sort(),
			issues,
			"LEGACY_MODULE_KEYS_DRIFT",
			"migrations/module-key-aliases.json.legacyKeys",
			"must match the three read-only legacy aliases",
		);
		for (const [legacy, formal] of Object.entries(legacyAliasesDoc.aliases ?? {})) {
			expect(
				LEGACY_MODULE_KEYS.includes(legacy) && FORMAL_MODULE_IDS.includes(formal),
				issues,
				"LEGACY_ALIAS_INVALID",
				"migrations/module-key-aliases.json.aliases",
				`invalid alias "${legacy}" -> "${formal}"`,
			);
		}
		expectEqual(
			legacyAliasesDoc.formalKeys,
			["facility", "metal", "display"],
			issues,
			"LEGACY_FORMAL_KEYS_DRIFT",
			"migrations/module-key-aliases.json.formalKeys",
			"must match alias targets",
		);
	}
	for (const migration of pack.migrations ?? []) {
		expectString(migration?.file, issues, "MIGRATION_FILE_MISSING", "pack.json.migrations");
		if (migration?.file) getDoc(migration.file, `pack.json.migrations.${migration.id}`);
	}

	const displayAliases = getDoc(pack.dictionaries?.displayAliases, "pack.json.dictionaries.displayAliases");
	if (isRecord(displayAliases)) {
		for (const key of Object.keys(displayAliases.moduleDisplayAliases ?? {})) {
			expect(
				FORMAL_MODULE_IDS.includes(key) && !LEGACY_MODULE_KEYS.includes(key),
				issues,
				"DISPLAY_ALIAS_FORMAL_KEY_INVALID",
				"dictionaries/display-aliases.json.moduleDisplayAliases",
				`"${key}" must be a formal module id`,
			);
		}
	}

	const tagSynonyms = getDoc(pack.dictionaries?.tagSynonyms, "pack.json.dictionaries.tagSynonyms");
	const tagTaxonomy = seedData.taxonomies.get("tag");
	const tags = new Set((tagTaxonomy?.terms ?? []).map((term) => term.slug));
	if (Array.isArray(tagSynonyms?.canonicalTags)) {
		for (const [index, entry] of tagSynonyms.canonicalTags.entries()) {
			expect(
				tags.has(entry?.slug),
				issues,
				"TAG_SYNONYM_UNKNOWN",
				`dictionaries/tag-synonyms.json.canonicalTags[${index}]`,
				`canonical tag "${entry?.slug}" is not in the initial tag taxonomy`,
			);
		}
	}
}

function validateAssetsAndTemplates(pack, getDoc, issues) {
	const assetIds = [];
	for (const [index, asset] of (pack.assets ?? []).entries()) {
		const path = `pack.json.assets[${index}]`;
		if (!isRecord(asset)) {
			addError(issues, "ASSET_INVALID", path, "asset must be an object");
			continue;
		}
		assetIds.push(asset.id);
		expectString(asset.id, issues, "ASSET_ID_MISSING", `${path}.id`);
		expect(
			typeof asset.version === "string" && SEMVER_PATTERN.test(asset.version),
			issues,
			"ASSET_VERSION_INVALID",
			`${path}.version`,
			"asset version must use SemVer",
		);
		for (const key of ["source", "license", "domain", "upgradePolicy"]) {
			expectString(asset[key], issues, "ASSET_FIELD_MISSING", `${path}.${key}`);
		}
		expect(
			Array.isArray(asset.files) && asset.files.length > 0,
			issues,
			"ASSET_FILES_MISSING",
			`${path}.files`,
			"asset must reference at least one file",
		);
		for (const file of asset.files ?? []) getDoc(file, `${path}.files`);
	}
	expectUnique(assetIds, issues, "DUPLICATE_ASSET_ID", "pack.json.assets", "asset id");

	const templates = pack.templates;
	expect(isRecord(templates), issues, "TEMPLATES_CONFIG_MISSING", "pack.json.templates", "templates config is required");
	if (isRecord(templates)) {
		expectEqual(templates.draftOnly, true, issues, "TEMPLATE_DRAFT_ONLY_REQUIRED", "pack.json.templates.draftOnly", "must be true");
		expectEqual(templates.productionImportByDefault, false, issues, "TEMPLATE_PRODUCTION_IMPORT_FORBIDDEN", "pack.json.templates.productionImportByDefault", "must be false");
		const drafts = getDoc(templates.enterpriseDrafts, "pack.json.templates.enterpriseDrafts");
		if (isRecord(drafts)) {
			expectEqual(
				drafts.targetStatus,
				"draft",
				issues,
				"TEMPLATE_FILE_NOT_DRAFT_ONLY",
				`${templates.enterpriseDrafts}.targetStatus`,
				"must be draft",
			);
			expectEqual(
				drafts.productionImportByDefault,
				false,
				issues,
				"TEMPLATE_PRODUCTION_IMPORT_FORBIDDEN",
				`${templates.enterpriseDrafts}.productionImportByDefault`,
				"must be false",
			);
		}
	}
}

function validateGovernance(pack, getDoc, issues) {
	const governance = pack.governance;
	if (!isRecord(governance)) {
		addError(issues, "GOVERNANCE_CONFIG_MISSING", "pack.json.governance", "governance config is required");
		return;
	}
	const projectsAccess = getDoc(governance.projectsAccess, "pack.json.governance.projectsAccess");
	if (isRecord(projectsAccess)) {
		expectEqual(projectsAccess.collection, "projects", issues, "PROJECT_GOVERNANCE_COLLECTION", "governance/projects-access.json.collection", "must be projects");
		expectEqual(projectsAccess.routable, false, issues, "PROJECT_GOVERNANCE_ROUTABLE", "governance/projects-access.json.routable", "must be false");
		for (const [key, value] of Object.entries(projectsAccess.publicExposure ?? {})) {
			expectEqual(value, false, issues, "PROJECT_PUBLIC_EXPOSURE", `governance/projects-access.json.publicExposure.${key}`, "must be false");
		}
		expectEqual(projectsAccess.serverSidePermission?.required, true, issues, "PROJECT_SERVER_ACL_MISSING", "governance/projects-access.json.serverSidePermission.required", "must be true");
		expectEqual(projectsAccess.serverSidePermission?.denyByDefault, true, issues, "PROJECT_DENY_BY_DEFAULT_MISSING", "governance/projects-access.json.serverSidePermission.denyByDefault", "must be true");
		expectEqual(projectsAccess.privateEvidenceStorage?.required, true, issues, "PROJECT_PRIVATE_STORAGE_POLICY", "governance/projects-access.json.privateEvidenceStorage.required", "must be true");
		expectEqual(projectsAccess.audit?.required, true, issues, "PROJECT_AUDIT_POLICY", "governance/projects-access.json.audit.required", "must be true");
	}
	const publishPolicy = getDoc(governance.publishPolicy, "pack.json.governance.publishPolicy");
	if (isRecord(publishPolicy)) {
		const hookNames = isRecord(publishPolicy.hooks)
			? Object.keys(publishPolicy.hooks)
			: Array.isArray(publishPolicy.hooks)
				? publishPolicy.hooks
				: [];
		for (const hook of ["beforePublish", "beforeSchedule", "beforeUnpublish"]) {
			expect(
				hookNames.includes(hook),
				issues,
				"PUBLISH_HOOK_MISSING",
				"governance/publish-policy.json.hooks",
				`missing ${hook}`,
			);
		}
		for (const hook of ["content:beforePublish", "content:beforeSchedule", "content:beforeUnpublish"]) {
			expect(
				governance.publishHooks?.includes(hook),
				issues,
				"PUBLISH_HOOK_REGISTRATION_MISSING",
				"pack.json.governance.publishHooks",
				`missing ${hook}`,
			);
		}
		expect(
			publishPolicy.demotionOn?.some((item) => String(item).includes("module disabled")),
			issues,
			"MODULE_DISABLE_DEMOTION_MISSING",
			"governance/publish-policy.json.demotionOn",
			"must include module disabled demotion",
		);
	}
	const aiPolicy = getDoc(governance.aiDemoPolicy, "pack.json.governance.aiDemoPolicy");
	if (isRecord(aiPolicy)) {
		expectEqual(aiPolicy.originValues, CONTENT_ORIGIN_VALUES, issues, "AI_DEMO_ORIGINS_DRIFT", "governance/ai-demo-policy.json.originValues", "must match content_origin options");
		for (const ruleId of ["origin.draftOnly", "origin.publishReview", "demo.notFact", "seed.defaultProductionContent"]) {
			expect(
				aiPolicy.rules?.some((rule) => rule?.id === ruleId),
				issues,
				"AI_DEMO_RULE_MISSING",
				"governance/ai-demo-policy.json.rules",
				`missing rule ${ruleId}`,
			);
		}
		expectEqual(aiPolicy.templateInput?.targetStatus, "draft", issues, "TEMPLATE_TARGET_STATUS_INVALID", "governance/ai-demo-policy.json.templateInput.targetStatus", "must be draft");
		expectEqual(aiPolicy.templateInput?.productionImportByDefault, false, issues, "TEMPLATE_PRODUCTION_IMPORT_FORBIDDEN", "governance/ai-demo-policy.json.templateInput.productionImportByDefault", "must be false");
	}
	const casePolicy = getDoc(governance.caseSourcePolicy, "pack.json.governance.caseSourcePolicy");
	if (isRecord(casePolicy)) {
		expectEqual(casePolicy.collection, "cases", issues, "CASE_POLICY_COLLECTION", "governance/case-source-policy.json.collection", "must be cases");
		for (const field of ["project", "evidence_refs", "image_authorization_refs"]) {
			expect(
				casePolicy.publicRendering?.neverExpose?.includes(field),
				issues,
				"CASE_NEVER_EXPOSE_MISSING",
				"governance/case-source-policy.json.publicRendering.neverExpose",
				`must include ${field}`,
			);
		}
	}
	for (const [key, reference] of Object.entries(governance)) {
		if (typeof reference !== "string" || !reference.endsWith(".json")) continue;
		getDoc(reference, `pack.json.governance.${key}`);
	}
}

export function validatePackDirectory(packDir, options = {}) {
	const context = loadPackContext(packDir);
	const issues = [...context.loadIssues];
	if (!isRecord(context.pack)) {
		if (context.loadIssues.length === 0) {
			addError(issues, "PACK_MANIFEST_MISSING", "pack.json", "pack.json must exist and contain a JSON object");
		}
		return finalize(issues, context);
	}
	const pack = context.pack;
	const documents = context.documents;
	const getDoc = (reference, referencePath) => {
		if (!isSafeRelativeReference(reference)) {
			addError(issues, "UNSAFE_FILE_REFERENCE", referencePath, `unsafe or invalid relative file reference: ${String(reference)}`);
			return null;
		}
		const absolutePath = resolve(context.packDir, reference);
		if (!isPathInside(context.packDir, absolutePath)) {
			addError(issues, "FILE_REFERENCE_ESCAPE", referencePath, `file reference escapes pack root: ${reference}`);
			return null;
		}
		if (!documents.has(reference)) {
			addError(issues, "FILE_REFERENCE_MISSING", referencePath, `referenced JSON file does not exist or did not parse: ${reference}`);
			return null;
		}
		return documents.get(reference);
	};

	expectString(pack.id, issues, "PACK_ID_MISSING", "pack.json.id");
	expectString(pack.name, issues, "PACK_NAME_MISSING", "pack.json.name");
	expect(
		typeof pack.version === "string" && SEMVER_PATTERN.test(pack.version),
		issues,
		"PACK_VERSION_INVALID",
		"pack.json.version",
		"pack version must use SemVer",
	);
	expectEqual(pack.schemaVersion, 1, issues, "PACK_SCHEMA_VERSION_INVALID", "pack.json.schemaVersion", "must be 1");
	expectEqual(pack.status, "active", issues, "PACK_STATUS_INVALID", "pack.json.status", "must be active");
	expectEqual(
		pack.compatibility?.emdash,
		options.expectedEmDashVersion ?? "1.8.0",
		issues,
		"PACK_EMDASH_COMPATIBILITY_MISMATCH",
		"pack.json.compatibility.emdash",
		"must pin the verified exact EmDash version",
	);
	expectString(pack.compatibility?.theme, issues, "PACK_THEME_COMPATIBILITY_MISSING", "pack.json.compatibility.theme");
	expect(
		Array.isArray(pack.locales) && pack.locales.length > 0,
		issues,
		"PACK_LOCALES_MISSING",
		"pack.json.locales",
		"locales must be a non-empty array",
	);
	expectUnique(pack.locales ?? [], issues, "DUPLICATE_LOCALE", "pack.json.locales", "locale");
	expect(pack.locales?.includes(pack.defaultLocale), issues, "DEFAULT_LOCALE_NOT_LISTED", "pack.json.defaultLocale", "must be included in locales");
	for (const key of [
		"contentTypes",
		"taxonomies",
		"attributes",
		"modules",
		"contentCenters",
		"relations",
		"mappings",
		"assets",
		"migrations",
	]) {
		expect(Array.isArray(pack[key]), issues, "PACK_ARRAY_MISSING", `pack.json.${key}`, "must be an array");
	}
	for (const key of ["dictionaries", "templates", "governance", "localeConfig"]) {
		expect(isRecord(pack[key]), issues, "PACK_OBJECT_MISSING", `pack.json.${key}`, "must be an object");
	}

	const seedFragmentPath = "seed.fragment.json";
	const seedData = validateSeedFragment(context.seedFragment, pack, issues, seedFragmentPath);
	seedData.root = context.seedFragment;
	seedData.collectionTaxonomies = new Map();
	validateLocales(pack, getDoc, issues);
	validateContentTypes(pack, getDoc, seedData, issues);
	validateTaxonomies(pack, getDoc, seedData, issues);
	validateAttributes(pack, getDoc, seedData, issues);
	const { moduleDocs } = validateModules(pack, getDoc, seedData, issues);
	const centers = validateContentCenters(pack, getDoc, seedData, moduleDocs, issues);
	const relations = validateRelations(pack, getDoc, seedData, issues);
	validateMappings(pack, getDoc, centers, relations, issues);
	validateDictionariesAndMigrations(pack, getDoc, seedData, issues);
	validateAssetsAndTemplates(pack, getDoc, issues);
	validateGovernance(pack, getDoc, issues);

	const mappingFiles = Array.isArray(pack.mappings) ? pack.mappings : [];
	for (const [index, mapping] of mappingFiles.entries()) {
		if (isRecord(mapping)) getDoc(mapping.file, `pack.json.mappings[${index}].file`);
	}
	const dictionaryEntries = isRecord(pack.dictionaries) ? Object.entries(pack.dictionaries) : [];
	for (const [key, reference] of dictionaryEntries) {
		getDoc(reference, `pack.json.dictionaries.${key}`);
	}

	return finalize(issues, context, {
		warnings: issues.filter((entry) => entry.severity === "warning"),
	});
}
