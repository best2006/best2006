import type { TaxonomyTerm } from "emdash";
import { flattenTaxonomyTerms } from "./taxonomy.ts";
import {
	loadCommercialEntry,
	loadCommercialTaxonomyTerms,
} from "../commercial/public-source.ts";
import {
	getContentCenter,
	getTaxonomyRoute,
} from "./catalog.ts";
import type { PublicEntryLoadResult } from "./public-query.ts";
import {
	normalizePublicSlug,
	publicEntrySlug,
} from "./routing.ts";
import { resolveRequestLocale } from "../../i18n/routing.ts";
import { localizedPath } from "../../lib/emdash/locales.ts";
import type { PublicCenterCollection } from "../../lib/content/contracts.ts";
import type { CacheHint, Locale } from "../../lib/emdash/types.ts";
import type { SignedDraftPreviewState } from "./signed-draft-preview.ts";
import {
	isCenterVisible,
	resolveModuleRuntime,
} from "../../theme/module-visibility.ts";

// Source tests import this module directly without Vite's import.meta.env shim.
const runtimeMeta = import.meta as unknown as {
	env?: Record<string, string | undefined>;
};
if (runtimeMeta.env === undefined) runtimeMeta.env = {};

export type ContentCenterPageStatus = 200 | 404 | 500;

export interface ContentCenterRouteContext {
	readonly params: Record<string, string | undefined>;
	readonly url: URL;
	readonly originPathname?: string | null;
	readonly currentLocale?: string | null;
	readonly response: { status?: number };
}

export interface ContentCenterDetailPreflight {
	readonly centerId: PublicCenterCollection;
	readonly center: ReturnType<typeof getContentCenter>;
	readonly locale: Locale;
	readonly runtime: ReturnType<typeof resolveModuleRuntime>;
	readonly slug: string | null;
	readonly lookup: PublicEntryLoadResult;
	readonly publicSlug: string | null;
	readonly status: ContentCenterPageStatus;
	readonly signedDraftPreview?: SignedDraftPreviewState;
}

export interface ContentCenterListRouteOptions {
	readonly centerId: PublicCenterCollection;
	readonly archiveType?: "category" | "tag";
	readonly taxonomyName?: string;
}

export interface ContentCenterListPreflight {
	readonly centerId: PublicCenterCollection;
	readonly center: ReturnType<typeof getContentCenter>;
	readonly locale: Locale;
	readonly runtime: ReturnType<typeof resolveModuleRuntime>;
	readonly archiveType?: "category" | "tag";
	readonly taxonomyName?: string;
	readonly centerVisible: boolean;
	readonly slug: string | null;
	readonly taxonomyTerms: readonly TaxonomyTerm[];
	readonly taxonomyCacheHint?: CacheHint;
	readonly activeTerm: TaxonomyTerm | null;
	readonly archivePath: string | null;
	readonly invalidArchive: boolean;
	readonly status: ContentCenterPageStatus;
}

function resolveLocale(context: ContentCenterRouteContext): Locale {
	return resolveRequestLocale({
		originPathname: context.originPathname,
		currentLocale: context.currentLocale,
		url: context.url,
	});
}

/**
 * Resolve detail-page not-found/error state before Astro constructs the
 * streaming Response. Writing Astro.response.status from a child layout is too
 * late in production SSR because the Response has already been created as 200.
 */
