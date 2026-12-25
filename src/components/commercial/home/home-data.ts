import {
	HOME_CTA_BUTTON_VARIANTS,
	HOME_SECTION_COMPONENT_IDS,
	loadPublicHomeLayout,
	type HomeCtaButton,
	type HomeCtaButtonVariant,
	type HomeCtaLink,
	type HomeCtaSectionVariant,
	type HomeHeroVariant,
	type HomeLayoutVariant,
	type HomeSectionComponentId,
	type PublicHomeLayout,
	type PublicHomeSection,
	type ResolvedLocalizedText,
} from "../../../lib/content/public-home.ts";
import type { PublicCenterCollection } from "../../../lib/content/contracts.ts";
import type { ContentEntry, Locale } from "../../../lib/emdash/types.ts";
import { localizedPath } from "../../../lib/emdash/locales.ts";
import { createTranslator } from "../../../i18n/index.ts";
import { normalizeNavigationHref } from "../../../i18n/routing.ts";
import {
	centerDescriptionKey,
	centerTitleKey,
	getContentCenter,
	isPublicCenterCollection,
} from "../../content/catalog.ts";
import type {
	ExecutePublicListOptions,
	LoadPublicEntryOptions,
	PublicEntryLoadResult,
	PublicListResult,
} from "../../content/public-query.ts";
import {
	isCenterVisible,
	type RuntimeModuleDefinition,
} from "../../../theme/module-visibility.ts";
import {
	loadCommercialEntry,
	runCommercialListQuery,
} from "../public-source.ts";
import { loadCmsClientLogos } from "../../../lib/content/cms-client-logos.ts";
import { loadHomeHeroSlides } from "../../../lib/content/home-hero-slides.ts";

export type HomeRendererKind =
	| "hero"
	| "modules"
	| "products"
	| "services"
	| "solutions"
	| "cases"
	| "knowledge"
	| "capabilities"
	| "cta";

export const HOME_RENDERER_BY_COMPONENT: Readonly<Record<HomeSectionComponentId, HomeRendererKind>> = {
	"home.hero": "hero",
	"home.modules": "modules",
	"home.products": "products",
	"home.services": "services",
	"home.solutions": "solutions",
	"home.cases": "cases",
	"home.knowledge": "knowledge",
	"home.capabilities": "capabilities",
	"home.cta": "cta",
};

const RENDERABLE_COMPONENTS = new Set<string>(HOME_SECTION_COMPONENT_IDS);
const CTA_VARIANTS = new Set<string>(HOME_CTA_BUTTON_VARIANTS);
const PUBLIC_CENTER_DISPLAY_ORDER = [
	"products",
	"services",
	"solutions",
	"cases",
	"knowledge",
] as const;

export interface HomeCenterLink {
	readonly centerId: PublicCenterCollection;
	readonly title: string;
	readonly description: string;
	readonly href: string;
}

export interface LoadedHomeSection {
	readonly section: PublicHomeSection;
	readonly entries: readonly ContentEntry<Record<string, unknown>>[];
	readonly centers?: readonly HomeCenterLink[];
}

export interface HomePageData {
	readonly status: PublicHomeLayout["status"];
	readonly sections: readonly LoadedHomeSection[];
	readonly visibleCenters: readonly HomeCenterLink[];
	readonly hasPublicEntries: boolean;
	readonly hadError: boolean;
	readonly cacheTags: readonly string[];
}

export type HomeListLoader = (options: ExecutePublicListOptions) => Promise<PublicListResult>;
export type HomeEntryLoader = (options: LoadPublicEntryOptions) => Promise<PublicEntryLoadResult>;

export interface BuildHomePageDataOptions {
	readonly layout: PublicHomeLayout;
	readonly locale: Locale;
	readonly runtime: readonly RuntimeModuleDefinition[];
	readonly listLoader?: HomeListLoader;
	readonly entryLoader?: HomeEntryLoader;
}

export interface HomeResolvedButton {
	readonly label: string;
	readonly href: string;
	readonly variant: HomeCtaButtonVariant;
}

export function homeSectionRenderer(component: unknown): HomeRendererKind | null {
	if (typeof component !== "string" || !RENDERABLE_COMPONENTS.has(component)) return null;
	return HOME_RENDERER_BY_COMPONENT[component as HomeSectionComponentId] ?? null;
}

/**
 * Defensive render-layer href normalization for controlled homepage content.
 * The backend helper already rejects unsafe URLs; this keeps an equivalent
 * same-site-or-HTTPS boundary at the component layer and adds the locale.
 */
