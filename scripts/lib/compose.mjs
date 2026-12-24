import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { validateSeed } from "emdash";
import {
	FORMAL_MODULE_IDS,
	LEGACY_MODULE_KEYS,
	PUBLIC_COLLECTION_IDS,
	REQUIRED_COLLECTION_IDS,
	loadPackContext,
	validatePackDirectory,
} from "./pack-validator.mjs";
import {
	isRecord,
	issue,
	jsonText,
	readJson,
	readTextIfExists,
	summarizeIssues,
	writeFileAtomic,
} from "./common.mjs";

const UNSAFE_BASE_SEED_KEYS = Object.freeze([
	"settings",
	"menus",
	"widgetAreas",
	"redirects",
	"sections",
	"bylines",
]);

function hasNonEmptyEntries(value) {
	if (Array.isArray(value)) return value.length > 0;
	if (isRecord(value)) return Object.keys(value).length > 0;
	return value !== undefined && value !== null;
}

export function validateBaseSeed(baseSeed) {
	const errors = [];
	if (!isRecord(baseSeed)) {
		errors.push(issue("BASE_SEED_INVALID", "seed/base.seed.json", "base seed must be a JSON object"));
		return errors;
	}
	const validation = validateSeed(baseSeed);
	for (const message of validation.errors) {
		errors.push(issue("BASE_SEED_EMDASH_INVALID", "seed/base.seed.json", message));
	}
	for (const key of UNSAFE_BASE_SEED_KEYS) {
		if (hasNonEmptyEntries(baseSeed[key])) {
			errors.push(
				issue(
					"BASE_SEED_UNSAFE",
					`seed/base.seed.json.${key}`,
					"base seed must not inject settings, menus, widgets, redirects, sections, or bylines",
				),
			);
		}
	}
	if (hasNonEmptyEntries(baseSeed.content)) {
		errors.push(
			issue(
				"BASE_SEED_CONTENT_FORBIDDEN",
				"seed/base.seed.json.content",
				"base seed must be schema-only and must not overwrite existing Pages/Posts or CMS content",
			),
		);
	}
	for (const key of ["collections", "relations", "taxonomies"]) {
		if (!Array.isArray(baseSeed[key])) {
			errors.push(
				issue("BASE_SEED_ARRAY_MISSING", `seed/base.seed.json.${key}`, "must be an array"),
			);
		}
	}
	return errors;
}

function mergeUniqueBy(baseItems, fragmentItems, keyName, label, conflicts) {
	const merged = [];
	const seen = new Set();
	for (const item of [...baseItems, ...fragmentItems]) {
		const key = item?.[keyName];
		if (typeof key !== "string") {
			conflicts.push(
				issue("COMPOSE_ITEM_ID_MISSING", label, `each ${label} entry must expose ${keyName}`),
			);
			continue;
		}
		if (seen.has(key)) {
			conflicts.push(
				issue(
					"COMPOSE_DUPLICATE_ID",
					label,
					`duplicate ${label} ${keyName} "${key}"; composition refuses to overwrite an existing entry`,
				),
			);
			continue;
		}
		seen.add(key);
		merged.push(structuredClone(item));
	}
	return merged;
}

