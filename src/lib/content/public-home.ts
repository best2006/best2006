import {
	getWidgetAreaWithCacheHint,
	type CacheHint,
	type Widget,
	type WidgetArea,
} from "emdash";

import { LOCALE_DEFINITIONS } from "../emdash/locales.ts";
import { DEFAULT_LOCALE, LOCALES, type Locale } from "../emdash/types.ts";

/**
 * Native EmDash Widget Area used as the homepage controlled-section registry.
 *
 * Each section is one native widget with:
 * - type: "component"
 * - componentId: one of HOME_SECTION_COMPONENT_IDS (whitelist below)
 * - componentProps: validated section props (see types below)
 *
 * The widget sort order in EmDash is the homepage section order. Deleting a
 * widget hides the section; `props.enabled: false` hides it without deleting
 * the configuration. EmDash native widget admin routes invalidate the
 * `emdash:widget-area:home` tag; this helper additionally merges collection
 * dependency tags for content referenced/rendered by sections.
 */
export const HOME_WIDGET_AREA_NAME = "home";

export const HOME_SECTION_COMPONENT_IDS = [
	"home.hero",
	"home.modules",
	"home.products",
	"home.services",
	"home.solutions",
	"home.cases",
	"home.knowledge",
	"home.capabilities",
	"home.cta",
] as const;

export type HomeSectionComponentId = (typeof HOME_SECTION_COMPONENT_IDS)[number];

export type HomeCenterCollection = "products" | "cases" | "solutions" | "services" | "knowledge";

export const HOME_CENTER_COLLECTIONS: readonly HomeCenterCollection[] = [
	"products",
	"cases",
	"solutions",
	"services",
	"knowledge",
];

export const HOME_COLLECTION_SECTION_CENTER: Readonly<
	Partial<Record<HomeSectionComponentId, HomeCenterCollection>>
> = {
	"home.products": "products",
	"home.services": "services",
	"home.solutions": "solutions",
	"home.cases": "cases",
	"home.knowledge": "knowledge",
};

export const HOME_LAYOUTS = ["grid-4", "grid-3", "showcase", "list"] as const;
export type HomeLayoutVariant = (typeof HOME_LAYOUTS)[number];

export const HOME_CTA_BUTTON_VARIANTS = ["primary", "secondary", "outline", "text"] as const;
export type HomeCtaButtonVariant = (typeof HOME_CTA_BUTTON_VARIANTS)[number];

export const HOME_CTA_SECTION_VARIANTS = ["band", "surface", "plain"] as const;
export type HomeCtaSectionVariant = (typeof HOME_CTA_SECTION_VARIANTS)[number];

export const HOME_HERO_VARIANTS = ["split", "centered", "minimal"] as const;
export type HomeHeroVariant = (typeof HOME_HERO_VARIANTS)[number];

export const HOME_SERVICE_MODES = ["process", "featured"] as const;
export type HomeServiceMode = (typeof HOME_SERVICE_MODES)[number];

export const HOME_REJECTION_CODES = [
	"UNSUPPORTED_WIDGET_TYPE",
	"UNSUPPORTED_COMPONENT",
	"INVALID_PROPS",
	"DUPLICATE_SECTION",
] as const;
export type HomeRejectionCode = (typeof HOME_REJECTION_CODES)[number];

export interface ResolvedLocalizedText {
	readonly text: string;
	readonly requestedLocale: Locale;
	readonly renderedLocale: Locale;
	readonly isFallback: boolean;
}

export interface HomeCtaLink {
	readonly label: ResolvedLocalizedText | null;
	readonly href: string | null;
	readonly variant: HomeCtaButtonVariant;
}

export interface HomeCtaButton {
	readonly label: ResolvedLocalizedText;
	readonly href: string;
	readonly variant: HomeCtaButtonVariant;
}

interface HomeSectionBase {
	readonly widgetId: string;
	readonly order: number;
}