export function normalizeHomeHref(locale: Locale, value: unknown): string | null {
	if (typeof value !== "string") return null;
	const href = value.trim();
	if (!href || href.length > 500 || href.includes("\\") || /[\u0000-\u001f\u007f]/.test(href)) {
		return null;
	}
	if (href.startsWith("/") && !href.startsWith("//")) {
		return normalizeNavigationHref(locale, href);
	}
	try {
		const url = new URL(href);
		if (url.protocol !== "https:" || url.username || url.password) return null;
		return url.toString();
	} catch {
		return null;
	}
}

export function resolveLocalizedText(
	value: ResolvedLocalizedText | null | undefined,
	fallback: string,
): string {
	const text = typeof value?.text === "string" ? value.text.trim() : "";
	return text || fallback;
}

function safeCtaVariant(
	value: unknown,
	fallback: HomeCtaButtonVariant,
): HomeCtaButtonVariant {
	return typeof value === "string" && CTA_VARIANTS.has(value)
		? (value as HomeCtaButtonVariant)
		: fallback;
}

export function resolveHomeButton(
	locale: Locale,
	button: HomeCtaButton | null | undefined,
	fallback: HomeResolvedButton,
): HomeResolvedButton {
	if (!button) return fallback;
	const label = typeof button.label?.text === "string" ? button.label.text.trim() : "";
	const href = normalizeHomeHref(locale, button.href) ?? fallback.href;
	return {
		label: label || fallback.label,
		href,
		variant: safeCtaVariant(button.variant, fallback.variant),
	};
}

export function resolveHomeSectionAction(
	locale: Locale,
	cta: HomeCtaLink | null | undefined,
	fallback: HomeResolvedButton,
): HomeResolvedButton {
	if (!cta) return fallback;
	const label = typeof cta.label?.text === "string" ? cta.label.text.trim() : "";
	const href = cta.href ? normalizeHomeHref(locale, cta.href) : null;
	return {
		label: label || fallback.label,
		href: href ?? fallback.href,
		variant: safeCtaVariant(cta.variant, fallback.variant),
	};
}

export function homeHeroVariantClass(variant: HomeHeroVariant | string): string {
	switch (variant) {
		case "centered":
			return "commercial-hero--centered";
		case "minimal":
			return "commercial-hero--minimal";
		case "split":
		default:
			return "commercial-hero--split";
	}
}

export function homeCtaSectionClass(variant: HomeCtaSectionVariant | string): string {
	switch (variant) {
		case "surface":
			return "commercial-cta-band--surface home-cta-band--surface";
		case "plain":
			return "commercial-cta-band--plain home-cta-band--plain";
		case "band":
		default:
			return "commercial-cta-band--band home-cta-band--band";
	}
}

export function homeCtaButtonClass(
	variant: HomeCtaButtonVariant | string,
	context: "hero" | "band",
): string {
	const safeVariant = safeCtaVariant(variant, "primary");
	if (context === "hero") {
		const visual = safeVariant === "primary" ? "commercial-button--light" : "commercial-button--ghost";
		return `button ${visual} home-cta-button home-cta-button--${safeVariant}`;
	}
	if (safeVariant === "primary") {
		return "button home-cta-button home-cta-button--primary";
	}
	if (safeVariant === "text") {
		return "commercial-text-link home-cta-button home-cta-button--text";
	}
	return `button button--secondary commercial-button--on-primary home-cta-button home-cta-button--${safeVariant}`;
}

export function homeCollectionLayoutClass(layout: HomeLayoutVariant | string): string {
	switch (layout) {
		case "grid-4":
			return "precision-card-grid home-collection-grid home-collection-grid--grid-4";
		case "showcase":
			return "precision-card-grid precision-card-grid--editorial home-collection-grid home-collection-grid--showcase";
		case "list":
			return "precision-card-grid home-collection-grid home-collection-grid--list";
		case "grid-3":
		default:
			return "precision-card-grid precision-card-grid--3 home-collection-grid home-collection-grid--grid-3";
	}
}

export function resolveVisibleHomeCenters(
	locale: Locale,
	runtime: readonly RuntimeModuleDefinition[],
	requested: readonly (string | PublicCenterCollection)[] = [],
): readonly HomeCenterLink[] {
	const { t } = createTranslator(locale);
	const seen = new Set<string>();
	const links: HomeCenterLink[] = [];
	for (const candidate of requested) {
		if (!isPublicCenterCollection(candidate) || seen.has(candidate)) continue;
		if (!isCenterVisible(candidate, runtime)) continue;
		seen.add(candidate);
		links.push({
			centerId: candidate,
			title: t(centerTitleKey(candidate)),
			description: t(centerDescriptionKey(candidate)),
			href: localizedPath(locale, getContentCenter(candidate).listRoute),
		});
	}
	return links;
}