export function composeSeedDocument(baseSeed, seedFragment, pack) {
	const conflicts = [];
	conflicts.push(...validateBaseSeed(baseSeed));
	if (!isRecord(baseSeed) || !isRecord(seedFragment) || !isRecord(pack)) {
		return { seed: null, conflicts, added: [] };
	}
	if (baseSeed.version !== "1" || seedFragment.version !== "1") {
		conflicts.push(
			issue("COMPOSE_VERSION_UNSUPPORTED", "seed", "base and fragment must use seed version \"1\""),
		);
	}
	if (
		baseSeed.defaultLocale !== seedFragment.defaultLocale ||
		baseSeed.defaultLocale !== pack.defaultLocale
	) {
		conflicts.push(
			issue(
				"COMPOSE_LOCALE_CONFLICT",
				"seed.defaultLocale",
				`base (${baseSeed.defaultLocale}), fragment (${seedFragment.defaultLocale}), and pack (${pack.defaultLocale}) must agree`,
			),
		);
	}
	const baseContentKeys = isRecord(baseSeed.content) ? Object.keys(baseSeed.content) : [];
	const baseHasContent =
		baseContentKeys.some((key) => hasNonEmptyEntries(baseSeed.content[key])) ||
		!isRecord(baseSeed.content);
	if (baseHasContent) {
		conflicts.push(
			issue(
				"COMPOSE_CONTENT_OVERWRITE_FORBIDDEN",
				"seed.content",
				"composition will not emit content entries or replace existing Pages/Posts",
			),
		);
	}

	const baseCollections = Array.isArray(baseSeed.collections) ? baseSeed.collections : [];
	const fragmentCollections = Array.isArray(seedFragment.collections)
		? seedFragment.collections
		: [];
	for (const collection of fragmentCollections) {
		if (collection?.slug === "posts" || collection?.slug === "pages") {
			conflicts.push(
				issue(
					"STARTER_COLLECTION_OVERRIDE_FORBIDDEN",
					`industry-packs/${pack.id}/seed.fragment.json.collections.${collection.slug}`,
					"industry fragments must not redefine Starter posts/pages collections",
				),
			);
		}
	}
	const collections = mergeUniqueBy(
		baseCollections,
		fragmentCollections,
		"slug",
		"collections",
		conflicts,
	);
	const relations = mergeUniqueBy(
		Array.isArray(baseSeed.relations) ? baseSeed.relations : [],
		Array.isArray(seedFragment.relations) ? seedFragment.relations : [],
		"slug",
		"relations",
		conflicts,
	);
	const taxonomies = mergeUniqueBy(
		Array.isArray(baseSeed.taxonomies) ? baseSeed.taxonomies : [],
		Array.isArray(seedFragment.taxonomies) ? seedFragment.taxonomies : [],
		"name",
		"taxonomies",
		conflicts,
	);

	const composedSeed = {
		$schema: baseSeed.$schema ?? seedFragment.$schema,
		version: "1",
		defaultLocale: baseSeed.defaultLocale,
		meta: {
			name: `Multi-Industry Theme — ${pack.name} ${pack.version}`,
			description: `Deterministic schema-only composition of seed/base.seed.json and industry-packs/${pack.id}/seed.fragment.json. Emits no settings, menus, widgets, or content, so it does not reset existing Pages/Posts or CMS data.`,
			author: baseSeed.meta?.author ?? "Multi-Industry Theme",
		},
		collections,
		relations,
		taxonomies,
		content: {},
	};

	const emdashValidation = validateSeed(composedSeed);
	for (const message of emdashValidation.errors) {
		conflicts.push(issue("COMPOSED_SEED_EMDASH_INVALID", "seed/seed.json", message));
	}

	if (composedSeed.collections.some((collection) => collection?.slug === "projects" && (collection.routable === true || collection.urlPattern))) {
		conflicts.push(
			issue(
				"PROJECT_ROUTABLE_FORBIDDEN",
				"seed/seed.json.collections.projects",
				"projects must remain non-routable in the composed seed",
			),
		);
	}
	if (hasNonEmptyEntries(composedSeed.content)) {
		conflicts.push(
			issue(
				"COMPOSED_SEED_CONTENT_FORBIDDEN",
				"seed/seed.json.content",
				"composed seed must leave CMS content untouched",
			),
		);
	}

	const added = [
		...fragmentCollections.map((collection) => `collections.${collection.slug}`),
		...(Array.isArray(seedFragment.relations)
			? seedFragment.relations.map((relation) => `relations.${relation.slug}`)
			: []),
		...(Array.isArray(seedFragment.taxonomies)
			? seedFragment.taxonomies.map((taxonomy) => `taxonomies.${taxonomy.name}`)
			: []),
	];
	return { seed: conflicts.length === 0 ? composedSeed : null, conflicts, added };
}

