import { LOCALE_DEFINITIONS, localizedPath } from "../../lib/emdash/locales.ts";
import type { Locale } from "../../lib/emdash/types.ts";
import type { PublicCenterCollection } from "../../lib/content/contracts.ts";
import {
	getContentCenter,
	isPublicCenterCollection,
} from "./catalog.ts";

const PUBLIC_SLUG_RE = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const ULID_LIKE_RE = /^[0-9a-hjkmnp-tv-z]{26}$/i;
const MAX_SLUG_LENGTH = 200;

export interface PublicEntrySlugInput {
	readonly id?: unknown;
	readonly data?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Strip exactly one configured locale prefix from an EmDash address such as
 * `en/door-sign` or `/ar/door-sign`. The result is not yet validated.
 */
export function stripConfiguredLocalePrefix(value: string): string {
	const normalized = value.trim().replace(/^\/+/, "");
	for (const definition of LOCALE_DEFINITIONS) {
		if (normalized === definition.code) return "";
		if (normalized.startsWith(`${definition.code}/`)) {
			return normalized.slice(definition.code.length + 1);
		}
	}
	return normalized;
}

/**
 * Validate and decode a public content or taxonomy slug. Stable public slugs may
 * use lowercase alphanumerics with single hyphen or underscore separators, as
 * required by formal snake_case taxonomy terms. Database ULIDs, paths, encoded
 * path separators, and arbitrary strings are rejected.
 */
export function normalizePublicSlug(value: string | null | undefined): string | null {
	if (typeof value !== "string") return null;
	let decoded: string;
	try {
		decoded = decodeURIComponent(value).trim();
	} catch {
		return null;
	}
	if (!decoded || decoded.length > MAX_SLUG_LENGTH) return null;
	if (ULID_LIKE_RE.test(decoded)) return null;
	if (!PUBLIC_SLUG_RE.test(decoded)) return null;
	return decoded;
}

export function isSafePublicSlug(value: unknown): value is string {
	return normalizePublicSlug(typeof value === "string" ? value : undefined) !== null;
}

/**
 * Resolve the bare public slug from an EmDash ContentEntry.
 *
 * EmDash 1.8.0 sets `entry.id` to `<locale>/<slug>` for non-default locales,
 * while `entry.data.slug` remains the database slug. Always prefer and
 * validate `data.slug`; only fall back to stripping one configured locale
 * prefix from `entry.id` for compatibility with legacy/test entries.
 */
export function publicEntrySlug(entry: PublicEntrySlugInput | null | undefined): string | null {
	if (!entry) return null;
	const data = isRecord(entry.data) ? entry.data : null;
	const dataSlug = data && typeof data.slug === "string" ? normalizePublicSlug(data.slug) : null;
	if (dataSlug) return dataSlug;
	if (typeof entry.id === "string") {
		return normalizePublicSlug(stripConfiguredLocalePrefix(entry.id));
	}
	return null;
}

/** Resolve a bare slug from a search candidate without trusting a prefixed id. */
export function publicSlugFromCandidate(candidate: {
	readonly id?: unknown;
	readonly slug?: unknown;
}): string | null {
	if (typeof candidate.slug === "string") {
		const direct = normalizePublicSlug(candidate.slug);
		if (direct) return direct;
	}
	if (typeof candidate.id === "string") {
		return normalizePublicSlug(stripConfiguredLocalePrefix(candidate.id));
	}
	return null;
}

/** Return the actual stored content locale carried in EmDash entry data, if any. */
export function entryDataLocale(data: unknown): Locale | null {
	if (!isRecord(data) || typeof data.locale !== "string") return null;
	const value = data.locale.trim().toLowerCase();
	for (const definition of LOCALE_DEFINITIONS) {
		if (definition.code.toLowerCase() === value || definition.bcp47.toLowerCase() === value) {
			return definition.code;
		}
	}
	return null;
}

/**
 * Build a localized public detail path exactly once from a validated bare
 * slug. Works for the five content centers and the two Starter public
 * collections, and returns null for unknown collections or invalid slugs.
 */
export function publicEntryPath(
	collection: string,
	entry: PublicEntrySlugInput | null | undefined,
	locale: Locale,
): string | null {
	const slug = publicEntrySlug(entry);
	if (!slug) return null;
	if (isPublicCenterCollection(collection)) {
		return localizedPath(locale, `${getContentCenter(collection).route}/${slug}/`);
	}
	if (collection === "posts") return localizedPath(locale, `/posts/${slug}/`);
	if (collection === "pages") return localizedPath(locale, `/${slug}/`);
	return null;
}

export function starterTaxonomyPath(
	kind: "tag" | "category",
	termSlug: string,
	locale: Locale,
): string | null {
	const slug = normalizePublicSlug(termSlug);
	if (!slug) return null;
	return localizedPath(locale, `/${kind}/${slug}/`);
}

export type PublicInquirySubjectCollection = Exclude<PublicCenterCollection, "knowledge">;

/**
 * Inquiry subject references always use the public bare slug and exclude the
 * knowledge center. Internal Project/evidence identifiers are never accepted.
 */
export function publicInquirySubjectRef(
	collection: PublicCenterCollection,
	entry: PublicEntrySlugInput | null | undefined,
): { readonly collection: PublicInquirySubjectCollection; readonly id: string } | null {
	if (collection === "knowledge") return null;
	const slug = publicEntrySlug(entry);
	if (!slug) return null;
	return { collection, id: slug };
}