export interface HomeHeroSection extends HomeSectionBase {
	readonly component: "home.hero";
	readonly variant: HomeHeroVariant;
	readonly eyebrow: ResolvedLocalizedText | null;
	readonly heading: ResolvedLocalizedText | null;
	readonly subheading: ResolvedLocalizedText | null;
	readonly primary: HomeCtaButton | null;
	readonly secondary: HomeCtaButton | null;
}

export interface HomeModulesSection extends HomeSectionBase {
	readonly component: "home.modules";
	readonly centers: readonly HomeCenterCollection[];
	readonly heading: ResolvedLocalizedText | null;
	readonly subheading: ResolvedLocalizedText | null;
}

export interface HomeCollectionSectionBase extends HomeSectionBase {
	readonly center: HomeCenterCollection;
	/** Public bare slugs in the target collection; no ULIDs, URLs, locale prefixes or duplicates. */
	readonly featuredSlugs: readonly string[];
	readonly limit: number;
	readonly layout: HomeLayoutVariant;
	readonly heading: ResolvedLocalizedText | null;
	readonly subheading: ResolvedLocalizedText | null;
	/** Optional section action (e.g. view-all); href omitted means the center list route. */
	readonly cta: HomeCtaLink | null;
}

export interface HomeProductsSection extends HomeCollectionSectionBase {
	readonly component: "home.products";
	readonly center: "products";
}

export interface HomeSolutionsSection extends HomeCollectionSectionBase {
	readonly component: "home.solutions";
	readonly center: "solutions";
}

export interface HomeCasesSection extends HomeCollectionSectionBase {
	readonly component: "home.cases";
	readonly center: "cases";
}

export interface HomeKnowledgeSection extends HomeCollectionSectionBase {
	readonly component: "home.knowledge";
	readonly center: "knowledge";
}

export interface HomeServicesSection extends HomeCollectionSectionBase {
	readonly component: "home.services";
	readonly center: "services";
	readonly mode: HomeServiceMode;
	readonly showProcessSteps: boolean;
}

export interface HomeCapabilitiesSection extends HomeSectionBase {
	readonly component: "home.capabilities";
	readonly heading: ResolvedLocalizedText | null;
	readonly subheading: ResolvedLocalizedText | null;
	readonly showCenterLinks: boolean;
}

export interface HomeCtaSection extends HomeSectionBase {
	readonly component: "home.cta";
	readonly variant: HomeCtaSectionVariant;
	readonly heading: ResolvedLocalizedText | null;
	readonly subheading: ResolvedLocalizedText | null;
	readonly primary: HomeCtaButton | null;
	readonly secondary: HomeCtaButton | null;
}

export type PublicHomeSection =
	| HomeHeroSection
	| HomeModulesSection
	| HomeProductsSection
	| HomeServicesSection
	| HomeSolutionsSection
	| HomeCasesSection
	| HomeKnowledgeSection
	| HomeCapabilitiesSection
	| HomeCtaSection;

export interface RejectedHomeWidget {
	readonly widgetId: string;
	readonly code: HomeRejectionCode;
}

export interface PublicHomeLayout {
	readonly status: "ready" | "empty" | "missing" | "error";
	readonly sections: readonly PublicHomeSection[];
	readonly rejected: readonly RejectedHomeWidget[];
	/** Collection tags added for content-rendered/referenced sections. */
	readonly dependencyTags: readonly string[];
	readonly cacheHint: CacheHint;
}

export type WidgetAreaWithCacheHintLoader = (name: string) => Promise<{
	data: WidgetArea | null;
	cacheHint: CacheHint;
}>;

const CONTROL_RE = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const SLUG_RE = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const ULID_LIKE_RE = /^[0-9a-hjkmnp-tv-z]{26}$/i;
const COMPONENT_SET = new Set<string>(HOME_SECTION_COMPONENT_IDS);
const CENTER_SET = new Set<string>(HOME_CENTER_COLLECTIONS);
const LOCALE_SET = new Set<string>(LOCALES);
const MAX_FEATURED_SLUGS = 12;
const MAX_LIMIT = 12;