export function buildActiveRegistry(context) {
	const pack = context.pack;
	const modules = (pack.modules ?? []).map((module) => {
		const doc = context.documents.get(module.file);
		return {
			code: module.code,
			id: module.id,
			name: module.name,
			type: module.type,
			requiredCollections: [...(module.requiredCollections ?? [])],
			contentCenters: [...(module.contentCenters ?? [])],
			dependencies: [...(module.dependencies ?? [])],
			defaultEnabled: module.defaultEnabled,
			defaultState: {
				supported: doc.defaultState.supported,
				enabled: doc.defaultState.enabled,
				capabilityVerified: doc.defaultState.capabilityVerified,
				publicClaimAllowed: doc.defaultState.publicClaimAllowed,
			},
			capabilityVerification: doc.enablementPolicy.capabilityVerification,
			offBehavior: module.offBehavior,
			boundary: doc.boundary,
		};
	});
	const contentCenters = (pack.contentCenters ?? []).map((center) => {
		const doc = context.documents.get(center.file);
		return {
			id: center.id,
			collection: center.collection,
			label: doc.label,
			route: center.route,
			listRoute: center.listRoute,
			detailRoute: center.detailRoute,
			listTemplate: center.listTemplate,
			detailTemplate: center.detailTemplate,
			taxonomies: [...center.taxonomies],
			filterFields: [...center.filterFields],
			taxonomyRoutes: doc.taxonomyRoutes.map((route) => ({
				taxonomy: route.taxonomy,
				listRoute: route.listRoute,
				indexable: route.indexable,
				noindexByDefault: route.noindexByDefault,
			})),
			locales: [...center.locales],
			indexable: center.indexable,
			publicOnly: true,
			publishedOnly: true,
			publishGate: doc.publishGate,
		};
	});
	return {
		packId: pack.id,
		packVersion: pack.version,
		manifestHash: context.manifestHash,
		modules,
		contentCenters,
		routes: contentCenters.map((center) => ({
			center: center.id,
			list: center.listRoute,
			detail: center.detailRoute,
		})),
		conflicts: [],
	};
}

function validateActiveRegistry(registry, conflicts) {
	if (!isRecord(registry)) {
		conflicts.push(issue("ACTIVE_REGISTRY_INVALID", "src/industry/active.json", "registry must be an object"));
		return;
	}
	if (registry.modules?.length !== 10) {
		conflicts.push(
			issue("ACTIVE_MODULE_COUNT", "src/industry/active.json.modules", "must contain ten DEMO modules"),
		);
	}
	for (const module of registry.modules ?? []) {
		if (
			LEGACY_MODULE_KEYS.includes(module?.id) ||
			!FORMAL_MODULE_IDS.includes(module?.id)
		) {
			conflicts.push(
				issue(
					"ACTIVE_LEGACY_MODULE_KEY",
					"src/industry/active.json.modules",
					`module id "${module?.id}" must be a formal DEMO key`,
				),
			);
		}
		if ((module?.dependencies ?? []).some((dependency) => LEGACY_MODULE_KEYS.includes(dependency))) {
			conflicts.push(
				issue(
					"ACTIVE_LEGACY_MODULE_DEPENDENCY",
					"src/industry/active.json.modules",
					"dependencies must never contain legacy module aliases",
				),
			);
		}
	}
	if (
		!isDeepStrictEqual(
			(registry.contentCenters ?? []).map((center) => center?.id),
			PUBLIC_COLLECTION_IDS,
		)
	) {
		conflicts.push(
			issue(
				"ACTIVE_CENTER_SET",
				"src/industry/active.json.contentCenters",
				`must contain exactly ${PUBLIC_COLLECTION_IDS.join(", ")} in contract order`,
			),
		);
	}
	for (const center of registry.contentCenters ?? []) {
		if (center?.collection === "projects" || center?.publicOnly !== true || center?.publishedOnly !== true) {
			conflicts.push(
				issue(
					"ACTIVE_CENTER_PUBLICNESS",
					`src/industry/active.json.contentCenters.${center?.id}`,
					"content centers must be public/published-only and must exclude projects",
				),
			);
		}
	}
	if (!Array.isArray(registry.conflicts) || registry.conflicts.length !== 0) {
		conflicts.push(
			issue("ACTIVE_CONFLICTS_PRESENT", "src/industry/active.json.conflicts", "generated registry conflicts must be empty"),
		);
	}
}

