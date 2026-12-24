import {
	getMenuWithCacheHint,
	type CacheHint,
	type Menu,
	type MenuItem,
} from "emdash";

import activeRegistry from "../../industry/active.json" with { type: "json" };
import { LOCALE_DEFINITIONS } from "../emdash/locales.ts";
import type { Locale } from "../emdash/types.ts";

/**
 * Frozen EmDash menu names for the Commercial Theme public shell.
 *
 * Menus are native EmDash menus managed in Admin. The seed input
 * `seed/site-public.seed.json` provides the initial five-locale rows, but the
 * database rows remain the authoritative editable source after initialization.
 */
export const PUBLIC_MENU_NAMES = {
	primary: "primary",
	footerCompany: "footer-company",
	footerContent: "footer-content",
	footerProducts: "footer-products",
	footerServices: "footer-services",
	footerLegal: "footer-legal",
} as const;

export type PublicMenuKey = keyof typeof PUBLIC_MENU_NAMES;
export type PublicMenuName = (typeof PUBLIC_MENU_NAMES)[PublicMenuKey];

export const PUBLIC_MENU_NAME_LIST: readonly PublicMenuName[] = [
	PUBLIC_MENU_NAMES.primary,
	PUBLIC_MENU_NAMES.footerCompany,
	PUBLIC_MENU_NAMES.footerContent,
	PUBLIC_MENU_NAMES.footerProducts,
	PUBLIC_MENU_NAMES.footerServices,
	PUBLIC_MENU_NAMES.footerLegal,
];

interface ActiveCenter {
	readonly collection?: string;
	readonly route?: string;
}

/**
 * First URL segment -> public collection tag. Mirrors the generated industry
 * registry so content-center routes such as `/products/...` depend on the
 * `products` collection cache tag invalidated by EmDash content writes.
 */
const COLLECTION_BY_SEGMENT: Readonly<Record<string, string>> = (() => {
	const map: Record<string, string> = { posts: "posts" };
	for (const center of (activeRegistry as { readonly contentCenters?: readonly ActiveCenter[] })
		.contentCenters ?? []) {
		if (typeof center.collection !== "string" || typeof center.route !== "string") continue;
		const segment = center.route.replace(/^\/+|\/+$/g, "").split("/")[0];
		if (segment) map[segment] = center.collection;
	}
	return map;
})();

function safeMenuUrl(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(trimmed)) return null;
	return trimmed.split(/[?#]/, 1)[0] || "/";
}

/** Strip the configured locale prefix (if any) from a site-relative path. */
function stripLocalePrefix(pathname: string): string {
	const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
	for (const definition of LOCALE_DEFINITIONS) {
		if (!definition.routePrefix) continue;
		if (normalized === definition.routePrefix) return "/";
		if (normalized.startsWith(`${definition.routePrefix}/`)) {
			return normalized.slice(definition.routePrefix.length) || "/";
		}
	}
	return normalized;
}

/**
 * Collect Route Cache dependency tags from resolved EmDash menu items.
 *
 * `getMenuWithCacheHint` only returns `emdash:menu:<name>`, which is invalidated
 * when the menu itself changes. A menu item that resolves to a content entry
 * (for example `/products/door-sign/`) also depends on that entry being
 * published, unpublished, deleted, or re-slugged. EmDash content admin routes
 * purge `[collection, entryId]` tags, so adding the collection tag here makes
 * the page cache entry purge on those content writes too.
 */
export function collectMenuDependencyTags(items: readonly MenuItem[] | null | undefined): string[] {
	const tags = new Set<string>();
	const visit = (list: readonly MenuItem[] | null | undefined): void => {
		if (!Array.isArray(list)) return;
		for (const item of list) {
			if (!item || typeof item !== "object") continue;
			const path = safeMenuUrl(item.url);
			if (path) {
				const stripped = stripLocalePrefix(path);
				const segment = stripped.split("/").filter(Boolean)[0];
				if (segment && Object.hasOwn(COLLECTION_BY_SEGMENT, segment)) {
					const collection = COLLECTION_BY_SEGMENT[segment];
					if (collection) tags.add(collection);
				}
			}
			visit(item.children);
		}
	};
	visit(items);
	return [...tags].sort();
}

export interface PublicMenuLoadResult {
	readonly data: Menu | null;
	readonly cacheHint: CacheHint;
	/** Public collection tags added for content references resolved inside the menu. */
	readonly dependencyTags: readonly string[];
}

export interface PublicMenuQueryOptions {
	readonly locale?: string;
	readonly trailingSlash?: "always" | "never" | "ignore";
}

export type MenuWithCacheHintLoader = (
	name: string,
	options?: PublicMenuQueryOptions,
) => Promise<{ data: Menu | null; cacheHint: CacheHint }>;

/**
 * Load one native EmDash menu with a complete Route Cache hint:
 * - native `emdash:menu:<name>` tag (menu structure/label edits);
 * - collection dependency tags for any content-center URLs resolved in items
 *   (content publish/unpublish/re-slug/delete invalidation).
 *
 * Pages that render the menu must pass the returned `cacheHint` to
 * `Astro.cache.set()` (or merge its `tags`). Pages using the guarded local
 * sample-source branch keep their explicit non-cached path and must not call
 * this loader.
 */
export async function loadPublicMenuWithCacheHint(
	name: PublicMenuName,
	options: PublicMenuQueryOptions = {},
	loader: MenuWithCacheHintLoader = getMenuWithCacheHint,
): Promise<PublicMenuLoadResult> {
	if (!PUBLIC_MENU_NAME_LIST.includes(name)) {
		throw new RangeError(`Unsupported public menu name: ${name}`);
	}
	const result = await loader(name, options);
	const data = result.data ?? null;
	const dependencyTags = collectMenuDependencyTags(data?.items);
	const nativeTags = Array.isArray(result.cacheHint?.tags) ? result.cacheHint.tags : [];
	return {
		data,
		cacheHint: {
			...result.cacheHint,
			tags: [...new Set([...nativeTags, ...dependencyTags])],
		},
		dependencyTags,
	};
}

export interface PublicMenuSet {
	readonly menus: Readonly<Record<PublicMenuName, Menu | null>>;
	readonly cacheHint: CacheHint;
}

/**
 * Load all six public shell menus for a locale. Missing menu rows are returned
 * as `null`; callers decide the explicit development fallback or omit the
 * corresponding production group. No fabricated menu items are generated here.
 */
export async function loadPublicMenuSet(
	locale: Locale,
	loader: MenuWithCacheHintLoader = getMenuWithCacheHint,
): Promise<PublicMenuSet> {
	const entries = await Promise.all(
		PUBLIC_MENU_NAME_LIST.map(async (name) => {
			const result = await loadPublicMenuWithCacheHint(name, { locale }, loader);
			return [name, result] as const;
		}),
	);
	const menuRecord: Record<string, Menu | null> = {};
	const tags = new Set<string>();
	for (const [name, result] of entries) {
		menuRecord[name] = result.data;
		for (const tag of result.cacheHint.tags ?? []) tags.add(tag);
	}
	return {
		menus: menuRecord as Readonly<Record<PublicMenuName, Menu | null>>,
		cacheHint: { tags: [...tags] },
	};
}