class InvalidPropsError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertAllowedKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
	for (const key of Object.keys(record)) {
		if (!allowed.includes(key)) throw new InvalidPropsError(`Unsupported prop: ${key}`);
	}
}

function cleanText(value: unknown, maxLength: number): string | null {
	if (typeof value !== "string" || CONTROL_RE.test(value)) return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > maxLength) return null;
	return trimmed;
}

function requireOptionalBoolean(value: unknown): boolean | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "boolean") throw new InvalidPropsError("Expected boolean");
	return value;
}

function optionalEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
	if (value === undefined) return fallback;
	if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
		throw new InvalidPropsError("Invalid enum value");
	}
	return value as T;
}

function fallbackChainFor(locale: Locale): readonly Locale[] {
	const definition = LOCALE_DEFINITIONS.find((item) => item.code === locale);
	return [locale, ...(definition?.fallbackChain ?? [])];
}

function parseLocalizedText(
	value: unknown,
	locale: Locale,
	maxLength: number,
): ResolvedLocalizedText | null | undefined {
	if (value === undefined) return undefined;
	if (typeof value === "string") {
		const text = cleanText(value, maxLength);
		if (text === null) throw new InvalidPropsError("Invalid localized text");
		return { text, requestedLocale: locale, renderedLocale: locale, isFallback: false };
	}
	if (!isRecord(value)) throw new InvalidPropsError("Invalid localized text");
	const entries: Partial<Record<Locale, string>> = {};
	for (const [key, raw] of Object.entries(value)) {
		if (!LOCALE_SET.has(key)) throw new InvalidPropsError("Unknown locale key");
		const text = cleanText(raw, maxLength);
		if (text === null) throw new InvalidPropsError("Invalid localized text value");
		entries[key as Locale] = text;
	}
	const keys = Object.keys(entries);
	if (keys.length === 0) throw new InvalidPropsError("Empty localized text");
	const chain = fallbackChainFor(locale);
	for (let index = 0; index < chain.length; index += 1) {
		const candidate = chain[index];
		if (!candidate) continue;
		const text = entries[candidate];
		if (text !== undefined) {
			return {
				text,
				requestedLocale: locale,
				renderedLocale: candidate,
				isFallback: candidate !== locale,
			};
		}
	}
	// The configured locales do not cover this request's fallback chain; treat
	// as absent so the frontend keeps its localized default instead of guessing.
	return null;
}

function safeHref(value: unknown): string {
	if (typeof value !== "string") throw new InvalidPropsError("Invalid href");
	const candidate = value.trim();
	if (!candidate || candidate.length > 500 || CONTROL_RE.test(candidate)) {
		throw new InvalidPropsError("Invalid href");
	}
	if (candidate.startsWith("/") && !candidate.startsWith("//") && !candidate.includes("\\")) {
		return candidate;
	}
	try {
		const parsed = new URL(candidate);
		if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
			throw new InvalidPropsError("Invalid href");
		}
		return parsed.toString();
	} catch {
		throw new InvalidPropsError("Invalid href");
	}
}

function parseCtaLink(value: unknown, locale: Locale): HomeCtaLink | null {
	if (value === undefined || value === null) return null;
	if (!isRecord(value)) throw new InvalidPropsError("Invalid cta");
	assertAllowedKeys(value, ["label", "href", "variant"]);
	const label = parseLocalizedText(value.label, locale, 120) ?? null;
	const href = value.href === undefined ? null : safeHref(value.href);
	if (label === null && href === null) throw new InvalidPropsError("Empty cta");
	const variant = optionalEnum(value.variant, HOME_CTA_BUTTON_VARIANTS, "primary");
	return { label, href, variant };
}