export function composeSeedFromRoot(rootDirectory, options = {}) {
	const root = resolve(rootDirectory);
	const packDir = join(root, "industry-packs", "advertising");
	const packValidation = validatePackDirectory(packDir);
	const conflicts = [...packValidation.errors];
	if (!packValidation.valid) {
		return {
			valid: false,
			inSync: false,
			written: false,
			seedPath: "seed/seed.json",
			baseSeedPath: "seed/base.seed.json",
			registryPath: "src/industry/active.json",
			manifestHash: packValidation.manifestHash,
			added: [],
			deprecated: [],
			conflicts: packValidation.conflicts,
			warnings: packValidation.warningMessages,
			errors: conflicts,
		};
	}
	const context = loadPackContext(packDir);
	if (!context.manifestHash) {
		conflicts.push(
			issue("MANIFEST_HASH_UNAVAILABLE", "industry-packs/advertising", "manifestHash could not be computed"),
		);
	}
	const basePath = join(root, "seed", "base.seed.json");
	let baseSeed = null;
	if (existsSync(basePath)) {
		try {
			baseSeed = readJson(basePath);
		} catch (error) {
			conflicts.push(
				issue(
					"BASE_SEED_JSON_INVALID",
					"seed/base.seed.json",
					error instanceof Error ? error.message : String(error),
				),
			);
		}
	}
	if (baseSeed === null) {
		if (!conflicts.some((entry) => entry.code === "BASE_SEED_JSON_INVALID")) {
			conflicts.push(
				issue("BASE_SEED_MISSING", "seed/base.seed.json", "base seed file is missing"),
			);
		}
	}
	const composition = composeSeedDocument(baseSeed, context.seedFragment, context.pack);
	conflicts.push(...composition.conflicts);
	const registry = buildActiveRegistry(context);
	validateActiveRegistry(registry, conflicts);

	const seedText = composition.seed ? jsonText(composition.seed) : null;
	const registryText = jsonText(registry);
	const seedTarget = join(root, "seed", "seed.json");
	const registryTarget = join(root, "src", "industry", "active.json");
	const currentSeedText = readTextIfExists(seedTarget);
	const currentRegistryText = readTextIfExists(registryTarget);
	const seedChanged = seedText !== null && currentSeedText !== seedText;
	const registryChanged = currentRegistryText !== registryText;
	const inSync = !seedChanged && !registryChanged;

	if (conflicts.length > 0) {
		return {
			valid: false,
			inSync: false,
			written: false,
			seedPath: "seed/seed.json",
			baseSeedPath: "seed/base.seed.json",
			registryPath: "src/industry/active.json",
			manifestHash: context.manifestHash,
			added: composition.added,
			deprecated: [],
			conflicts: summarizeIssues(conflicts, "error"),
			warnings: packValidation.warningMessages,
			errors: conflicts,
		};
	}

	let written = false;
	if (!options.check && !inSync) {
		if (seedChanged) {
			writeFileAtomic(seedTarget, seedText);
			written = true;
		}
		if (registryChanged) {
			writeFileAtomic(registryTarget, registryText);
			written = true;
		}
	}
	const checkFailed = options.check === true && !inSync;
	return {
		valid: !checkFailed,
		inSync,
		written,
		seedPath: "seed/seed.json",
		baseSeedPath: "seed/base.seed.json",
		registryPath: "src/industry/active.json",
		manifestHash: context.manifestHash,
		added: composition.added,
		deprecated: [],
		conflicts: checkFailed
			? ["compose-seed: generated outputs are missing or stale"]
			: [],
		warnings: packValidation.warningMessages,
		errors: checkFailed
			? [issue("GENERATED_OUTPUT_STALE", "seed/seed.json", "run compose-seed to refresh generated outputs")]
			: [],
		changed: {
			seed: seedChanged,
			registry: registryChanged,
		},
	};
}

export function composePathsAreReadable(rootDirectory) {
	const root = resolve(rootDirectory);
	return {
		base: existsSync(join(root, "seed", "base.seed.json")),
		pack: existsSync(join(root, "industry-packs", "advertising", "pack.json")),
	};
}
