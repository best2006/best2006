import { getSiteSettingsWithCacheHint } from "emdash";
import { loadPublicMenuSet, type PublicMenuSet } from "../../lib/content/public-menus.ts";
import type { Locale } from "../../lib/emdash/types.ts";
import { PREVIEW_FIXTURE_ENABLED } from "../commercial/runtime-mode.ts";

interface CacheHintLike {
	tags?: string[];
}

export interface PublicShellCache {
	readonly enabled?: boolean;
	set(input: CacheHintLike | false): void;
}

interface PublicShellCacheDependencies {
	readonly loadSettings: () => Promise<{ readonly cacheHint: CacheHintLike }>;
	readonly loadMenus: (locale: Locale) => Promise<Pick<PublicMenuSet, "cacheHint">>;
}

export interface PublicShellCacheTarget {
	readonly method: string;
	readonly pathname: string;
	readonly locale: Locale;
	readonly cache: PublicShellCache | undefined;
}

const PRIVATE_PUBLIC_SHELL_PREFIX =
	/^\/(?:_emdash|api|_astro|_actions|_server_islands|preview|login|auth|admin)(?:\/|$)/;

const DEFAULT_DEPENDENCIES: PublicShellCacheDependencies = {
	loadSettings: getSiteSettingsWithCacheHint,
	loadMenus: (locale) => loadPublicMenuSet(locale),
};

export function shouldRegisterPublicShellCache(method: string, pathname: string): boolean {
	const normalizedMethod = method.toUpperCase();
	return (
		(normalizedMethod === "GET" || normalizedMethod === "HEAD") &&
		!PRIVATE_PUBLIC_SHELL_PREFIX.test(pathname)
	);
}

/**
 * Register settings/menu hints before Astro starts streaming the page.
 * Layout-level Astro.cache.set calls run after cache headers have already been
 * applied by the streaming pipeline, so shared tags must be seeded here;
 * page-level hints then accumulate onto the same request cache instance.
 */
export async function registerPublicShellCache(
	target: PublicShellCacheTarget,
	dependencies: PublicShellCacheDependencies = DEFAULT_DEPENDENCIES,
): Promise<boolean> {
	if (
		PREVIEW_FIXTURE_ENABLED ||
		!target.cache?.enabled ||
		!shouldRegisterPublicShellCache(target.method, target.pathname)
	) {
		return false;
	}
	try {
		const [settingsResult, menuSet] = await Promise.all([
			dependencies.loadSettings(),
			dependencies.loadMenus(target.locale),
		]);
		target.cache.set(settingsResult.cacheHint);
		target.cache.set(menuSet.cacheHint);
		return true;
	} catch {
		// Cache hints are best-effort and must never turn a renderable public
		// page into a 500. The page body still performs its own data loading.
		return false;
	}
}
