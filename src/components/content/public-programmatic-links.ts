import type { Locale } from "../../lib/emdash/types.ts";
import type { PublicCenterCollection } from "../../lib/content/contracts.ts";
import { localizedPath } from "../../lib/emdash/locales.ts";
import { getContentCenter, getTaxonomyRoute } from "./catalog.ts";

export interface PublicTaxonomyTermReference {
	readonly name: string;
	readonly slug: string;
}

/** Build the canonical archive URL for an assigned taxonomy term. */
export function publicTaxonomyTermHref(
	centerId: PublicCenterCollection,
	term: PublicTaxonomyTermReference,
	locale: Locale,
): string | null {
	const route = getTaxonomyRoute(getContentCenter(centerId), term.name);
	const slug = term.slug.trim();
	if (!route || !slug) return null;
	const path = route.listRoute.replace(/\[slug\]$/, encodeURIComponent(slug)).replace(/\/?$/, "/");
	return localizedPath(locale, path);
}

/** Build a public listing URL for one controlled scalar filter. */
export function publicCenterFilterHref(
	centerId: PublicCenterCollection,
	field: string,
	value: string,
	locale: Locale,
): string | null {
	const center = getContentCenter(centerId);
	const cleanValue = value.trim();
	if (!center.filterFields.includes(field) || !cleanValue) return null;
	const params = new URLSearchParams();
	params.set(`filter.${field}`, cleanValue);
	return `${localizedPath(locale, center.listRoute)}?${params.toString()}`;
}