export function homeCenterModules(
	centers: readonly HomeCenterLink[],
): readonly {
	readonly id: PublicCenterCollection;
	readonly label: string;
	readonly href: string;
	readonly description: string;
}[] {
	return centers.map((center) => ({
		id: center.centerId,
		label: center.title,
		href: center.href,
		description: center.description,
	}));
}

type CollectionSection =
	| Extract<PublicHomeSection, { component: "home.products" }>
	| Extract<PublicHomeSection, { component: "home.services" }>
	| Extract<PublicHomeSection, { component: "home.solutions" }>
	| Extract<PublicHomeSection, { component: "home.cases" }>
	| Extract<PublicHomeSection, { component: "home.knowledge" }>;

interface CollectionLoadResult {
	readonly entries: readonly ContentEntry<Record<string, unknown>>[];
	readonly hadError: boolean;
	readonly tags: readonly string[];
}

async function loadCollectionSection(
	section: CollectionSection,
	locale: Locale,
	runtime: readonly RuntimeModuleDefinition[],
	listLoader: HomeListLoader,
	entryLoader: HomeEntryLoader,
): Promise<CollectionLoadResult> {
	const tags = new Set<string>();
	const entries: ContentEntry<Record<string, unknown>>[] = [];
	let hadError = false;

	if (section.featuredSlugs.length > 0) {
		for (const slug of section.featuredSlugs) {
			try {
				const result = await entryLoader({
					centerId: section.center,
					slug,
					locale,
					runtime,
				});
				for (const tag of result.cacheHint?.tags ?? []) tags.add(tag);
				if (result.status === "error") {
					hadError = true;
					continue;
				}
				// Drafts, unapproved entries, hidden modules, missing rows and
				// Non-public sample rows resolve as not-found/disabled and never leak.
				if (result.status === "ready" && result.entry) entries.push(result.entry);
			} catch {
				hadError = true;
			}
		}
		return { entries, hadError, tags: [...tags] };
	}

	try {
		const result = await listLoader({
			centerId: section.center,
			locale,
			searchParams: new URLSearchParams(),
			runtime,
			limit: section.limit,
		});
		for (const tag of result.cacheHint?.tags ?? []) tags.add(tag);
		if (result.status === "error") {
			return { entries: [], hadError: true, tags: [...tags] };
		}
		return {
			entries: result.entries.slice(0, section.limit),
			hadError,
			tags: [...tags],
		};
	} catch {
		return { entries: [], hadError: true, tags: [] };
	}
}

export async function buildHomePageData(
	options: BuildHomePageDataOptions,
): Promise<HomePageData> {
	const { layout, locale, runtime } = options;
	const listLoader = options.listLoader ?? runCommercialListQuery;
	const entryLoader = options.entryLoader ?? loadCommercialEntry;
	const cacheTags = new Set<string>(layout.cacheHint?.tags ?? []);
	const visibleCenters = resolveVisibleHomeCenters(locale, runtime, PUBLIC_CENTER_DISPLAY_ORDER);
	let hadError = layout.status === "error";

	if (layout.status !== "ready") {
		return {
			status: layout.status,
			sections: [],
			visibleCenters,
			hasPublicEntries: false,
			hadError,
			cacheTags: [...cacheTags],
		};
	}

	const resolved = await Promise.all(
		layout.sections.map(async (section): Promise<LoadedHomeSection | null> => {
			if (!homeSectionRenderer(section.component)) return null;
			if (section.component === "home.modules") {
				const centers = resolveVisibleHomeCenters(locale, runtime, section.centers);
				return centers.length > 0 ? { section, entries: [], centers } : null;
			}
			if (
				section.component === "home.hero" ||
				section.component === "home.capabilities" ||
				section.component === "home.cta"
			) {
				return { section, entries: [] };
			}
			if (!isCenterVisible(section.center, runtime)) return null;
			if (section.component === "home.services" && section.mode === "process") {
				return { section, entries: [] };
			}
			const result = await loadCollectionSection(
				section,
				locale,
				runtime,
				listLoader,
				entryLoader,
			);
			for (const tag of result.tags) cacheTags.add(tag);
			if (result.hadError) hadError = true;
			const isRenderable =
				result.entries.length > 0 ||
				(section.component === "home.services" && section.showProcessSteps);
			return isRenderable ? { section, entries: result.entries } : null;
		}),
	);
	const sections = resolved.filter(
		(section): section is LoadedHomeSection => section !== null,
	);

	return {
		status: layout.status,
		sections,
		visibleCenters,
		hasPublicEntries: sections.some((section) => section.entries.length > 0),
		hadError,
		cacheTags: [...cacheTags],
	};
}

