export const PUBLIC_CACHE_TTL = Object.freeze({
	maxAge: 300,
	swr: 3600,
});

export const PUBLIC_LOCALES = Object.freeze(["zh-cn", "en", "es", "ru", "ar"]);

export const PUBLIC_ROUTE_PATHS = Object.freeze([
	"/",
	"/about",
	"/contact",
	"/privacy",
	"/products",
	"/products/[slug]",
	"/products/category/[slug]",
	"/products/tag/[slug]",
	"/cases",
	"/cases/[slug]",
	"/cases/category/[slug]",
	"/cases/tag/[slug]",
	"/solutions",
	"/solutions/[slug]",
	"/solutions/category/[slug]",
	"/solutions/tag/[slug]",
	"/services",
	"/services/[slug]",
	"/services/category/[slug]",
	"/services/tag/[slug]",
	"/knowledge",
	"/knowledge/[slug]",
	"/knowledge/category/[slug]",
	"/knowledge/tag/[slug]",
]);

export const PRIVATE_ROUTE_PREFIXES = Object.freeze([
	"/_emdash",
	"/api",
	"/_astro",
	"/_actions",
	"/_server_islands",
	"/preview",
	"/login",
	"/auth",
	"/admin",
]);

function localizeRoutePattern(locale, path) {
	if (locale === "zh-cn") return path;
	if (path === "/") return `/${locale}`;
	return `/${locale}${path}`;
}

/**
 * Build explicit public route rules. Private, form, preview, admin, search,
 * filtered, and locale-less system paths are deliberately absent.
 */
export function buildPublicRouteRules() {
	const rules = {};
	for (const locale of PUBLIC_LOCALES) {
		for (const path of PUBLIC_ROUTE_PATHS) {
			rules[localizeRoutePattern(locale, path)] = { ...PUBLIC_CACHE_TTL };
		}
	}
	return rules;
}

export function isPrivateRoutePath(path) {
	return PRIVATE_ROUTE_PREFIXES.some(
		(prefix) => path === prefix || path.startsWith(`${prefix}/`),
	);
}
