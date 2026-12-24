import type { MediaValue } from "../../lib/emdash/types.ts";

export type RepeaterImageField = "main_images" | "detail_images";

export interface RepeaterImageLimits {
	readonly min: number;
	readonly max: number;
}

export const REPEATER_IMAGE_LIMITS: Readonly<Record<RepeaterImageField, RepeaterImageLimits>> = {
	main_images: { min: 1, max: 4 },
	// Product content rule is 1–10; an empty detail gallery remains renderable
	// only as an approved exception reported through belowMinimum/empty state.
	detail_images: { min: 1, max: 10 },
};

export interface NormalizedRepeaterImage {
	/** Preserve the complete EmDash MediaValue; never synthesize a {src, alt} shortcut. */
	readonly image: MediaValue;
	readonly alt: string;
	readonly caption: string;
}

export interface NormalizedRepeaterGallery {
	readonly field: RepeaterImageField;
	readonly items: readonly NormalizedRepeaterImage[];
	readonly state: "ready" | "empty" | "error" | "limited";
	readonly rejected: number;
	readonly overflow: number;
	readonly belowMinimum: boolean;
	readonly limits: RepeaterImageLimits;
}

export interface TextRepeaterItem {
	readonly keys: Readonly<Record<string, string>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isUsableMediaValue(value: unknown): value is MediaValue {
	if (!isRecord(value)) return false;
	if (typeof value.id !== "string" || value.id.trim().length === 0) return false;
	if (value.src !== undefined && (typeof value.src !== "string" || value.src.trim().length === 0)) {
		return false;
	}
	if (value.provider !== undefined && typeof value.provider !== "string") return false;
	if (value.width !== undefined && (typeof value.width !== "number" || !Number.isFinite(value.width))) {
		return false;
	}
	if (value.height !== undefined && (typeof value.height !== "number" || !Number.isFinite(value.height))) {
		return false;
	}
	return true;
}

function nonEmptyString(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

/**
 * Normalize a semantic image Repeater (products.main_images 1–4 or
 * products.detail_images 1–10; an approved empty detail exception is reported
 * as belowMinimum rather than turned into a synthetic image). Invalid rows are
 * counted and omitted rather than turned into synthetic media objects.
 * Overflow beyond the schema limit is never rendered.
 */
export function normalizeRepeaterImages(
	rows: unknown,
	field: RepeaterImageField,
): NormalizedRepeaterGallery {
	const limits = REPEATER_IMAGE_LIMITS[field];
	if (rows === undefined || rows === null) {
		return {
			field,
			items: [],
			state: "empty",
			rejected: 0,
			overflow: 0,
			belowMinimum: limits.min > 0,
			limits,
		};
	}
	if (!Array.isArray(rows)) {
		return {
			field,
			items: [],
			state: "error",
			rejected: 1,
			overflow: 0,
			belowMinimum: limits.min > 0,
			limits,
		};
	}

	const valid: NormalizedRepeaterImage[] = [];
	let rejected = 0;
	for (const row of rows) {
		if (!isRecord(row) || !isUsableMediaValue(row.image)) {
			rejected += 1;
			continue;
		}
		valid.push({
			image: row.image,
			alt: nonEmptyString(row.alt) || nonEmptyString(row.image.alt),
			caption: nonEmptyString(row.caption) || nonEmptyString(row.image.caption),
		});
	}

	const overflow = Math.max(0, valid.length - limits.max);
	const items = valid.slice(0, limits.max);
	const state: NormalizedRepeaterGallery["state"] =
		items.length > 0 ? (overflow > 0 ? "limited" : "ready") : rejected > 0 ? "error" : "empty";

	return {
		field,
		items,
		state,
		rejected,
		overflow,
		belowMinimum: items.length < limits.min,
		limits,
	};
}

/** Mapping contract: product list/detail cover falls back to main_images[0], then cover. */
export function selectProductCover(data: unknown): MediaValue | null {
	if (!isRecord(data)) return null;
	const main = normalizeRepeaterImages(data.main_images, "main_images");
	if (main.items[0]) return main.items[0].image;
	if (isUsableMediaValue(data.cover)) return data.cover;
	return null;
}

export function normalizeTextRepeater(
	rows: unknown,
	allowedKeys: readonly string[],
	maxItems = 20,
): readonly TextRepeaterItem[] {
	if (!Array.isArray(rows)) return [];
	const result: TextRepeaterItem[] = [];
	for (const row of rows.slice(0, maxItems)) {
		if (!isRecord(row)) continue;
		const keys: Record<string, string> = {};
		for (const key of allowedKeys) {
			const value = nonEmptyString(row[key]);
			if (value) keys[key] = value;
		}
		if (Object.keys(keys).length > 0) result.push({ keys });
	}
	return result;
}

export function sanitizePublicHref(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const candidate = value.trim();
	if (!candidate || candidate.startsWith("//")) return null;
	if (candidate.startsWith("/") || candidate.startsWith("#")) return candidate;
	try {
		const url = new URL(candidate);
		return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
	} catch {
		return null;
	}
}

export interface PublicSourceItem {
	readonly label: string;
	readonly href: string | null;
}

/** Render only public source labels and safe HTTP(S) links; never evidence refs. */
export function normalizePublicSources(sources: unknown): readonly PublicSourceItem[] {
	if (!Array.isArray(sources)) return [];
	const items: PublicSourceItem[] = [];
	for (const source of sources) {
		if (typeof source === "string") {
			const label = source.trim();
			if (label) items.push({ label, href: null });
			continue;
		}
		if (!isRecord(source)) continue;
		const label =
			nonEmptyString(source.label) || nonEmptyString(source.title) || nonEmptyString(source.name);
		if (!label) continue;
		const rawHref = source.url ?? source.href;
		items.push({
			label,
			href: typeof rawHref === "string" ? sanitizePublicHref(rawHref) : null,
		});
	}
	return items.slice(0, 50);
}