function parseCtaButton(value: unknown, locale: Locale): HomeCtaButton | null {
	if (value === undefined || value === null) return null;
	if (!isRecord(value)) throw new InvalidPropsError("Invalid cta button");
	assertAllowedKeys(value, ["label", "href", "variant"]);
	const label = parseLocalizedText(value.label, locale, 120);
	if (!label) throw new InvalidPropsError("CTA button label is required");
	const href = safeHref(value.href);
	const variant = optionalEnum(value.variant, HOME_CTA_BUTTON_VARIANTS, "primary");
	return { label, href, variant };
}

function parseFeaturedSlugs(value: unknown): string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.length > MAX_FEATURED_SLUGS) {
		throw new InvalidPropsError("Invalid featuredSlugs");
	}
	const seen = new Set<string>();
	const slugs: string[] = [];
	for (const item of value) {
		if (typeof item !== "string" || item.length > 120 || item !== item.trim()) {
			throw new InvalidPropsError("Invalid featured slug");
		}
		if (ULID_LIKE_RE.test(item) || !SLUG_RE.test(item)) {
			throw new InvalidPropsError("Invalid featured slug");
		}
		if (seen.has(item)) throw new InvalidPropsError("Duplicate featured slug");
		seen.add(item);
		slugs.push(item);
	}
	return slugs;
}

function parseLimit(value: unknown, fallback: number): number {
	if (value === undefined) return fallback;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_LIMIT) {
		throw new InvalidPropsError("Invalid limit");
	}
	return value;
}

function parseEnabled(value: unknown): boolean {
	const enabled = requireOptionalBoolean(value);
	return enabled !== false;
}

function parseCollectionSection(
	widgetId: string,
	order: number,
	component: HomeSectionComponentId,
	props: Record<string, unknown>,
	locale: Locale,
): PublicHomeSection {
	const center = HOME_COLLECTION_SECTION_CENTER[component];
	if (!center) throw new InvalidPropsError("Not a collection section");
	const isServices = component === "home.services";
	assertAllowedKeys(
		props,
		isServices
			? ["enabled", "featuredSlugs", "limit", "layout", "heading", "subheading", "cta", "mode", "showProcessSteps"]
			: ["enabled", "featuredSlugs", "limit", "layout", "heading", "subheading", "cta"],
	);
	const defaultLimit = center === "products" || center === "solutions" ? 6 : 3;
	const defaultLayout: HomeLayoutVariant =
		center === "products" ? "grid-4" : center === "cases" ? "showcase" : "grid-3";
	const base = {
		widgetId,
		order,
		center,
		featuredSlugs: parseFeaturedSlugs(props.featuredSlugs),
		limit: parseLimit(props.limit, defaultLimit),
		layout: optionalEnum(props.layout, HOME_LAYOUTS, defaultLayout),
		heading: parseLocalizedText(props.heading, locale, 200) ?? null,
		subheading: parseLocalizedText(props.subheading, locale, 300) ?? null,
		cta: parseCtaLink(props.cta, locale),
	};
	if (component === "home.services") {
		const mode = optionalEnum(props.mode, HOME_SERVICE_MODES, "process");
		const showProcessSteps =
			requireOptionalBoolean(props.showProcessSteps) ?? mode === "process";
		return { ...base, component: "home.services", center: "services", mode, showProcessSteps };
	}
	if (component === "home.products") {
		return { ...base, component: "home.products", center: "products" };
	}
	if (component === "home.solutions") {
		return { ...base, component: "home.solutions", center: "solutions" };
	}
	if (component === "home.cases") {
		return { ...base, component: "home.cases", center: "cases" };
	}
	return { ...base, component: "home.knowledge", center: "knowledge" };
}

