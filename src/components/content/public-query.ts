import { search as emdashSearch } from "emdash";
import {
	PUBLIC_COLLECTIONS,
	type CacheHint,
	type ContentEntry,
	type Locale,
	type MediaValue,
	type PublicCollection,
	type PublicContentQuery,
	type PublicEntryResult,
	type PublicFilterValue,
	type WhereRange,
} from "../../lib/emdash/types.ts";
import {
	executePublicQuery,
	getPublicEntry,
	getPublicReferences,
	isPubliclyVisibleData,
	PUBLIC_RELATION_TARGETS,
	type PublicReferencesResult,
} from "../../lib/emdash/index.ts";
import type { EmDashCollectionLoader } from "../../lib/emdash/query.ts";
import type { PublicCenterCollection } from "../../lib/content/contracts.ts";
import {
	getComponentMapping,
	getContentCenter,
	getCenterSchema,
	getFieldDefinition,
	isPublicCenterCollection,
	listPaginationLimit,
} from "./catalog.ts";
import { toPublicSearchSummary } from "./card.ts";
import {
	isCenterVisible,
	isEntryVisibleForCenter,
	primaryModulesForCenter,
	resolveModuleRuntime,
	type RuntimeModuleDefinition,
} from "../../theme/module-visibility.ts";
import {
	normalizePublicSlug,
	publicEntryPath,
	publicSlugFromCandidate,
} from "./routing.ts";

export interface InvalidPublicFilter {
	readonly key: string;
	readonly value?: string;
	readonly reason:
		| "unknown_filter"
		| "invalid_value"
		| "module_not_enabled"
		| "invalid_range"
		| "invalid_sort"
		| "invalid_cursor";
}

export interface ParsedContentCenterQuery {
	readonly where: Readonly<Record<string, PublicFilterValue>>;
	readonly orderBy: Readonly<Record<string, "asc" | "desc">>;
	readonly cursor?: string;
	readonly filterPairs: readonly { readonly key: string; readonly value: string }[];
	readonly invalidFilters: readonly InvalidPublicFilter[];
	readonly ignoredVisualParams: readonly string[];
	readonly hasActiveFilters: boolean;
}

export interface PublicListResult {
	readonly status: "ready" | "empty" | "disabled" | "error";
	readonly center: ReturnType<typeof getContentCenter>;
	readonly entries: readonly ContentEntry<Record<string, unknown>>[];
	readonly parsed: ParsedContentCenterQuery | null;
	readonly nextCursor?: string;
	readonly hasMore?: boolean;
	readonly cacheHint?: CacheHint;
	readonly error?: unknown;
}

export interface PublicEntryLoadResult {
	readonly status: "ready" | "not-found" | "disabled" | "error";
	readonly center: ReturnType<typeof getContentCenter>;
	readonly entry?: ContentEntry<Record<string, unknown>>;
	readonly fallbackLocale?: string;
	readonly cacheHint?: CacheHint;
	readonly error?: unknown;
}

export interface PublicRelationGroup {
	readonly field: string;
	readonly target: PublicCenterCollection;
	readonly entries: readonly ContentEntry<Record<string, unknown>>[];
}

export interface PublicRelationsLoadResult {
	readonly groups: readonly PublicRelationGroup[];
	readonly cacheTags: readonly string[];
	readonly hadReadError: boolean;
}

export interface PublicSearchItem {
	readonly collection: string;
	readonly slug: string;
	readonly title: string;
	readonly excerpt: string;
	readonly media: MediaValue | null;
	readonly publishedAt: Date | null;
	readonly href: string;
	readonly fallbackLocale?: string;
}

export interface PublicSearchResult {
	readonly status: "idle" | "invalid" | "ready" | "empty" | "error";
	readonly query: string;
	readonly items: readonly PublicSearchItem[];
	readonly nextCursor?: string;
	readonly error?: unknown;
}

export type PublicEntryReader = (
	collection: string,
	slug: string,
	locale: Locale,
) => Promise<PublicEntryResult<Record<string, unknown>>>;

