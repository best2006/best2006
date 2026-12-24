export type FilterFormEntry = readonly [key: string, value: unknown];

export const FILTER_DESKTOP_MEDIA_QUERY = "(min-width: 60rem)";

function entryValue(value: unknown): string {
	if (value === null || value === undefined) return "";
	return String(value).trim();
}

/**
 * Normalize submitted filter form entries. Empty values are removed before the
 * browser navigates, while valid filters, sort/cursor fields, duplicate keys
 * and URL encoding are preserved.
 */
export function normalizeFilterEntries(entries: Iterable<FilterFormEntry>): URLSearchParams {
	const params = new URLSearchParams();
	for (const [rawKey, rawValue] of entries) {
		const key = rawKey.trim();
		const value = entryValue(rawValue);
		if (!key || value === "") continue;
		params.append(key, value);
	}
	return params;
}

export function buildNormalizedFilterUrl(
	actionPath: string,
	entries: Iterable<FilterFormEntry>,
	hash = "",
): string {
	const params = normalizeFilterEntries(entries);
	const query = params.toString();
	const fragment = hash ? (hash.startsWith("#") ? hash : `#${hash}`) : "";
	if (!query) return `${actionPath}${fragment}`;
	const separator = actionPath.includes("?") ? "&" : "?";
	return `${actionPath}${separator}${query}${fragment}`;
}

export function shouldOpenFilterDisclosure(
	viewportWidthPx: number,
	rootFontSizePx = 16,
): boolean {
	return viewportWidthPx >= 60 * rootFontSizePx;
}