export function shouldCachePublicHome(
	layout: PublicHomeLayout,
	data: HomePageData,
	previewEnabled = false,
): boolean {
	return !previewEnabled && layout.status === "ready" && data.status === "ready" && !data.hadError;
}

export function mergeHomeCacheTags(
	settingsTags: readonly string[] | null | undefined,
	homeTags: readonly string[] | null | undefined,
): readonly string[] {
	return [...new Set([...(settingsTags ?? []), ...(homeTags ?? [])])];
}

interface HomeCacheTarget {
	readonly enabled?: boolean;
	set(input: false | { tags?: string[] }): void;
}

/**
 * Mirrored English page shells run the base page as a child component, after
 * Astro has already applied cache headers for the wrapper. Seed the exact
 * homepage widget/content tags at wrapper level so production invalidation is
 * identical to direct Astro-locale routes.
 */
export async function registerHomeCacheHints(
	cache: HomeCacheTarget | undefined,
	locale: Locale,
	runtime: Parameters<typeof buildHomePageData>[0]["runtime"],
): Promise<boolean> {
	if (!cache?.enabled) return false;
	const layout = await loadPublicHomeLayout(locale);
	const data = await buildHomePageData({ layout, locale, runtime });
	const clientLogos = await loadCmsClientLogos();
	const heroSlides = await loadHomeHeroSlides(locale);
	if (!shouldCachePublicHome(layout, data, false) || clientLogos.error || heroSlides.error) {
		cache.set(false);
		return false;
	}
	cache.set({
		tags: [
			...data.cacheTags,
			...(clientLogos.cacheHint.tags ?? []),
			...(heroSlides.cacheHint.tags ?? []),
		],
	});
	return true;
}

/**
 * Explicit opt-in sample composition mirroring the established v4.3 demo
 * homepage. It is never used as a production fallback and its content still
 * enters through the central sample public-query adapters.
 */
export function createPreviewHomeLayout(): PublicHomeLayout {
	const sections: PublicHomeSection[] = [
		{
			widgetId: "preview-hero",
			order: 0,
			component: "home.hero",
			variant: "split",
			eyebrow: null,
			heading: null,
			subheading: null,
			primary: null,
			secondary: null,
		},
		{
			widgetId: "preview-modules",
			order: 1,
			component: "home.modules",
			centers: ["products", "services", "solutions", "cases"],
			heading: null,
			subheading: null,
		},
		{
			widgetId: "preview-products",
			order: 2,
			component: "home.products",
			center: "products",
			featuredSlugs: [],
			limit: 6,
			layout: "grid-3",
			heading: null,
			subheading: null,
			cta: null,
		},
		{
			widgetId: "preview-services-process",
			order: 3,
			component: "home.services",
			center: "services",
			featuredSlugs: [],
			limit: 3,
			layout: "grid-3",
			heading: null,
			subheading: null,
			cta: null,
			mode: "process",
			showProcessSteps: true,
		},
		{
			widgetId: "preview-solutions",
			order: 4,
			component: "home.solutions",
			center: "solutions",
			featuredSlugs: [],
			limit: 6,
			layout: "grid-3",
			heading: null,
			subheading: null,
			cta: null,
		},
		{
			widgetId: "preview-cases",
			order: 5,
			component: "home.cases",
			center: "cases",
			featuredSlugs: [],
			limit: 3,
			layout: "grid-3",
			heading: null,
			subheading: null,
			cta: null,
		},
		{
			widgetId: "preview-capabilities",
			order: 6,
			component: "home.capabilities",
			heading: null,
			subheading: null,
			showCenterLinks: true,
		},
		{
			widgetId: "preview-knowledge",
			order: 7,
			component: "home.knowledge",
			center: "knowledge",
			featuredSlugs: [],
			limit: 3,
			layout: "grid-3",
			heading: null,
			subheading: null,
			cta: null,
		},
		{
			widgetId: "preview-cta",
			order: 8,
			component: "home.cta",
			variant: "band",
			heading: null,
			subheading: null,
			primary: null,
			secondary: null,
		},
	];
	return {
		status: "ready",
		sections,
		rejected: [],
		dependencyTags: ["cases", "knowledge", "products", "services", "solutions"],
		cacheHint: { tags: [] },
	};
}
