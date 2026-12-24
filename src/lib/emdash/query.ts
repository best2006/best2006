import { getEmDashCollection, getEmDashEntry, getEmDashReferences } from "emdash";
import type { CollectionFilter, ReferenceResult, WhereValue } from "emdash";
import {
	CLAIM_GATED_COLLECTIONS,
	PUBLIC_COLLECTIONS,
	type CacheHint,
	type ClaimGatedCollection,
	type CollectionResult,
	type ContentEntry,
	type Locale,
	type PublicCollection,
	type PublicContentQuery,
	type PublicEntryResult,
	type PublicFilterValue,
	type PublicQueryResult,
} from "./types.ts";
import { isLocale } from "./locales.ts";

export type PublicQueryErrorCode =
	| "COLLECTION_NOT_PUBLIC"
	| "LOCALE_NOT_SUPPORTED"
	| "STATUS_NOT_PUBLIC"
	| "INVALID_LIMIT"
	| "INVALID_PAGINATION"
	| "INVALID_FILTER_VALUE"
	| "WHERE_KEY_NOT_PUBLIC"
	| "ORDER_KEY_NOT_PUBLIC"
	| "FIELD_NOT_PUBLIC";

export class PublicQueryError extends Error {
	readonly code: PublicQueryErrorCode;

	constructor(code: PublicQueryErrorCode, message: string) {
		super(message);
		this.name = "PublicQueryError";
		this.code = code;
	}
}

export const PUBLIC_QUERY_LIMIT = { min: 1, default: 12, max: 48 } as const;

/** Taxonomy terms filterable through `where` (EmDash treats taxonomy names as JOIN filters). */
export const PUBLIC_TAXONOMY_WHERE_KEYS: Readonly<Record<PublicCollection, readonly string[]>> = {
	products: ["product_category", "tag"],
	cases: ["case_category", "tag"],
	solutions: ["solution_category", "tag"],
	services: ["service_category", "tag"],
	knowledge: ["knowledge_category", "tag"],
	posts: ["category", "tag"],
	pages: [],
};

/** Indexed scalar columns that anonymous queries may filter on. Non-scalar fields are never listed. */
export const PUBLIC_SCALAR_WHERE_KEYS: Readonly<Record<PublicCollection, readonly string[]>> = {
	products: [
		"primary_module",
		"material",
		"light_source_type",
		"power_watt",
		"input_voltage_v",
		"ip_rating",
		"installation_method",
		"width_min_mm",
		"width_max_mm",
		"height_min_mm",
		"height_max_mm",
		"thickness_mm",
		"customizable",
		"warranty_months",
	],
	cases: ["primary_module"],
	solutions: ["primary_module"],
	services: ["primary_module"],
	knowledge: ["article_type", "primary_module"],
	posts: [],
	pages: [],
};

/**
 * Fields that may use string range bounds (gt/gte/lt/lte) in public queries.
 *
 * Restricted to indexed, ordered numeric/measurement/integer scalar fields
 * actually declared in the Advertising V1.0 schema:
 * `products`: `power_watt`, `width_min_mm`, `width_max_mm`, `height_min_mm`,
 * `height_max_mm`, `thickness_mm` (number) and `warranty_months` (integer).
 *
 * The current schema has no public/indexed `datetime` filter fields (the
 * `verified_at`/`expires_at` datetime fields are not indexed and not in the
 * public where whitelist), so no date fields are range-eligible. Taxonomy
 * keys, booleans, select/enum fields and free text are never range-eligible:
 * EmDash 1.8.0 silently ignores taxonomy ranges (`loader.ts`), so the public
 * adapter must reject them before any query is issued.
 */
export const PUBLIC_RANGE_WHERE_KEYS: Readonly<Record<PublicCollection, readonly string[]>> = {
	products: [
		"power_watt",
		"width_min_mm",
		"width_max_mm",
		"height_min_mm",
		"height_max_mm",
		"thickness_mm",
		"warranty_months",
	],
	cases: [],
	solutions: [],
	services: [],
	knowledge: [],
	posts: [],
	pages: [],
};

export function isPublicRangeKey(collection: PublicCollection, key: string): boolean {
	return PUBLIC_RANGE_WHERE_KEYS[collection].includes(key);
}

export const PUBLIC_ORDER_KEYS: readonly string[] = [
	"published_at",
	"created_at",
	"updated_at",
	"title",
];

