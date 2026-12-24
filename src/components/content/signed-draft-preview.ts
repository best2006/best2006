import {
	getEmDashEntry,
	getRequestContext,
	type CacheHint,
	type ContentEntry,
	type EmDashRequestContext,
} from "emdash";
import type { Locale } from "../../lib/emdash/types.ts";
import { publicEntrySlug } from "./routing.ts";

const SIGNED_DRAFT_COLLECTIONS = [
	"products",
	"cases",
	"solutions",
	"services",
	"knowledge",
] as const;

export type SignedDraftPreviewCollection = (typeof SIGNED_DRAFT_COLLECTIONS)[number];

const ORIGIN_LABELS: Readonly<Record<string, string>> = {
	enterprise_authored: "企业撰写",
	ai_assisted_draft: "AI 辅助草稿",
	demo_draft: "DEMO 示例草稿",
	template_draft: "模板草稿",
};

export interface SignedDraftPreviewMeta {
	readonly contentOrigin: string;
	readonly contentOriginLabel: string;
	readonly mediaLabel: string;
	readonly mediaDisclaimer: string;
}

export interface SignedDraftPreviewState {
	readonly collection: SignedDraftPreviewCollection;
	readonly entry: ContentEntry<Record<string, unknown>>;
	readonly meta: SignedDraftPreviewMeta;
	readonly fallbackLocale?: string;
	readonly cacheHint?: CacheHint;
}

export interface SignedDraftEntryLoadOptions {
	readonly collection: SignedDraftPreviewCollection;
	readonly slug: string;
	readonly locale: Locale;
}

export interface SignedDraftEntryReadResult {
	readonly entry: ContentEntry<Record<string, unknown>> | null;
	readonly isPreview: boolean;
	readonly error?: Error;
	readonly fallbackLocale?: string;
	readonly cacheHint?: CacheHint;
}

