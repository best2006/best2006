import { getSiteSettings } from "emdash";
import {
	executePublicQuery,
	type PublicQueryResult,
} from "../../lib/emdash/index.ts";
import type { EmDashCollectionLoader } from "../../lib/emdash/query.ts";
import type {
	ContentEntry,
	Locale,
	PublicContentQuery,
} from "../../lib/emdash/types.ts";
import { DEFAULT_LOCALE } from "../../lib/emdash/types.ts";
import { LOCALE_DEFINITIONS, localizedPath } from "../../lib/emdash/locales.ts";
import type { PublicCenterCollection } from "../../lib/content/contracts.ts";
import { getContentCenter } from "../content/catalog.ts";
import {
	entryDataLocale,
	publicEntrySlug,
} from "../content/routing.ts";
import {
	isCenterVisible,
	isEntryVisibleForCenter,
	resolveModuleRuntime,
	type RuntimeModuleDefinition,
} from "../../theme/module-visibility.ts";
import {
	isSitemapEligible,
	SITE_SEO,
} from "./seo-policy.ts";

export const SITEMAP_COLLECTIONS = [
	"products",
	"cases",
	"solutions",
	"services",
	"knowledge",
	"posts",
	"pages",
] as const;

export type SitemapCollection = (typeof SITEMAP_COLLECTIONS)[number];

export interface SitemapEntry {
	readonly collection: SitemapCollection;
	readonly locale: Locale;
	readonly slug: string;
	readonly path: string;
	readonly lastModified?: string;
}

export type PublicQueryExecutor = (
	query: PublicContentQuery,
	loader?: EmDashCollectionLoader,
) => Promise<PublicQueryResult<Record<string, unknown>>>;

const SITEMAP_PAGE_SIZE = 48;
const SITEMAP_MAX_PAGES_PER_LOCALE = 2_000;
const SITEMAP_MAX_URLS = 50_000;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeDate(value: unknown): string | undefined {
	if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
	if (typeof value === "string" || typeof value === "number") {
		const parsed = new Date(value);
		if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
	}
	return undefined;
}

export function isSitemapCollection(value: unknown): value is SitemapCollection {
	return typeof value === "string" && (SITEMAP_COLLECTIONS as readonly string[]).includes(value);
}

function isIndustrySitemapCollection(value: SitemapCollection): value is PublicCenterCollection {
	return value !== "posts" && value !== "pages";
}

function sitemapPath(collection: SitemapCollection, slug: string, locale: Locale): string {
	if (isIndustrySitemapCollection(collection)) {
		return localizedPath(locale, `${getContentCenter(collection).route}/${slug}/`);
	}
	if (collection === "posts") return localizedPath(locale, `/posts/${slug}/`);
	return localizedPath(locale, `/${slug}/`);
}

function maxDate(values: readonly (string | undefined)[]): string | undefined {
	let latest: string | undefined;
	for (const value of values) {
		if (!value) continue;
		if (!latest || Date.parse(value) > Date.parse(latest)) latest = value;
	}
	return latest;
}

/**
 * Collect all Sitemap-eligible public entries for one allowed collection.
 *
 * The default executor is the frozen `executePublicQuery` adapter, so
 * published + public_claim_status checks run before materialization. Each
 * returned entry is also passed through `isSitemapEligible` at runtime as
 * defense in depth. Locale fallback rows are excluded from localized Sitemap
 * URLs unless they are actual rows in that locale.
 */