/** Public relation fields only. `project_cases` / `project` are never resolvable here. */
export const PUBLIC_RELATION_TARGETS: Readonly<
	Record<PublicCollection, Readonly<Record<string, PublicCollection>>>
> = {
	products: { related_products: "products" },
	cases: { related_cases: "cases" },
	solutions: {
		related_products: "products",
		related_cases: "cases",
		related_services: "services",
	},
	services: { related_services: "services" },
	knowledge: { related_knowledge: "knowledge" },
	posts: {},
	pages: {},
};

const PUBLIC_COLLECTION_SET: ReadonlySet<string> = new Set(PUBLIC_COLLECTIONS);
const CLAIM_GATED_SET: ReadonlySet<string> = new Set(CLAIM_GATED_COLLECTIONS);
const RANGE_KEYS = new Set(["gt", "gte", "lt", "lte"]);

export function isPublicCollection(value: string): value is PublicCollection {
	return PUBLIC_COLLECTION_SET.has(value);
}

export function isClaimGatedCollection(collection: PublicCollection): collection is ClaimGatedCollection {
	return CLAIM_GATED_SET.has(collection);
}

export function assertPublicCollection(collection: string): PublicCollection {
	if (!isPublicCollection(collection)) {
		throw new PublicQueryError(
			"COLLECTION_NOT_PUBLIC",
			`Collection "${collection}" is not queryable through the public content adapter`,
		);
	}
	return collection;
}

function assertLocale(locale: string): asserts locale is Locale {
	if (!isLocale(locale)) {
		throw new PublicQueryError("LOCALE_NOT_SUPPORTED", `Locale "${locale}" is not supported`);
	}
}

/** All `where` keys a public caller may use for a collection, including the forced claim gate. */
export function publicWhereKeys(collection: PublicCollection): readonly string[] {
	return [
		...PUBLIC_SCALAR_WHERE_KEYS[collection],
		...PUBLIC_TAXONOMY_WHERE_KEYS[collection],
		...(isClaimGatedCollection(collection) ? ["public_claim_status"] : []),
	];
}

