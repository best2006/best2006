import { getEmDashCollection } from "emdash";
import { loadPublicCenterEntry } from "../../components/content/public-query.ts";
import { getContentCenter } from "../../components/content/catalog.ts";
import { normalizePublicSlug, publicEntryPath } from "../../components/content/routing.ts";
import { getLocaleDefinition } from "../emdash/locales.ts";
import type { CacheHint, Locale } from "../emdash/types.ts";
import { resolveModuleRuntime } from "../../theme/module-visibility.ts";
import type { PublicCenterCollection } from "./contracts.ts";
import { selectProductCover } from "../../components/content/repeater.ts";

export const HOME_HERO_SLIDE_LIMIT = 5;

export type HomeHeroSlideKind = "case" | "product" | "solution" | "knowledge" | "custom";

export interface HomeHeroSlideImage {
	readonly src: string;
	readonly alt: string;
	readonly width?: number;
	readonly height?: number;
}

export interface HomeHeroSlide {
	readonly id: string;
	readonly kind: HomeHeroSlideKind;
	readonly title: string;
	readonly excerpt: string;
	readonly href: string | null;
	readonly image: HomeHeroSlideImage;
}

export interface HomeHeroSlidesLoadResult {
	readonly items: readonly HomeHeroSlide[];
	readonly cacheHint: CacheHint;
	readonly error?: Error;
}

const SOURCE_TYPE_MAP: Readonly<
	Record<string, { readonly kind: Exclude<HomeHeroSlideKind, "custom">; readonly collection: PublicCenterCollection }>
> = {
	"工程案例": { kind: "case", collection: "cases" },
	"产品中心": { kind: "product", collection: "products" },
	"解决方案": { kind: "solution", collection: "solutions" },
	"知识中心": { kind: "knowledge", collection: "knowledge" },
	// Accept the stored codes as a convenience if content is edited through the API.
	case: { kind: "case", collection: "cases" },
	product: { kind: "product", collection: "products" },
	solution: { kind: "solution", collection: "solutions" },
	knowledge: { kind: "knowledge", collection: "knowledge" },
};

const CUSTOM_SOURCE_TYPE = "自定义";

function asRecord(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function text(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function safeNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function isSafeMediaPath(value: string): boolean {
	if (value.startsWith("/") && !value.startsWith("//")) return true;
	try {
		const url = new URL(value);
		return url.protocol === "https:" || url.protocol === "http:";
	} catch {
		return false;
	}
}

function safeLink(value: unknown): string | null {
	const candidate = text(value);
	if (!candidate) return null;
	if (candidate.startsWith("/") && !candidate.startsWith("//")) return candidate;
	try {
		const url = new URL(candidate);
		return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
	} catch {
		return null;
	}
}

function parseImage(value: unknown, fallbackAlt: string): HomeHeroSlideImage | null {
	const record = asRecord(value);
	const src = text(record.src) || text(record.url);
	if (!src || !isSafeMediaPath(src)) return null;
	const width = safeNumber(record.width);
	const height = safeNumber(record.height);
	return {
		src,
		alt: text(record.alt) || text(record.caption) || fallbackAlt,
		...(width ? { width } : {}),
		...(height ? { height } : {}),
	};
}

function normalizeSlug(value: string, collection: PublicCenterCollection): string | null {
	const raw = value.trim();
	if (!raw) return null;

	let pathname = raw;
	if (/^https?:\/\//i.test(raw)) {
		try {
			pathname = new URL(raw).pathname;
		} catch {
			return null;
		}
	}
	if (!pathname.startsWith("/")) return normalizePublicSlug(raw);

	let segments: string[];
	try {
		segments = pathname.split("/").filter(Boolean).map(decodeURIComponent);
	} catch {
		return null;
	}

	const localePrefixes = new Set(
		["zh-cn", "en", "es", "ru", "ar"].map((code) =>
			getLocaleDefinition(code as Locale).routePrefix.replaceAll("/", ""),
		),
	);
	localePrefixes.delete("");
	if (segments[0] && localePrefixes.has(segments[0].toLowerCase())) segments.shift();

	const routeSegments = getContentCenter(collection).route.split("/").filter(Boolean);
	if (routeSegments.every((segment, index) => segments[index] === segment)) {
		segments = segments.slice(routeSegments.length);
	}
	return segments.length === 1 ? normalizePublicSlug(segments[0]) : null;
}

function errorResult(error: unknown): HomeHeroSlidesLoadResult {
	return {
		items: [],
		cacheHint: { tags: [] },
		error: error instanceof Error ? error : new Error(String(error)),
	};
}

/**
 * Load the editor-curated homepage hero carousel.
 *
 * A slide may point at an existing public case/product/solution/knowledge
 * entry by type and link/slug. Linked title, excerpt, cover and href are
 * resolved through the public content adapter so unpublished, unpublished-
 * claim, or module-disabled content disappears from the carousel.
 */
export async function loadHomeHeroSlides(locale: Locale): Promise<HomeHeroSlidesLoadResult> {
	try {
		const result = await getEmDashCollection("home_hero_slides", {
			status: "published",
			limit: 12,
			locale: "zh-cn",
			orderBy: { sort_order: "asc" },
		});
		const tags = new Set(result.cacheHint?.tags ?? []);
		const runtime = resolveModuleRuntime();
		const items: HomeHeroSlide[] = [];

		for (const entry of result.entries) {
			if (items.length >= HOME_HERO_SLIDE_LIMIT) break;
			const data = asRecord(entry.data);
			const sourceType = text(data.source_type);
			const target = SOURCE_TYPE_MAP[sourceType];
			const isCustom = sourceType === CUSTOM_SOURCE_TYPE;
			if (!target && !isCustom) continue;

			let linked: { id: string; data: unknown } | null = null;
			if (target) {
				const sourceRef = text(data.source_ref);
				if (sourceRef) {
					const slug = normalizeSlug(sourceRef, target.collection);
					if (!slug) continue;
					const lookup = await loadPublicCenterEntry({
						centerId: target.collection,
						slug,
						locale,
						runtime,
					});
					for (const tag of lookup.cacheHint?.tags ?? []) tags.add(tag);
					if (lookup.status !== "ready" || !lookup.entry) continue;
					linked = { id: lookup.entry.id, data: lookup.entry.data };
				}
			}

			const linkedData = linked ? asRecord(linked.data) : {};
			const title = text(data.headline) || text(linkedData.title) || text(data.title);
			if (!title) continue;
			const excerpt = text(data.excerpt) || text(linkedData.excerpt);
			const linkedCover = target?.collection === "products" ? selectProductCover(linkedData) : linkedData.cover;
			const image = parseImage(data.image, title) || parseImage(linkedCover, title);
			if (!image) continue;

			const linkedHref = target && linked ? publicEntryPath(target.collection, linked, locale) : null;
			const href = safeLink(data.link_url) ?? linkedHref;
			items.push({
				id: entry.id,
				kind: target?.kind ?? "custom",
				title,
				excerpt,
				href,
				image,
			});
		}

		return {
			items,
			cacheHint: {
				...(result.cacheHint ?? {}),
				tags: [...tags],
			},
			...(result.error ? { error: result.error } : {}),
		};
	} catch (error) {
		return errorResult(error);
	}
}