export async function collectPublicSitemapEntries(options: {
	readonly collection: SitemapCollection;
	readonly loader?: EmDashCollectionLoader;
	readonly runtime?: readonly RuntimeModuleDefinition[];
	readonly queryExecutor?: PublicQueryExecutor;
	readonly locales?: readonly Locale[];
}): Promise<readonly SitemapEntry[]> {
	if (!isSitemapCollection(options.collection)) return [];
	const runtime = options.runtime ?? resolveModuleRuntime();
	const collection = options.collection;
	if (
		isIndustrySitemapCollection(collection) &&
		!isCenterVisible(collection, runtime)
	) {
		return [];
	}

	const queryExecutor: PublicQueryExecutor =
		options.queryExecutor ??
		((query, loader) =>
			loader
				? executePublicQuery<Record<string, unknown>>(query, loader)
				: executePublicQuery<Record<string, unknown>>(query));
	const locales = options.locales ?? LOCALE_DEFINITIONS.map((definition) => definition.code);
	const seenPaths = new Set<string>();
	const entries: SitemapEntry[] = [];

	for (const locale of locales) {
		let cursor: string | undefined;
		const seenCursors = new Set<string>();
		let pagesFetched = 0;

		while (true) {
			const query: PublicContentQuery = {
				collection,
				locale,
				status: "published",
				limit: SITEMAP_PAGE_SIZE,
				orderBy: { published_at: "desc" },
				...(cursor ? { cursor } : {}),
			};
			const result = await queryExecutor(query, options.loader);
			if (result.error) {
				throw new Error(`SITEMAP_QUERY_FAILED:${collection}`);
			}

			for (const entry of result.entries as readonly ContentEntry<Record<string, unknown>>[]) {
				const data = isRecord(entry.data) ? entry.data : {};
				const actualLocale = entryDataLocale(data);
				if (actualLocale) {
					if (actualLocale !== locale) continue;
				} else if (locale !== DEFAULT_LOCALE) {
					// Legacy/single-locale rows must not be duplicated into every locale Sitemap.
					continue;
				}
				const slug = publicEntrySlug(entry);
				if (!slug) continue;
				const path = sitemapPath(collection, slug, locale);
				if (
					!isSitemapEligible({
						collection,
						status: data.status,
						publicClaimStatus: data.public_claim_status,
						path,
						config: SITE_SEO,
					})
				) {
					continue;
				}
				if (
					isIndustrySitemapCollection(collection) &&
					!isEntryVisibleForCenter(data, collection, runtime)
				) {
					continue;
				}
				if (seenPaths.has(path)) continue;
				seenPaths.add(path);
				const lastModified = normalizeDate(
					data.updated_at ??
						data.updatedAt ??
						data.published_at ??
						data.publishedAt,
				);
				entries.push({
					collection,
					locale,
					slug,
					path,
					...(lastModified ? { lastModified } : {}),
				});
				if (entries.length > SITEMAP_MAX_URLS) {
					throw new Error("SITEMAP_LIMIT_EXCEEDED");
				}
			}

			pagesFetched += 1;
			const nextCursor = result.nextCursor;
			if (!nextCursor) break;
			if (seenCursors.has(nextCursor)) {
				throw new Error("SITEMAP_CURSOR_LOOP");
			}
			if (pagesFetched >= SITEMAP_MAX_PAGES_PER_LOCALE) {
				throw new Error("SITEMAP_PAGINATION_LIMIT");
			}
			seenCursors.add(nextCursor);
			cursor = nextCursor;
		}
	}

	return entries.sort((left, right) => left.path.localeCompare(right.path));
}

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function absoluteUrl(path: string, siteUrl: string): string {
	return new URL(path, `${siteUrl.replace(/\/+$/, "")}/`).href;
}

export function buildSitemapCollectionXml(
	entries: readonly SitemapEntry[],
	siteUrl: string,
): string {
	const lines = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
	];
	for (const entry of entries) {
		lines.push("  <url>");
		lines.push(`    <loc>${escapeXml(absoluteUrl(entry.path, siteUrl))}</loc>`);
		if (entry.lastModified) {
			lines.push(`    <lastmod>${escapeXml(entry.lastModified)}</lastmod>`);
		}
		lines.push("  </url>");
	}
	lines.push("</urlset>");
	return lines.join("\n");
}

export interface SitemapIndexItem {
	readonly collection: SitemapCollection;
	readonly lastModified?: string;
}

export function buildSitemapIndexXml(
	items: readonly SitemapIndexItem[],
	siteUrl: string,
): string {
	const lines = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
	];
	for (const item of items) {
		lines.push("  <sitemap>");
		lines.push(
			`    <loc>${escapeXml(absoluteUrl(`/sitemap-${encodeURIComponent(item.collection)}.xml`, siteUrl))}</loc>`,
		);
		if (item.lastModified) {
			lines.push(`    <lastmod>${escapeXml(item.lastModified)}</lastmod>`);
		}
		lines.push("  </sitemap>");
	}
	lines.push("</sitemapindex>");
	return lines.join("\n");
}

export interface SitemapDocument {
	readonly status: 200 | 404;
	readonly xml: string;
	readonly entries?: readonly SitemapEntry[];
}

