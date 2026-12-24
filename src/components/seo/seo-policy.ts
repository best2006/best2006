import seoConfigJson from "../../../site-config/seo.json" with { type: "json" };
import type { PublicCollection } from "../../lib/emdash/types.ts";
import { isClaimGatedCollection } from "../../lib/emdash/query.ts";
import { stripLocalePrefix } from "../../i18n/routing.ts";

export interface SiteSeoConfig {
	readonly robots: {
		readonly default: string;
		readonly search: string;
		readonly filtered: string;
		readonly tag: string;
		readonly categoryDefault: string;
		readonly notFound: string;
		readonly error: string;
	};
	readonly indexing: {
		readonly categoryPolicy: "noindex-by-default";
		readonly auditedIndexableCategories: readonly string[];
		readonly searchIndexable: boolean;
		readonly tagArchivesIndexable: boolean;
		readonly filteredListsIndexable: boolean;
	};
	readonly sitemap: {
		readonly provider: "public-query-adapter";
		readonly adapterRoutes: readonly string[];
		readonly claimGate: string;
		readonly excludedCollections: readonly string[];
		readonly includeTagArchives: boolean;
		readonly includeSearch: boolean;
		readonly includeFilteredVariants: boolean;
	};
}

export const SITE_SEO = seoConfigJson as unknown as SiteSeoConfig;

export type RobotsPageKind =
	| "home"
	| "list"
	| "detail"
	| "category"
	| "tag"
	| "search"
	| "filtered"
	| "notFound"
	| "error"
	| "fixed";

export interface RobotsOptions {
	readonly kind: RobotsPageKind;
	readonly centerId?: string;
	readonly slug?: string;
	readonly config?: SiteSeoConfig;
}

export function isAuditedCategory(
	centerId: string | undefined,
	slug: string | undefined,
	config: SiteSeoConfig = SITE_SEO,
): boolean {
	if (!centerId || !slug) return false;
	return config.indexing.auditedIndexableCategories.includes(`${centerId}:${slug}`);
}

/**
 * Search, filtered lists, tags, not-found, and error pages are always
 * noindex. Category pages remain noindex unless an audited independent page
 * is explicitly listed in site-config/seo.json.
 */
export function getRobotsDirective(options: RobotsOptions): string {
	const config = options.config ?? SITE_SEO;
	switch (options.kind) {
		case "tag":
			return config.robots.tag;
		case "search":
			return config.robots.search;
		case "filtered":
			return config.robots.filtered;
		case "notFound":
			return config.robots.notFound;
		case "error":
			return config.robots.error;
		case "category":
			return isAuditedCategory(options.centerId, options.slug, config)
				? config.robots.default
				: config.robots.categoryDefault;
		case "list":
		case "detail":
		case "home":
		case "fixed":
		default:
			return config.robots.default;
	}
}

/**
 * Safety default for preserved Starter routes that do not explicitly pass a
 * robots value. Only the root `/tag/` and `/category/` families are matched;
 * content-center routes keep their own explicit policies.
 */
export function getSafeDefaultRobots(pathname: string): string | null {
	const cleanPath = stripLocalePrefix((pathname.split(/[?#]/, 1)[0] || "/").trim() || "/");
	if (cleanPath === "/tag" || cleanPath.startsWith("/tag/")) {
		return getRobotsDirective({ kind: "tag" });
	}
	if (cleanPath === "/category" || cleanPath.startsWith("/category/")) {
		return getRobotsDirective({ kind: "category" });
	}
	return null;
}

export interface SitemapEligibilityInput {
	readonly collection: string;
	readonly status: unknown;
	readonly publicClaimStatus?: unknown;
	readonly url?: string;
	readonly path?: string;
	readonly config?: SiteSeoConfig;
}

/**
 * Runtime/public contract used by the FE-owned Sitemap adapter
 * (`components/seo/sitemap.ts`) and tests. It prevents Project, drafts,
 * private evidence, tags, search, and filtered URLs from being eligible.
 */
export function isSitemapEligible(input: SitemapEligibilityInput): boolean {
	const config = input.config ?? SITE_SEO;
	if (input.collection === "projects" || config.sitemap.excludedCollections.includes(input.collection)) {
		return false;
	}
	if (input.status !== "published") return false;
	if (isClaimGatedCollection(input.collection as PublicCollection)) {
		if (input.publicClaimStatus !== "public_approved") return false;
	} else if (
		input.collection !== "posts" &&
		input.collection !== "pages" &&
		!["products", "cases", "solutions", "services", "knowledge"].includes(input.collection)
	) {
		return false;
	}

	const candidate = input.path ?? input.url ?? "";
	if (!candidate) return true;
	const pathOnly = candidate.startsWith("http") ? new URL(candidate).pathname : candidate.split("?")[0] ?? candidate;
	if (pathOnly.startsWith("/projects") || pathOnly.includes("/projects/")) return false;
	if (!config.sitemap.includeTagArchives && pathOnly.includes("/tag/")) return false;
	if (!config.sitemap.includeSearch && pathOnly.startsWith("/search")) return false;
	if (!config.sitemap.includeFilteredVariants && candidate.includes("?")) return false;
	return true;
}