export async function prepareContentCenterDetailRoute(
	context: ContentCenterRouteContext,
	centerId: PublicCenterCollection,
): Promise<ContentCenterDetailPreflight> {
	const locale = resolveLocale(context);
	const runtime = resolveModuleRuntime();
	const center = getContentCenter(centerId);
	const slug = normalizePublicSlug(context.params.slug);
	let lookup: PublicEntryLoadResult | null = null;
	let publicSlug: string | null = null;
	let signedDraftPreview: SignedDraftPreviewState | undefined;

	if (import.meta.env.PUBLIC_SIGNED_DRAFT_PREVIEW === "1" && slug) {
		const previewModule = await import("./signed-draft-preview.ts");
		const preview = await previewModule.loadSignedDraftEntry({
			collection: center.collection,
			slug,
			locale,
		});
		if (preview) {
			signedDraftPreview = preview;
			publicSlug = publicEntrySlug(preview.entry) ?? slug;
			lookup = {
				status: "ready",
				center,
				entry: preview.entry,
				...(preview.fallbackLocale !== undefined
					? { fallbackLocale: preview.fallbackLocale }
					: {}),
				...(preview.cacheHint ? { cacheHint: preview.cacheHint } : {}),
			};
			previewModule.applySignedDraftCachePolicy(
				(
					context as ContentCenterRouteContext & {
						readonly cache?: { set(value: false): unknown };
					}
				).cache,
				preview,
			);
		}
	}
	if (!lookup) {
		lookup = slug
			? await loadCommercialEntry({
					centerId,
					slug,
					locale,
					runtime,
				})
			: {
					status: "not-found",
					center,
				};
		publicSlug =
			lookup.status === "ready" && lookup.entry ? publicEntrySlug(lookup.entry) : null;
	}
	const status: ContentCenterPageStatus =
		lookup.status === "error"
			? 500
			: lookup.status === "ready" && publicSlug
				? 200
				: 404;

	return {
		centerId,
		center,
		locale,
		runtime,
		slug,
		lookup,
		publicSlug,
		status,
		...(signedDraftPreview ? { signedDraftPreview } : {}),
	};
}

/**
 * Preflight list/archive routes at the top-level page so invalid archives and
 * disabled centers return real 404 responses in streaming production SSR. The
 * validated archive terms and shell state are reused by ContentCenterListPage.
 */
export async function prepareContentCenterListRoute(
	context: ContentCenterRouteContext,
	options: ContentCenterListRouteOptions,
): Promise<ContentCenterListPreflight> {
	const { centerId, archiveType, taxonomyName } = options;
	const locale = resolveLocale(context);
	const runtime = resolveModuleRuntime();
	const center = getContentCenter(centerId);
	const centerVisible = isCenterVisible(centerId, runtime);
	let slug: string | null = null;
	let taxonomyTerms: TaxonomyTerm[] = [];
	let taxonomyCacheHint: CacheHint | undefined;
	let activeTerm: TaxonomyTerm | null = null;
	let archivePath: string | null = null;
	let invalidArchive = false;

	if (archiveType) {
		const expectedTaxonomy =
			archiveType === "tag"
				? "tag"
				: center.taxonomies.find((taxonomy) => taxonomy !== "tag");
		const taxonomyRoute = expectedTaxonomy
			? getTaxonomyRoute(center, expectedTaxonomy)
			: undefined;
		if (
			!taxonomyName ||
			!expectedTaxonomy ||
			taxonomyName !== expectedTaxonomy ||
			!taxonomyRoute
		) {
			invalidArchive = true;
		} else {
			slug = normalizePublicSlug(context.params.slug);
			if (!slug) {
				invalidArchive = true;
			} else {
				const termsResult = await loadCommercialTaxonomyTerms(taxonomyName, {
					locale,
					includeCounts: false,
				});
				taxonomyTerms = [...termsResult.data];
				taxonomyCacheHint = termsResult.cacheHint;
				activeTerm = flattenTaxonomyTerms(taxonomyTerms).find((term) => term.slug === slug) ?? null;
				archivePath = localizedPath(
					locale,
					`${taxonomyRoute.listRoute.replace(/\[slug\]$/, slug)}/`,
				);
				if (!activeTerm) invalidArchive = true;
			}
		}
	} else {
		const categoryTaxonomy = center.taxonomies.find((taxonomy) => taxonomy !== "tag");
		if (categoryTaxonomy) {
			const termsResult = await loadCommercialTaxonomyTerms(categoryTaxonomy, {
				locale,
				includeCounts: false,
			});
			taxonomyTerms = [...termsResult.data];
			taxonomyCacheHint = termsResult.cacheHint;
		}
	}

	const status: ContentCenterPageStatus =
		!centerVisible || invalidArchive ? 404 : 200;
	return {
		centerId,
		center,
		locale,
		runtime,
		archiveType,
		taxonomyName,
		centerVisible,
		slug,
		taxonomyTerms,
		taxonomyCacheHint,
		activeTerm,
		archivePath,
		invalidArchive,
		status,
	};
}

export function applyContentCenterResponseStatus(
	context: ContentCenterRouteContext,
	status: ContentCenterPageStatus,
): void {
	if (status !== 200) {
		context.response.status = status;
	}
}
