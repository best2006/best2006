import type {
	CacheHint,
	CollectionResult,
	ContentEntry,
	EntryResult,
	MediaValue,
	WhereRange,
} from "emdash";

/** Locales shipped by the theme input. Default locale is `zh-cn` with no URL prefix. */
export type Locale = "zh-cn" | "en" | "es" | "ru" | "ar";

export const LOCALES: readonly Locale[] = ["zh-cn", "en", "es", "ru", "ar"] as const;
export const DEFAULT_LOCALE: Locale = "zh-cn";

export type TextDirection = "ltr" | "rtl";

/**
 * Collections that anonymous visitors may query through the public adapter.
 * Internal `projects` is deliberately absent and must never be added here.
 */
export const PUBLIC_COLLECTIONS = [
	"products",
	"cases",
	"solutions",
	"services",
	"knowledge",
	"posts",
	"pages",
] as const;

export type PublicCollection = (typeof PUBLIC_COLLECTIONS)[number];

/**
 * Public collections that carry `public_claim_status` from the advertising pack.
 * A public query on these collections is always constrained to
 * `public_claim_status = "public_approved"`.
 */
export const CLAIM_GATED_COLLECTIONS = [
	"products",
	"cases",
	"solutions",
	"services",
	"knowledge",
] as const;

export type ClaimGatedCollection = (typeof CLAIM_GATED_COLLECTIONS)[number];

export type SortDirection = "asc" | "desc";

/**
 * Filter values accepted from a public query. EmDash 1.8.0 compares scalar
 * values (numbers/booleans are serialized to strings) and supports equality,
 * IN lists and string ranges on indexed scalar columns / taxonomy terms.
 */
export type PublicFilterValue = string | string[] | WhereRange;

interface PublicContentQueryBase {
	readonly collection: PublicCollection;
	readonly locale: Locale;
	/** Public queries are always published-only; drafts, previews and internal content are excluded. */
	readonly status: "published";
	readonly limit: number;
	readonly where?: Readonly<Record<string, PublicFilterValue>>;
	readonly orderBy?: Readonly<Record<string, SortDirection>>;
}

export interface PublicCursorQuery extends PublicContentQueryBase {
	readonly cursor?: string;
	readonly offset?: never;
}

export interface PublicOffsetQuery extends PublicContentQueryBase {
	readonly cursor?: never;
	readonly offset?: number;
}

/** Cursor XOR offset pagination, mirroring EmDash's `CollectionFilter` union. */
export type PublicContentQuery = PublicCursorQuery | PublicOffsetQuery;

export interface PublicQueryResult<T = Record<string, unknown>> {
	entries: ContentEntry<T>[];
	error?: Error;
	cacheHint: CacheHint;
	nextCursor?: string;
	hasMore?: boolean;
}

export interface PublicEntryResult<T = Record<string, unknown>> {
	entry: ContentEntry<T> | null;
	error?: Error;
	/** Always `false`: the public adapter never serves preview or draft content. */
	isPreview: false;
	/** Set when EmDash served a fallback locale. Callers must annotate the fallback and must not mark the translation as present. */
	fallbackLocale?: string;
	cacheHint: CacheHint;
}

export type {
	CacheHint,
	CollectionResult,
	ContentEntry,
	EntryResult,
	MediaValue,
	WhereRange,
};