function normalizePublicLimit(limit: unknown): number {
	if (typeof limit !== "number" || !Number.isInteger(limit) || limit < PUBLIC_QUERY_LIMIT.min) {
		throw new PublicQueryError("INVALID_LIMIT", "limit must be a positive integer");
	}
	return Math.min(limit, PUBLIC_QUERY_LIMIT.max);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeRange(key: string, value: Record<string, unknown>): WhereValue {
	const keys = Object.keys(value);
	if (keys.length === 0) {
		throw new PublicQueryError("INVALID_FILTER_VALUE", `Range filter for "${key}" has no bounds`);
	}
	const range: Record<string, string> = {};
	for (const bound of keys) {
		const boundValue = value[bound];
		if (!RANGE_KEYS.has(bound) || typeof boundValue !== "string" || boundValue.length === 0) {
			throw new PublicQueryError(
				"INVALID_FILTER_VALUE",
				`Invalid range bound "${bound}" for "${key}" (only gt/gte/lt/lte string values are supported)`,
			);
		}
		range[bound] = boundValue;
	}
	return range as WhereValue;
}

/**
 * Whitelist and normalize `where` values. Non-scalar/member filters are not
 * supported; numbers and booleans must already be passed as strings.
 */
export function normalizePublicWhere(
	collection: PublicCollection,
	where: Readonly<Record<string, PublicFilterValue>> | undefined,
): Record<string, WhereValue> {
	const normalized: Record<string, WhereValue> = {};
	if (where) {
		const allowed = new Set(publicWhereKeys(collection));
		for (const key of Object.keys(where)) {
			const value = where[key];
			// Whitelist first: `public_claim_status` is only an allowed key for
			// claim-gated collections; pages/posts must reject it as non-public.
			if (!allowed.has(key)) {
				throw new PublicQueryError(
					"WHERE_KEY_NOT_PUBLIC",
					`Field "${key}" is not a public filter key for collection "${collection}"`,
				);
			}
			if (value === undefined) continue;
			// For claim-gated collections the claim key is validated for type/range
			// below (so e.g. a range object throws INVALID_FILTER_VALUE) but a valid
			// scalar/array caller value is never copied: it is forced to
			// "public_approved" after the loop as defense in depth.
			const isForcedClaimKey = key === "public_claim_status" && isClaimGatedCollection(collection);
			if (typeof value === "string") {
				if (isForcedClaimKey) continue;
				normalized[key] = value;
			} else if (Array.isArray(value)) {
				if (value.length === 0 || value.some((item) => typeof item !== "string")) {
					throw new PublicQueryError(
						"INVALID_FILTER_VALUE",
						`Filter "${key}" must be a string or a non-empty array of strings`,
					);
				}
				if (isForcedClaimKey) continue;
				normalized[key] = value;
			} else if (isPlainRecord(value)) {
				if (!isPublicRangeKey(collection, key)) {
					throw new PublicQueryError(
						"INVALID_FILTER_VALUE",
						`Range filters are not supported for "${key}" on collection "${collection}" (only ordered numeric/date scalar filter fields allow ranges)`,
					);
				}
				normalized[key] = normalizeRange(key, value);
			} else {
				throw new PublicQueryError(
					"INVALID_FILTER_VALUE",
					`Filter "${key}" must be a string, string array, or string range`,
				);
			}
		}
	}
	// Defense in depth: the public adapter never returns unapproved claims, even
	// if the publish plugin has not yet gated a row.
	if (isClaimGatedCollection(collection)) {
		normalized.public_claim_status = "public_approved";
	}
	return normalized;
}

export function normalizePublicOrderBy(
	orderBy: Readonly<Record<string, "asc" | "desc">> | undefined,
): Record<string, "asc" | "desc"> | undefined {
	if (!orderBy) return undefined;
	const normalized: Record<string, "asc" | "desc"> = {};
	for (const key of Object.keys(orderBy)) {
		const direction = orderBy[key];
		if (!PUBLIC_ORDER_KEYS.includes(key)) {
			throw new PublicQueryError("ORDER_KEY_NOT_PUBLIC", `Ordering by "${key}" is not allowed`);
		}
		if (direction !== "asc" && direction !== "desc") {
			throw new PublicQueryError("INVALID_FILTER_VALUE", `Invalid sort direction for "${key}"`);
		}
		normalized[key] = direction;
	}
	return normalized;
}

/**
 * Convert a public query into an EmDash `CollectionFilter`, forcing
 * `status: "published"`, rejecting non-public collections (including internal
 * `projects`), and validating pagination as cursor XOR positive offset.
 */
export function buildPublicCollectionFilter(query: PublicContentQuery): CollectionFilter {
	const collection = assertPublicCollection(query.collection);
	if (query.status !== "published") {
		throw new PublicQueryError("STATUS_NOT_PUBLIC", "Public queries only allow status \"published\"");
	}
	assertLocale(query.locale);

	const limit = normalizePublicLimit(query.limit);
	const where = normalizePublicWhere(collection, query.where);
	const orderBy = normalizePublicOrderBy(query.orderBy);

	const hasCursor = query.cursor !== undefined;
	const hasOffset = query.offset !== undefined;
	if (hasCursor && hasOffset) {
		throw new PublicQueryError("INVALID_PAGINATION", "Use either cursor or offset, not both");
	}
	if (hasOffset) {
		const offset = query.offset;
		if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) {
			throw new PublicQueryError("INVALID_PAGINATION", "offset must be a non-negative integer");
		}
	}

	const base = {
		type: collection,
		status: "published" as const,
		limit,
		...(Object.keys(where).length > 0 ? { where } : {}),
		...(orderBy && Object.keys(orderBy).length > 0 ? { orderBy } : {}),
		locale: query.locale,
	};

	if (hasCursor) return { ...base, cursor: query.cursor };
	if (hasOffset) return { ...base, offset: query.offset };
	return base;
}

/** Loader shape used by `executePublicQuery`; injectable for tests without changing runtime behavior. */
export type EmDashCollectionLoader = <T extends string, D = Record<string, unknown>>(
	type: T,
	filter?: CollectionFilter,
) => Promise<CollectionResult<D>>;

/** Filter entries through the same public visibility guard used by entry/reference reads. */
export function filterPublicEntries<T>(
	collection: PublicCollection,
	entries: readonly ContentEntry<T>[],
): ContentEntry<T>[] {
	return entries.filter((entry) => isPubliclyVisibleData(collection, entry.data));
}

/**
 * Published-only public collection query through EmDash's official loader API.
 * Invalid filters are rejected before the loader is called, and returned
 * entries are re-checked with `isPubliclyVisibleData` (draft revisions in an
 * editing/preview context or missing/non-published status are filtered out).
 */