export async function buildSitemapCollectionDocument(options: {
	readonly collection: string;
	readonly siteUrl: string;
	readonly loader?: EmDashCollectionLoader;
	readonly runtime?: readonly RuntimeModuleDefinition[];
	readonly queryExecutor?: PublicQueryExecutor;
}): Promise<SitemapDocument> {
	if (!isSitemapCollection(options.collection)) {
		return { status: 404, xml: "<!-- Sitemap not found -->" };
	}
	const entries = await collectPublicSitemapEntries({
		collection: options.collection,
		loader: options.loader,
		runtime: options.runtime,
		queryExecutor: options.queryExecutor,
	});
	if (entries.length === 0) {
		return { status: 404, xml: "<!-- Collection not found or empty -->", entries };
	}
	return {
		status: 200,
		xml: buildSitemapCollectionXml(entries, options.siteUrl),
		entries,
	};
}

export async function buildSitemapIndexDocument(options: {
	readonly siteUrl: string;
	readonly loader?: EmDashCollectionLoader;
	readonly runtime?: readonly RuntimeModuleDefinition[];
	readonly queryExecutor?: PublicQueryExecutor;
}): Promise<SitemapDocument> {
	const items: SitemapIndexItem[] = [];
	for (const collection of SITEMAP_COLLECTIONS) {
		const entries = await collectPublicSitemapEntries({
			collection,
			loader: options.loader,
			runtime: options.runtime,
			queryExecutor: options.queryExecutor,
		});
		if (entries.length === 0) continue;
		items.push({
			collection,
			lastModified: maxDate(entries.map((entry) => entry.lastModified)),
		});
	}
	return {
		status: 200,
		xml: buildSitemapIndexXml(items, options.siteUrl),
	};
}

export interface SitemapEndpointDeps {
	readonly loader?: EmDashCollectionLoader;
	readonly runtime?: readonly RuntimeModuleDefinition[];
	readonly queryExecutor?: PublicQueryExecutor;
	readonly getSiteSettings?: () => Promise<{ readonly url?: string | null }>;
}

interface SitemapEndpointContext {
	readonly params?: Readonly<Record<string, string | undefined>>;
	readonly url: URL;
}

export type SitemapEndpointHandler = (context: SitemapEndpointContext) => Promise<Response>;

async function resolveSiteUrl(deps: SitemapEndpointDeps, requestUrl: URL): Promise<string> {
	const settings = await (deps.getSiteSettings ?? getSiteSettings)();
	const raw = settings.url?.trim() || requestUrl.origin;
	const parsed = new URL(raw);
	return parsed.href.replace(/\/+$/, "");
}

function xmlResponse(body: string, status: number): Response {
	return new Response(body, {
		status,
		headers: {
			"Content-Type": "application/xml; charset=utf-8",
			"Cache-Control": status === 200 ? "public, max-age=300" : "no-store",
		},
	});
}

/**
 * Actual FE-owned Sitemap endpoint factory. EmDash's integration detects the
 * user-defined routes and skips injecting its native Sitemap, avoiding a route
 * collision while retaining the same `/sitemap*.xml` URL contract.
 */
export function createSitemapCollectionEndpoint(
	deps: SitemapEndpointDeps = {},
): SitemapEndpointHandler {
	return async (context: SitemapEndpointContext) => {
		const collection = context.params?.collection;
		if (!collection || !isSitemapCollection(collection)) {
			return xmlResponse("<!-- Sitemap not found -->", 404);
		}
		try {
			const siteUrl = await resolveSiteUrl(deps, context.url);
			const document = await buildSitemapCollectionDocument({
				collection,
				siteUrl,
				loader: deps.loader,
				runtime: deps.runtime,
				queryExecutor: deps.queryExecutor,
			});
			return xmlResponse(document.xml, document.status);
		} catch {
			return xmlResponse("<!-- Failed to generate sitemap -->", 500);
		}
	};
}

export function createSitemapIndexEndpoint(
	deps: SitemapEndpointDeps = {},
): SitemapEndpointHandler {
	return async (context: SitemapEndpointContext) => {
		try {
			const siteUrl = await resolveSiteUrl(deps, context.url);
			const document = await buildSitemapIndexDocument({
				siteUrl,
				loader: deps.loader,
				runtime: deps.runtime,
				queryExecutor: deps.queryExecutor,
			});
			return xmlResponse(document.xml, document.status);
		} catch {
			return xmlResponse("<!-- Failed to generate sitemap index -->", 500);
		}
	};
}