function parseSectionProps(
	widget: Widget,
	order: number,
	locale: Locale,
): PublicHomeSection | null {
	const component = widget.componentId;
	if (typeof component !== "string" || !COMPONENT_SET.has(component)) {
		throw Object.assign(new Error("unsupported"), { rejection: "UNSUPPORTED_COMPONENT" as const });
	}
	const rawProps = widget.componentProps ?? {};
	if (!isRecord(rawProps)) throw new InvalidPropsError("Props must be an object");
	const props = rawProps;
	if (!parseEnabled(props.enabled)) return null;
	const widgetId = typeof widget.id === "string" && widget.id ? widget.id : "widget-unknown";
	const id: HomeSectionComponentId = component as HomeSectionComponentId;

	if (
		id === "home.products" ||
		id === "home.services" ||
		id === "home.solutions" ||
		id === "home.cases" ||
		id === "home.knowledge"
	) {
		return parseCollectionSection(widgetId, order, id, props, locale);
	}

	if (id === "home.hero") {
		assertAllowedKeys(props, ["enabled", "variant", "eyebrow", "heading", "subheading", "primary", "secondary"]);
		return {
			widgetId,
			order,
			component: "home.hero",
			variant: optionalEnum(props.variant, HOME_HERO_VARIANTS, "split"),
			eyebrow: parseLocalizedText(props.eyebrow, locale, 120) ?? null,
			heading: parseLocalizedText(props.heading, locale, 200) ?? null,
			subheading: parseLocalizedText(props.subheading, locale, 300) ?? null,
			primary: parseCtaButton(props.primary, locale),
			secondary: parseCtaButton(props.secondary, locale),
		};
	}

	if (id === "home.modules") {
		assertAllowedKeys(props, ["enabled", "centers", "heading", "subheading"]);
		let centers: readonly HomeCenterCollection[] = HOME_CENTER_COLLECTIONS;
		if (props.centers !== undefined) {
			if (!Array.isArray(props.centers) || props.centers.length === 0) {
				throw new InvalidPropsError("Invalid centers");
			}
			const seen = new Set<string>();
			const selected: HomeCenterCollection[] = [];
			for (const center of props.centers) {
				if (typeof center !== "string" || !CENTER_SET.has(center) || seen.has(center)) {
					throw new InvalidPropsError("Invalid centers");
				}
				seen.add(center);
				selected.push(center as HomeCenterCollection);
			}
			centers = selected;
		}
		return {
			widgetId,
			order,
			component: "home.modules",
			centers,
			heading: parseLocalizedText(props.heading, locale, 200) ?? null,
			subheading: parseLocalizedText(props.subheading, locale, 300) ?? null,
		};
	}

	if (id === "home.capabilities") {
		assertAllowedKeys(props, ["enabled", "heading", "subheading", "showCenterLinks"]);
		return {
			widgetId,
			order,
			component: "home.capabilities",
			heading: parseLocalizedText(props.heading, locale, 200) ?? null,
			subheading: parseLocalizedText(props.subheading, locale, 300) ?? null,
			showCenterLinks: requireOptionalBoolean(props.showCenterLinks) ?? true,
		};
	}

	// home.cta
	assertAllowedKeys(props, ["enabled", "variant", "heading", "subheading", "primary", "secondary"]);
	return {
		widgetId,
		order,
		component: "home.cta",
		variant: optionalEnum(props.variant, HOME_CTA_SECTION_VARIANTS, "band"),
		heading: parseLocalizedText(props.heading, locale, 200) ?? null,
		subheading: parseLocalizedText(props.subheading, locale, 300) ?? null,
		primary: parseCtaButton(props.primary, locale),
		secondary: parseCtaButton(props.secondary, locale),
	};
}

export interface NormalizedHomeLayout {
	readonly status: "ready" | "empty" | "missing";
	readonly sections: readonly PublicHomeSection[];
	readonly rejected: readonly RejectedHomeWidget[];
	readonly dependencyTags: readonly string[];
}

/**
 * Pure whitelist/validation of a native EmDash Widget Area for the homepage.
 *
 * - non-component widgets are ignored (`UNSUPPORTED_WIDGET_TYPE`);
 * - unknown component ids are ignored (`UNSUPPORTED_COMPONENT`);
 * - any unknown prop, wrong type, unsafe URL, invalid slug or duplicate slug
 *   rejects the entire widget (`INVALID_PROPS`) — no partial props are applied;
 * - hero, modules, capabilities and cta are singletons; each collection section
 *   may appear at most once (`DUPLICATE_SECTION` rejects later occurrences);
 * - valid widgets keep their EmDash sort order; `enabled: false` omits a section
 *   without treating it as invalid.
 */