export async function executePublicQuery<T = Record<string, unknown>>(
	query: PublicContentQuery,
	loader: EmDashCollectionLoader = getEmDashCollection,
): Promise<PublicQueryResult<T>> {
	const filter = buildPublicCollectionFilter(query);
	const collection = assertPublicCollection(query.collection);
	const result = await loader<PublicCollection, T>(collection, filter);
	return {
		entries: filterPublicEntries(collection, result.entries),
		...(result.error ? { error: result.error } : {}),
		cacheHint: result.cacheHint,
		...(result.nextCursor !== undefined ? { nextCursor: result.nextCursor } : {}),
		...(result.hasMore !== undefined ? { hasMore: result.hasMore } : {}),
	};
}

/**
 * True only for entries safe to render publicly: `data.status` must be
 * explicitly `"published"` (missing/undefined is rejected) and claim-gated
 * collections must be publicly approved. Used on all three public read paths
 * (collection query, single entry, references).
 */
export function isPubliclyVisibleData(collection: PublicCollection, data: unknown): boolean {
	if (!isPlainRecord(data)) return false;
	if (data.status !== "published") return false;
	if (isClaimGatedCollection(collection) && data.public_claim_status !== "public_approved") {
		return false;
	}
	return true;
}

/**
 * Public single-entry read. Never serves preview/draft content: preview mode
 * results and non-public data are returned as `entry: null`.
 */
export async function getPublicEntry<T = Record<string, unknown>>(
	collection: string,
	slug: string,
	locale: Locale,
): Promise<PublicEntryResult<T>> {
	const publicCollection = assertPublicCollection(collection);
	assertLocale(locale);
	if (!slug) {
		return { entry: null, isPreview: false, cacheHint: { tags: [] } };
	}

	const result = await getEmDashEntry<PublicCollection, T>(publicCollection, slug, { locale });
	if (result.error) {
		return { entry: null, error: result.error, isPreview: false, cacheHint: result.cacheHint };
	}
	// Public adapter never exposes preview tokens or drafts.
	if (result.isPreview || !result.entry) {
		return {
			entry: null,
			isPreview: false,
			...(result.fallbackLocale !== undefined ? { fallbackLocale: result.fallbackLocale } : {}),
			cacheHint: result.cacheHint,
		};
	}
	if (!isPubliclyVisibleData(publicCollection, result.entry.data)) {
		return {
			entry: null,
			isPreview: false,
			...(result.fallbackLocale !== undefined ? { fallbackLocale: result.fallbackLocale } : {}),
			cacheHint: result.cacheHint,
		};
	}
	return {
		entry: result.entry,
		isPreview: false,
		...(result.fallbackLocale !== undefined ? { fallbackLocale: result.fallbackLocale } : {}),
		cacheHint: result.cacheHint,
	};
}

export interface PublicReferencesResult<T = Record<string, unknown>> {
	entries: ContentEntry<T>[];
	nextCursor?: string;
	error?: Error;
	cacheHint?: CacheHint;
}

/**
 * Resolve a public `related_*` / `solution_*` reference field. Internal
 * `project_cases` and any non-public field are rejected; targets whose public
 * data is not visible are omitted.
 */
export async function getPublicReferences<T = Record<string, unknown>>(
	collection: string,
	id: string,
	field: string,
	locale: Locale,
	options: { limit?: number; cursor?: string } = {},
): Promise<PublicReferencesResult<T>> {
	const publicCollection = assertPublicCollection(collection);
	assertLocale(locale);
	const target = PUBLIC_RELATION_TARGETS[publicCollection][field];
	if (!target) {
		throw new PublicQueryError(
			"FIELD_NOT_PUBLIC",
			`Reference field "${field}" is not publicly resolvable on collection "${publicCollection}"`,
		);
	}
	const result: ReferenceResult<T> = await getEmDashReferences<T>(publicCollection, id, field, {
		locale,
		...(options.limit !== undefined ? { limit: Math.min(normalizePublicLimit(options.limit), PUBLIC_QUERY_LIMIT.max) } : {}),
		...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
	});
	const entries = result.entries.filter((entry) => isPubliclyVisibleData(target, entry.data));
	return {
		entries,
		...(result.nextCursor !== undefined ? { nextCursor: result.nextCursor } : {}),
		...(result.error ? { error: result.error } : {}),
		...(result.cacheHint ? { cacheHint: result.cacheHint } : {}),
	};
}
