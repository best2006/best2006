import type { ContentEntry, MediaValue } from "../../lib/emdash/types.ts";
import type { PublicCenterCollection } from "../../lib/content/contracts.ts";
import { isUsableMediaValue, selectProductCover } from "./repeater.ts";
import { publicEntrySlug } from "./routing.ts";

export const NEVER_RENDER_FIELDS = new Set([
	"project",
	"projects",
	"project_cases",
	"project_no",
	"internal_notes",
	"client_contact",
	"site_address",
	"contract_refs",
	"evidence_refs",
	"image_authorization_refs",
	"independent_source_evidence_refs",
	"independent_source_policy_ref",
	"independent_source_approved",
	"authorization_scope",
	"source_owner",
	"reviewer",
	"verified_at",
	"expires_at",
	"public_claim_status",
	"content_origin",
	"redaction_completed",
	"certifications",
]);

export interface PublicCardModel {
	readonly slug: string;
	readonly title: string;
	readonly excerpt: string;
	readonly media: MediaValue | null;
	readonly publishedAt: Date | null;
	readonly updatedAt: Date | null;
	readonly primaryModule: string | null;
	readonly articleType: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanText(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function parseDate(value: unknown): Date | null {
	if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
	if (typeof value === "string" || typeof value === "number") {
		const parsed = new Date(value);
		return Number.isNaN(parsed.getTime()) ? null : parsed;
	}
	return null;
}

export function toPublicCard(
	entry: ContentEntry<Record<string, unknown>>,
	center: PublicCenterCollection,
): PublicCardModel {
	const data = isRecord(entry.data) ? entry.data : {};
	const slug = publicEntrySlug(entry) ?? "";
	const media =
		center === "products"
			? selectProductCover(data)
			: isUsableMediaValue(data.cover)
				? data.cover
				: null;

	return {
		slug,
		title: cleanText(data.title) || slug || entry.id,
		excerpt: cleanText(data.excerpt),
		media,
		publishedAt: parseDate(data.published_at ?? data.publishedAt),
		updatedAt: parseDate(data.updated_at ?? data.updatedAt),
		primaryModule: cleanText(data.primary_module) || null,
		articleType: cleanText(data.article_type) || null,
	};
}

export interface PublicSearchSummary {
	readonly slug: string;
	readonly title: string;
	readonly excerpt: string;
	readonly media: MediaValue | null;
	readonly publishedAt: Date | null;
}

/** Strip to a closed set of public summary fields for search and list surfaces. */
export function toPublicSearchSummary(entry: ContentEntry<Record<string, unknown>>): PublicSearchSummary {
	const data = isRecord(entry.data) ? entry.data : {};
	const slug = publicEntrySlug(entry) ?? "";
	const media = isUsableMediaValue(data.featured_image)
		? data.featured_image
		: isUsableMediaValue(data.cover)
			? data.cover
			: selectProductCover(data);
	return {
		slug,
		title: cleanText(data.title) || slug || entry.id,
		excerpt: cleanText(data.excerpt),
		media,
		publishedAt: parseDate(data.published_at ?? data.publishedAt),
	};
}

export function publicDataKeys(data: unknown): readonly string[] {
	return isRecord(data) ? Object.keys(data) : [];
}