export function normalizePublicHomeLayout(
	area: WidgetArea | null | undefined,
	locale: Locale,
): NormalizedHomeLayout {
	if (!area) {
		return { status: "missing", sections: [], rejected: [], dependencyTags: [] };
	}
	const sections: PublicHomeSection[] = [];
	const rejected: RejectedHomeWidget[] = [];
	const seenComponents = new Set<string>();
	const dependencyTags = new Set<string>();
	// Native getWidgetArea already returns widgets ordered by the EmDash widget
	// sort_order; keep that API order and never reorder by title or label here.
	const widgets = Array.isArray(area.widgets) ? area.widgets : [];

	let order = 0;
	for (const widget of widgets) {
		const widgetId = typeof widget?.id === "string" && widget.id ? widget.id : "widget-unknown";
		if (!widget || widget.type !== "component") {
			rejected.push({ widgetId, code: "UNSUPPORTED_WIDGET_TYPE" });
			continue;
		}
		if (typeof widget.componentId !== "string" || !COMPONENT_SET.has(widget.componentId)) {
			rejected.push({ widgetId, code: "UNSUPPORTED_COMPONENT" });
			continue;
		}
		try {
			const section = parseSectionProps(widget, order, locale);
			if (!section) continue;
			if (seenComponents.has(section.component)) {
				rejected.push({ widgetId, code: "DUPLICATE_SECTION" });
				continue;
			}
			seenComponents.add(section.component);
			order += 1;
			sections.push({ ...section, order: sections.length });
			const center = HOME_COLLECTION_SECTION_CENTER[section.component];
			if (center) dependencyTags.add(center);
			if (section.component === "home.modules") {
				for (const selected of section.centers) dependencyTags.add(selected);
			}
		} catch (error) {
			const rejection =
				error instanceof InvalidPropsError
					? "INVALID_PROPS"
					: isRecord(error) && error.rejection === "UNSUPPORTED_COMPONENT"
						? "UNSUPPORTED_COMPONENT"
						: "INVALID_PROPS";
			rejected.push({ widgetId, code: rejection });
		}
	}
	return {
		status: sections.length > 0 ? "ready" : "empty",
		sections,
		rejected,
		dependencyTags: [...dependencyTags].sort(),
	};
}

/**
 * Load and validate the formal homepage layout from the native EmDash Widget
 * Area `home`. Returns Route Cache hint = native `emdash:widget-area:home`
 * tag + collection dependency tags for sections that render/reference public
 * content (products/cases/solutions/services/knowledge).
 *
 * This helper reads only CMS records and never supplies local sample data.
 * Pages using the guarded local sample-source branch must keep that branch and
 * must not call this helper; in the default formal build the frontend resolves
 * featured slugs/latest lists through the existing public query helpers and
 * merges their cache hints too.
 */
export async function loadPublicHomeLayout(
	locale: Locale,
	loader: WidgetAreaWithCacheHintLoader = getWidgetAreaWithCacheHint,
): Promise<PublicHomeLayout> {
	try {
		const result = await loader(HOME_WIDGET_AREA_NAME);
		const normalized = normalizePublicHomeLayout(result.data, locale);
		const nativeTags = Array.isArray(result.cacheHint?.tags) ? result.cacheHint.tags : [];
		return {
			...normalized,
			cacheHint: {
				...result.cacheHint,
				tags: [...new Set([...nativeTags, ...normalized.dependencyTags])],
			},
		};
	} catch {
		return {
			status: "error",
			sections: [],
			rejected: [],
			dependencyTags: [],
			cacheHint: { tags: [] },
		};
	}
}

export const HOME_DEFAULT_LOCALE = DEFAULT_LOCALE;
export const HOME_SUPPORTED_LOCALES = LOCALES;