export type PublicReferenceReader = (
	collection: string,
	id: string,
	field: string,
	locale: Locale,
	options?: { limit?: number; cursor?: string },
) => Promise<PublicReferencesResult<Record<string, unknown>>>;

export interface SearchCandidate {
	readonly collection: string;
	readonly id: string;
	readonly slug?: string | null;
}

export interface PublicSearchCandidateResponse {
	readonly items: readonly SearchCandidate[];
	readonly nextCursor?: string;
}

export type PublicSearchFunction = (
	query: string,
	options: {
		collections: string[];
		status: "published";
		locale: Locale;
		limit: number;
		cursor?: string;
	},
) => Promise<PublicSearchCandidateResponse>;

const VISUAL_QUERY_KEYS = new Set(["skin", "material", "mode", "theme", "pref", "preference"]);
const MAX_CURSOR_LENGTH = 512;
const MAX_SEARCH_QUERY_LENGTH = 120;
const SEARCH_PAGE_SIZE = 20;
const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const FILTERABLE_TYPES = new Set(["select", "boolean", "number", "integer"]);

function runtimeOrDefault(
	runtime?: readonly RuntimeModuleDefinition[],
): readonly RuntimeModuleDefinition[] {
	return runtime ?? resolveModuleRuntime();
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeCursor(value: string): boolean {
	return value.length > 0 && value.length <= MAX_CURSOR_LENGTH && !/\s/.test(value);
}

/**
 * Parse public list filters against the real content-center and content-type
 * definitions. Invalid or private filters are ignored safely and never reach
 * EmDash's loader. Visual preferences in query strings are ignored as well.
 */
export function parseContentCenterQuery(
	centerId: PublicCenterCollection,
	searchParams: URLSearchParams,
	runtime?: readonly RuntimeModuleDefinition[],
): ParsedContentCenterQuery {
	const center = getContentCenter(centerId);
	const schema = getCenterSchema(centerId);
	const activeRuntime = runtimeOrDefault(runtime);
	const visibleModules = primaryModulesForCenter(centerId, activeRuntime);
	const allowedFilterFields = new Set(center.filterFields);
	const invalidFilters: InvalidPublicFilter[] = [];
	const ignoredVisualParams: string[] = [];
	const filterPairs: { key: string; value: string }[] = [];
	const where: Record<string, PublicFilterValue> = {};
	const rangeBuffers = new Map<string, { gte?: string; lte?: string }>();
	const userSelectedFields = new Set<string>();
	const setFilterPair = (key: string, value: string) => {
		const existingIndex = filterPairs.findIndex((pair) => pair.key === key);
		if (existingIndex >= 0) filterPairs.splice(existingIndex, 1);
		filterPairs.push({ key, value });
	};
	let orderBy: Record<string, "asc" | "desc"> = { published_at: "desc" };
	let cursor: string | undefined;
	let hasExplicitSort = false;
	let hasExplicitCursor = false;
	let hasActiveFilters = false;

	for (const [rawKey, rawValue] of searchParams.entries()) {
		const key = rawKey.trim();
		const value = rawValue.trim();
		if (!key) continue;
		if (VISUAL_QUERY_KEYS.has(key.toLowerCase())) {
			ignoredVisualParams.push(key);
			continue;
		}
		if (value === "") continue;

		if (key === "sort") {
			hasActiveFilters = true;
			hasExplicitSort = true;
			const normalized = value.toLowerCase();
			if (normalized === "newest") {
				orderBy = { published_at: "desc" };
				setFilterPair("sort", normalized);
			} else if (normalized === "oldest") {
				orderBy = { published_at: "asc" };
				setFilterPair("sort", normalized);
			} else if (normalized === "title") {
				orderBy = { title: "asc" };
				setFilterPair("sort", normalized);
			} else {
				invalidFilters.push({ key, value, reason: "invalid_sort" });
			}
			continue;
		}

		if (key === "cursor") {
			hasActiveFilters = true;
			hasExplicitCursor = true;
			if (isSafeCursor(value)) {
				cursor = value;
			} else {
				invalidFilters.push({ key, value: value.slice(0, 80), reason: "invalid_cursor" });
			}
			continue;
		}

		if (!key.startsWith("filter.")) continue;
		const parts = key.split(".");
		if (parts.length < 2 || parts.length > 3) {
			invalidFilters.push({ key, value, reason: "unknown_filter" });
			continue;
		}
		const field = parts[1] ?? "";
		const bound = parts.length === 3 ? parts[2] : undefined;
		if (!field || (bound !== undefined && bound !== "gte" && bound !== "lte")) {
			invalidFilters.push({ key, value, reason: "unknown_filter" });
			continue;
		}
		if (!allowedFilterFields.has(field)) {
			invalidFilters.push({ key, value, reason: "unknown_filter" });
			continue;
		}
		const definition = getFieldDefinition(centerId, field);
		if (!definition || !FILTERABLE_TYPES.has(definition.type)) {
			invalidFilters.push({ key, value, reason: "unknown_filter" });
			continue;
		}

		if (field === "primary_module") {
			const options = definition.validation?.options ?? [];
			if (!options.includes(value)) {
				invalidFilters.push({ key, value, reason: "invalid_value" });
				continue;
			}
			if (value !== "general" && !(visibleModules as readonly string[]).includes(value)) {
				invalidFilters.push({ key, value, reason: "module_not_enabled" });
				continue;
			}
			where.primary_module = value;
			userSelectedFields.add(field);
			setFilterPair(`filter.${field}`, value);
			hasActiveFilters = true;
			continue;
		}

		if (definition.type === "select") {
			if (bound !== undefined) {
				invalidFilters.push({ key, value, reason: "invalid_range" });
				continue;
			}
			const options = definition.validation?.options ?? [];
			const isKnowledgeArticleGroup =
				centerId === "knowledge" && field === "article_type" && value === "article";
			if (!isKnowledgeArticleGroup && !options.includes(value)) {
				invalidFilters.push({ key, value, reason: "invalid_value" });
				continue;
			}
			where[field] = isKnowledgeArticleGroup
				? options.filter((option) => option !== "faq_explain")
				: value;
			userSelectedFields.add(field);
			setFilterPair(`filter.${field}`, value);
			hasActiveFilters = true;
			continue;
		}

		if (definition.type === "boolean") {
			if (bound !== undefined || (value !== "true" && value !== "false")) {
				invalidFilters.push({ key, value, reason: bound ? "invalid_range" : "invalid_value" });
				continue;
			}
			where[field] = value;
			userSelectedFields.add(field);
			setFilterPair(`filter.${field}`, value);
			hasActiveFilters = true;
			continue;
		}

		if (definition.type === "number" || definition.type === "integer") {
			if (bound === undefined) {
				invalidFilters.push({ key, value, reason: "invalid_range" });
				continue;
			}
			const numeric = NUMERIC_RE.test(value) && Number.isFinite(Number(value));
			const integerOk = definition.type !== "integer" || Number.isInteger(Number(value));
			if (!numeric || !integerOk) {
				invalidFilters.push({ key, value, reason: "invalid_value" });
				continue;
			}
			const buffer = rangeBuffers.get(field) ?? {};
			buffer[bound] = value;
			rangeBuffers.set(field, buffer);
			setFilterPair(`filter.${field}.${bound}`, value);
			userSelectedFields.add(field);
			hasActiveFilters = true;
		}
	}

	for (const [field, buffer] of rangeBuffers) {
		if (buffer.gte !== undefined && buffer.lte !== undefined && Number(buffer.gte) > Number(buffer.lte)) {
			invalidFilters.push({
				key: `filter.${field}`,
				value: `${buffer.gte}..${buffer.lte}`,
				reason: "invalid_range",
			});
			for (let index = filterPairs.length - 1; index >= 0; index -= 1) {
				if (filterPairs[index]?.key.startsWith(`filter.${field}.`)) filterPairs.splice(index, 1);
			}
			userSelectedFields.delete(field);
			if (userSelectedFields.size === 0 && !hasExplicitSort && !hasExplicitCursor) {
				hasActiveFilters = false;
			}
			continue;
		}
		const range: WhereRange = {};
		if (buffer.gte !== undefined) range.gte = buffer.gte;
		if (buffer.lte !== undefined) range.lte = buffer.lte;
		where[field] = range;
	}

	if (allowedFilterFields.has("primary_module") && !userSelectedFields.has("primary_module")) {
		where.primary_module = ["general", ...visibleModules];
	}

	return {
		where,
		orderBy,
		...(cursor ? { cursor } : {}),
		filterPairs,
		invalidFilters,
		ignoredVisualParams,
		hasActiveFilters,
	};
}

export function buildListQueryString(
	parsed: ParsedContentCenterQuery,
	cursor?: string,
): string {
	const params = new URLSearchParams();
	for (const pair of parsed.filterPairs) params.append(pair.key, pair.value);
	if (cursor) params.set("cursor", cursor);
	const query = params.toString();
	return query ? `?${query}` : "";
}

export interface ExecutePublicListOptions {
	readonly centerId: PublicCenterCollection;
	readonly locale: Locale;
	readonly searchParams: URLSearchParams;
	readonly runtime?: readonly RuntimeModuleDefinition[];
	readonly taxonomy?: {
		readonly name: string;
		readonly slug: string;
		readonly slugs?: readonly string[];
	};
	readonly loader?: EmDashCollectionLoader;
	readonly limit?: number;
}

export async function executePublicListQuery(
	options: ExecutePublicListOptions,
): Promise<PublicListResult> {
	const center = getContentCenter(options.centerId);
	const activeRuntime = runtimeOrDefault(options.runtime);
	if (!isCenterVisible(options.centerId, activeRuntime)) {
		return { status: "disabled", center, entries: [], parsed: null };
	}

	const parsed = parseContentCenterQuery(options.centerId, options.searchParams, activeRuntime);
	const where: Record<string, PublicFilterValue> = { ...parsed.where };
	if (
		options.taxonomy &&
		center.taxonomies.includes(options.taxonomy.name) &&
		normalizePublicSlug(options.taxonomy.slug)
	) {
		where[options.taxonomy.name] = options.taxonomy.slugs?.length
			? [...options.taxonomy.slugs]
			: options.taxonomy.slug;
	}

	const query: PublicContentQuery = {
		collection: center.collection,
		locale: options.locale,
		status: "published",
		limit: Math.min(
			typeof options.limit === "number" && options.limit > 0
				? Math.floor(options.limit)
				: listPaginationLimit(options.centerId),
			48,
		),
		where,
		orderBy: parsed.orderBy,
		...(parsed.cursor ? { cursor: parsed.cursor } : {}),
	};

	try {
		const result = options.loader
			? await executePublicQuery<Record<string, unknown>>(query, options.loader)
			: await executePublicQuery<Record<string, unknown>>(query);
		if (result.error) {
			return {
				status: "error",
				center,
				entries: [],
				parsed,
				error: result.error,
				cacheHint: result.cacheHint,
			};
		}
		const entries = result.entries.filter(
			(entry) =>
				isPubliclyVisibleData(center.collection, entry.data) &&
				isEntryVisibleForCenter(entry.data, center.collection, activeRuntime),
		);
		return {
			status: entries.length > 0 ? "ready" : "empty",
			center,
			entries,
			parsed,
			...(result.nextCursor !== undefined ? { nextCursor: result.nextCursor } : {}),
			...(result.hasMore !== undefined ? { hasMore: result.hasMore } : {}),
			cacheHint: result.cacheHint,
		};
	} catch (error) {
		return { status: "error", center, entries: [], parsed, error };
	}
}

export interface LoadPublicEntryOptions {
	readonly centerId: PublicCenterCollection;
	readonly slug: string | undefined;
	readonly locale: Locale;
	readonly runtime?: readonly RuntimeModuleDefinition[];
	readonly entryReader?: PublicEntryReader;
}

export async function loadPublicCenterEntry(
	options: LoadPublicEntryOptions,
): Promise<PublicEntryLoadResult> {
	const center = getContentCenter(options.centerId);
	const activeRuntime = runtimeOrDefault(options.runtime);
	if (!isCenterVisible(options.centerId, activeRuntime)) {
		return { status: "disabled", center };
	}
	const slug = normalizePublicSlug(options.slug);
	if (!slug) return { status: "not-found", center };
	const reader: PublicEntryReader =
		options.entryReader ??
		((collection, entrySlug, locale) =>
			getPublicEntry<Record<string, unknown>>(collection, entrySlug, locale));
	try {
		const result = await reader(center.collection, slug, options.locale);
		if (result.error) {
			return { status: "error", center, error: result.error, cacheHint: result.cacheHint };
		}
		if (
			result.isPreview ||
			!result.entry ||
			!isPubliclyVisibleData(center.collection, result.entry.data) ||
			!isEntryVisibleForCenter(result.entry.data, center.collection, activeRuntime)
		) {
			return {
				status: "not-found",
				center,
				cacheHint: result.cacheHint,
				...(result.fallbackLocale ? { fallbackLocale: result.fallbackLocale } : {}),
			};
		}
		return {
			status: "ready",
			center,
			entry: result.entry,
			cacheHint: result.cacheHint,
			...(result.fallbackLocale ? { fallbackLocale: result.fallbackLocale } : {}),
		};
	} catch (error) {
		return { status: "error", center, error };
	}
}

export interface LoadPublicRelationsOptions {
	readonly centerId: PublicCenterCollection;
	readonly entryId: string;
	readonly locale: Locale;
	readonly runtime?: readonly RuntimeModuleDefinition[];
	readonly limit?: number;
	readonly referencesReader?: PublicReferenceReader;
}

export async function loadPublicRelations(
	options: LoadPublicRelationsOptions,
): Promise<PublicRelationsLoadResult> {
	const center = getContentCenter(options.centerId);
	const activeRuntime = runtimeOrDefault(options.runtime);
	if (!isCenterVisible(options.centerId, activeRuntime)) {
		return { groups: [], cacheTags: [], hadReadError: false };
	}
	const mapping = getComponentMapping(options.centerId);
	const fields =
		mapping?.relationFields ??
		Object.keys(PUBLIC_RELATION_TARGETS[center.collection] ?? {});
	const reader: PublicReferenceReader =
		options.referencesReader ??
		((collection, id, field, locale, readerOptions) =>
			getPublicReferences<Record<string, unknown>>(
				collection,
				id,
				field,
				locale,
				readerOptions,
			));
	const groups: PublicRelationGroup[] = [];
	const cacheTags = new Set<string>();
	let hadReadError = false;

	for (const field of fields) {
		const target = PUBLIC_RELATION_TARGETS[center.collection]?.[field];
		if (!target || !isPublicCenterCollection(target)) continue;
		try {
			const result = await reader(center.collection, options.entryId, field, options.locale, {
				limit: options.limit ?? 6,
			});
			if (result.error) hadReadError = true;
			for (const tag of result.cacheHint?.tags ?? []) cacheTags.add(tag);
			const entries = result.entries.filter(
				(entry) =>
					isPubliclyVisibleData(target, entry.data) &&
					isEntryVisibleForCenter(entry.data, target, activeRuntime),
			);
			if (entries.length > 0) groups.push({ field, target, entries });
		} catch {
			// Unavailable related targets are omitted rather than failing the page.
			hadReadError = true;
		}
	}
	return { groups, cacheTags: [...cacheTags], hadReadError };
}

export interface RunPublicSearchOptions {
	readonly query: string | null | undefined;
	readonly locale: Locale;
	readonly cursor?: string | null;
	/** Optional public collection scope; unknown collections are ignored. */
	readonly collections?: readonly PublicCollection[];
	readonly runtime?: readonly RuntimeModuleDefinition[];
	readonly search?: PublicSearchFunction;
	readonly entryReader?: PublicEntryReader;
}

/**
 * EmDash FTS provides candidate ids only. Every candidate is re-read through
 * the public adapter, rechecked for published/public-claim status and module
 * visibility, and reduced to allow-listed public summary fields. Search
 * candidates from `projects` or any unknown collection are discarded.
 */
export async function runPublicSearch(
	options: RunPublicSearchOptions,
): Promise<PublicSearchResult> {
	const normalized = (options.query ?? "").trim().replace(/\s+/g, " ");
	if (!normalized) return { status: "idle", query: "", items: [] };
	if (
		normalized.length > MAX_SEARCH_QUERY_LENGTH ||
		/[\u0000-\u001f\u007f]/.test(normalized)
	) {
		return { status: "invalid", query: normalized.slice(0, MAX_SEARCH_QUERY_LENGTH), items: [] };
	}
	const cursor = options.cursor?.trim();
	if (cursor && !isSafeCursor(cursor)) {
		return { status: "invalid", query: normalized, items: [] };
	}

	const activeRuntime = runtimeOrDefault(options.runtime);
	const allowedCollections = new Set<string>(PUBLIC_COLLECTIONS);
	const collections = options.collections?.length
		? options.collections.filter((collection) => allowedCollections.has(collection))
		: [...PUBLIC_COLLECTIONS];
	const searchFn: PublicSearchFunction =
		options.search ??
		((query, searchOptions) => emdashSearch(query, searchOptions));
	const reader: PublicEntryReader =
		options.entryReader ??
		((collection, slug, locale) =>
			getPublicEntry<Record<string, unknown>>(collection, slug, locale));

	let response: PublicSearchCandidateResponse;
	try {
		response = await searchFn(normalized, {
			collections,
			status: "published",
			locale: options.locale,
			limit: SEARCH_PAGE_SIZE,
			...(cursor ? { cursor } : {}),
		});
	} catch (error) {
		return { status: "error", query: normalized, items: [], error };
	}

	const allowedCollectionsSet = new Set<string>(collections);
	const seen = new Set<string>();
	const items: PublicSearchItem[] = [];
	let verificationErrors = 0;

	for (const candidate of response.items ?? []) {
		if (!candidate || !allowedCollectionsSet.has(candidate.collection)) continue;
		if (candidate.collection === "projects") continue;
		const slug = publicSlugFromCandidate(candidate);
		if (!slug) continue;
		const dedupeKey = `${candidate.collection}:${slug}`;
		if (seen.has(dedupeKey)) continue;
		seen.add(dedupeKey);

		if (isPublicCenterCollection(candidate.collection)) {
			if (!isCenterVisible(candidate.collection, activeRuntime)) continue;
		}

		try {
			const verified = await reader(candidate.collection, slug, options.locale);
			if (verified.error) {
				verificationErrors += 1;
				continue;
			}
			if (
				verified.isPreview ||
				!verified.entry ||
				!isPubliclyVisibleData(candidate.collection as (typeof PUBLIC_COLLECTIONS)[number], verified.entry.data)
			) {
				continue;
			}
			if (
				isPublicCenterCollection(candidate.collection) &&
				!isEntryVisibleForCenter(verified.entry.data, candidate.collection, activeRuntime)
			) {
				continue;
			}
			const summary = toPublicSearchSummary(verified.entry);
			if (!summary.slug) continue;
			const href = publicEntryPath(candidate.collection, verified.entry, options.locale);
			if (!href) continue;
			items.push({
				collection: candidate.collection,
				slug: summary.slug,
				title: summary.title,
				excerpt: summary.excerpt,
				media: summary.media,
				publishedAt: summary.publishedAt,
				href,
				...(verified.fallbackLocale ? { fallbackLocale: verified.fallbackLocale } : {}),
			});
		} catch {
			verificationErrors += 1;
		}
	}

	if (items.length === 0 && verificationErrors > 0 && verificationErrors === (response.items?.length ?? 0)) {
		return { status: "error", query: normalized, items: [], error: new Error("PUBLIC_SEARCH_VERIFICATION_FAILED") };
	}

	return {
		status: items.length > 0 ? "ready" : "empty",
		query: normalized,
		items,
		...(response.nextCursor ? { nextCursor: response.nextCursor } : {}),
	};
}