export interface SignedDraftEntryDependencies {
	readonly readContext?: () =>
		| Pick<EmDashRequestContext, "preview">
		| undefined;
	readonly readEntry?: (
		collection: SignedDraftPreviewCollection,
		slug: string,
		options: { readonly locale: Locale },
	) => Promise<SignedDraftEntryReadResult>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	if (!isRecord(value)) return false;
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function cleanText(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function isSignedDraftCollection(value: unknown): value is SignedDraftPreviewCollection {
	return (
		typeof value === "string" &&
		(SIGNED_DRAFT_COLLECTIONS as readonly string[]).includes(value)
	);
}

function hasAiIllustrationLabel(value: string): boolean {
	return /ai\s*示意/i.test(value);
}

/**
 * Read the bare, EmDash entry-scoped preview context placed in ALS by the
 * installed middleware. This function never verifies or parses a token.
 */
export async function loadSignedDraftEntry(
	options: SignedDraftEntryLoadOptions,
	dependencies: SignedDraftEntryDependencies = {},
): Promise<SignedDraftPreviewState | null> {
	if (!isSignedDraftCollection(options.collection)) return null;

	const requestContext = (dependencies.readContext ?? getRequestContext)();
	const preview = requestContext?.preview;
	if (!preview || preview.collection !== options.collection) return null;

	const readEntry =
		dependencies.readEntry ??
		((collection: SignedDraftPreviewCollection, slug: string, readOptions: { readonly locale: Locale }) =>
			getEmDashEntry<string, Record<string, unknown>>(collection, slug, readOptions));
	const result = await readEntry(options.collection, options.slug, {
		locale: options.locale,
	});
	if (result.error) throw result.error;

	// EmDash returns isPreview=true only after its middleware verified the
	// signed token. A mismatched draft entry produces a null entry here.
	if (!result.isPreview || !result.entry) return null;
	const entrySlug = publicEntrySlug(result.entry);
	const entryData = isRecord(result.entry.data) ? result.entry.data : null;
	const entryDatabaseId = entryData ? cleanText(entryData.id) : "";
	// Backend contract: preview.id is the entry database ULID only. Neither
	// ContentEntry.id (a slug) nor the route slug may authorize a preview.
	if (
		!entryDatabaseId ||
		entryDatabaseId !== preview.id ||
		entrySlug !== options.slug
	) {
		return null;
	}

	return {
		collection: options.collection,
		entry: result.entry,
		meta: resolveSignedDraftPreviewMeta(result.entry.data),
		...(result.fallbackLocale !== undefined
			? { fallbackLocale: result.fallbackLocale }
			: {}),
		...(result.cacheHint ? { cacheHint: result.cacheHint } : {}),
	};
}

/**
 * Build the fixed draft-origin labels shown on a signed preview render.
 * zh-cn is the primary notice language; other locales intentionally reuse it
 * instead of inventing unapproved translations.
 */
export function resolveSignedDraftPreviewMeta(data: unknown): SignedDraftPreviewMeta {
	const rawOrigin =
		isRecord(data) && typeof data.content_origin === "string"
			? data.content_origin.trim().toLowerCase()
			: "";
	const contentOrigin = rawOrigin || "unlabeled";
	const originName = rawOrigin
		? (ORIGIN_LABELS[rawOrigin] ?? "未标注来源")
		: "未标注";
	const contentOriginLabel = rawOrigin
		? `${originName}（${rawOrigin}）`
		: originName;
	const mediaLabel =
		rawOrigin === "demo_draft" || rawOrigin === "ai_assisted_draft"
			? "AI 示意"
			: "草稿示意";
	return {
		contentOrigin,
		contentOriginLabel,
		mediaLabel,
		mediaDisclaimer:
			"图片 alt/caption 已按内容来源标注；标注“AI 示意”的图片不得作为加工、施工或安全依据。",
	};
}

export function ensureSignedDraftMediaLabel(value: unknown, label: string): string {
	const text = cleanText(value);
	const resolvedLabel = cleanText(label) || "草稿示意";
	if (!text) return resolvedLabel;
	if (text.includes(resolvedLabel) || hasAiIllustrationLabel(text)) return text;
	return `${resolvedLabel}：${text}`;
}

function decorateMediaObject(value: unknown, label: string): unknown {
	if (!isPlainRecord(value)) return value;
	const media = { ...value };
	if ("alt" in media || "caption" in media) {
		media.alt = ensureSignedDraftMediaLabel(media.alt, label);
		media.caption = ensureSignedDraftMediaLabel(media.caption, label);
	}
	return media;
}

function decorateRepeaterRows(value: unknown, label: string): unknown {
	if (!Array.isArray(value)) return value;
	return value.map((row) => {
		if (!isPlainRecord(row)) return row;
		const decorated = { ...row };
		if (isPlainRecord(row.image)) {
			decorated.image = decorateMediaObject(row.image, label);
		}
		decorated.alt = ensureSignedDraftMediaLabel(
			row.alt ?? (isPlainRecord(row.image) ? row.image.alt : undefined),
			label,
		);
		decorated.caption = ensureSignedDraftMediaLabel(
			row.caption ?? (isPlainRecord(row.image) ? row.image.caption : undefined),
			label,
		);
		return decorated;
	});
}

function decorateImageBlock(value: Record<string, unknown>, label: string): Record<string, unknown> {
	return {
		...value,
		alt: ensureSignedDraftMediaLabel(value.alt, label),
		caption: ensureSignedDraftMediaLabel(value.caption, label),
	};
}

function decoratePortableValue(value: unknown, label: string): unknown {
	if (Array.isArray(value)) return value.map((item) => decoratePortableValue(item, label));
	if (!isPlainRecord(value)) return value;

	const type = typeof value._type === "string" ? value._type : "";
	if (type === "image") return decorateImageBlock(value, label);

	const decorated: Record<string, unknown> = {};
	for (const [key, child] of Object.entries(value)) {
		if (type === "gallery" && key === "images" && Array.isArray(child)) {
			decorated[key] = child.map((item) =>
				isPlainRecord(item) ? decorateImageBlock(item, label) : item,
			);
			continue;
		}
		decorated[key] = decoratePortableValue(child, label);
	}
	return decorated;
}

/**
 * Return a shallow media-decorated copy for signed draft rendering. The
 * original entry data remains untouched and non-media fields retain their
 * existing shape and values.
 */
export function decorateSignedDraftData(
	data: Record<string, unknown>,
	label: string,
): Record<string, unknown> {
	const decorated: Record<string, unknown> = { ...data };
	for (const key of ["cover", "featured_image", "featuredImage"]) {
		if (key in decorated) decorated[key] = decorateMediaObject(decorated[key], label);
	}
	for (const key of ["main_images", "detail_images"]) {
		if (key in decorated) decorated[key] = decorateRepeaterRows(decorated[key], label);
	}
	for (const key of ["body", "content"]) {
		if (key in decorated) decorated[key] = decoratePortableValue(decorated[key], label);
	}
	return decorated;
}

export function readPreparedSignedDraftPreview(preflight: unknown): SignedDraftPreviewState | null {
	if (!isRecord(preflight)) return null;
	const state = preflight.signedDraftPreview;
	if (!isRecord(state)) return null;
	const collection = state.collection;
	if (!isSignedDraftCollection(collection) || !("entry" in state) || !isRecord(state.meta)) {
		return null;
	}
	return state as unknown as SignedDraftPreviewState;
}

export function applySignedDraftCachePolicy(
	cache: { set(value: false): unknown } | undefined,
	preview: SignedDraftPreviewState | null,
): void {
	if (preview) cache?.set(false);
}
