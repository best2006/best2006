import themeConfigJson from "../../site-config/theme.json" with { type: "json" };
import {
	isDensityKey,
	isMaterialKey,
	isModeKey,
	isMotionKey,
	isShapeKey,
	isSkinKey,
	type DensityKey,
	type MaterialKey,
	type ModeKey,
	type MotionKey,
	type ShapeKey,
	type SkinKey,
} from "./tokens.ts";

export interface ThemePreference {
	readonly skin: SkinKey;
	readonly material: MaterialKey;
	readonly mode: ModeKey;
	readonly shape: ShapeKey;
	readonly density: DensityKey;
	readonly motion: MotionKey;
}

export interface ThemeControlPermissions {
	readonly skin: boolean;
	readonly material: boolean;
	readonly mode: boolean;
	readonly shape: boolean;
	readonly density: boolean;
	readonly motion: boolean;
}

export interface ThemeConfig {
	readonly storageKey: string;
	readonly legacyStorageKeys?: {
		readonly experience?: string;
	};
	readonly defaults: ThemePreference;
	readonly allowed: {
		readonly skins: readonly SkinKey[];
		readonly materials: readonly MaterialKey[];
		readonly modes: readonly ModeKey[];
		readonly shapes: readonly ShapeKey[];
		readonly densities: readonly DensityKey[];
		readonly motions: readonly MotionKey[];
	};
	/** Full control profile used by the template demonstration site. */
	readonly visitorControls: ThemeControlPermissions;
	/** Restricted profile used by an enterprise's public website. */
	readonly siteVisitorControls: ThemeControlPermissions;
}

export type ThemeControlSurface = "preview" | "site";

export interface StorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

export interface ThemeAttributeTarget {
	dataset: Record<string, string | undefined>;
}

const VISUAL_QUERY_KEYS = new Set([
	"skin",
	"material",
	"mode",
	"shape",
	"density",
	"motion",
	"theme",
	"pref",
	"preference",
]);

export const THEME_CONFIG = themeConfigJson as unknown as ThemeConfig;
export const THEME_STORAGE_KEY = THEME_CONFIG.storageKey;

export function resolveThemeConfig(
	config: ThemeConfig = THEME_CONFIG,
	surface: ThemeControlSurface = "preview",
): ThemeConfig {
	if (surface === "preview") return config;
	return { ...config, visitorControls: { ...config.siteVisitorControls } };
}

/** Values loaded from the CMS `site_settings` entry. Unknown values are ignored. */
export interface CmsThemeOverrides {
	readonly skin?: unknown;
	readonly material?: unknown;
	readonly mode?: unknown;
	readonly shape?: unknown;
	readonly density?: unknown;
	readonly motion?: unknown;
	readonly visitorControls?: unknown;
}

/** Apply CMS-managed defaults on top of the static allow-list/fallback config. */
export function applyCmsThemeOverrides(
	config: ThemeConfig,
	overrides: CmsThemeOverrides | null | undefined,
): ThemeConfig {
	if (!overrides || !isRecord(overrides)) return config;
	const defaults = { ...config.defaults };
	if (isSkinKey(overrides.skin) && config.allowed.skins.includes(overrides.skin)) {
		defaults.skin = overrides.skin;
	}
	if (isMaterialKey(overrides.material) && config.allowed.materials.includes(overrides.material)) {
		defaults.material = overrides.material;
	}
	if (isModeKey(overrides.mode) && config.allowed.modes.includes(overrides.mode)) {
		defaults.mode = overrides.mode;
	}
	if (isShapeKey(overrides.shape) && config.allowed.shapes.includes(overrides.shape)) {
		defaults.shape = overrides.shape;
	}
	if (isDensityKey(overrides.density) && config.allowed.densities.includes(overrides.density)) {
		defaults.density = overrides.density;
	}
	if (isMotionKey(overrides.motion) && config.allowed.motions.includes(overrides.motion)) {
		defaults.motion = overrides.motion;
	}

	let visitorControls = config.visitorControls;
	if (Array.isArray(overrides.visitorControls)) {
		const selected = new Set(
			overrides.visitorControls.filter((value): value is string => typeof value === "string"),
		);
		visitorControls = {
			skin: selected.has("skin"),
			material: selected.has("material"),
			mode: selected.has("mode"),
			shape: selected.has("shape"),
			density: selected.has("density"),
			motion: selected.has("motion"),
		};
	}
	return { ...config, defaults, visitorControls };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseStoredRecord(raw: string | null): Record<string, unknown> {
	if (!raw) return {};
	try {
		const parsed: unknown = JSON.parse(raw);
		return isRecord(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

/**
 * Keep only known, allowed, non-identifying visual preferences. Extra fields
 * (including locale, URL, identity, or CMS content) are always discarded.
 */
export function normalizeThemePreference(
	input: unknown,
	config: ThemeConfig = THEME_CONFIG,
): ThemePreference {
	const defaults: ThemePreference = {
		skin: config.defaults.skin,
		material: config.defaults.material,
		mode: config.defaults.mode,
		shape: config.defaults.shape,
		density: config.defaults.density,
		motion: config.defaults.motion,
	};
	if (!isRecord(input)) return defaults;

	const skin =
		config.visitorControls.skin !== false &&
		isSkinKey(input.skin) &&
		config.allowed.skins.includes(input.skin)
			? input.skin
			: defaults.skin;
	const material =
		config.visitorControls.material !== false &&
		isMaterialKey(input.material) &&
		config.allowed.materials.includes(input.material)
			? input.material
			: defaults.material;
	const mode =
		config.visitorControls.mode !== false &&
		isModeKey(input.mode) &&
		config.allowed.modes.includes(input.mode)
			? input.mode
			: defaults.mode;
	const shape =
		config.visitorControls.shape !== false &&
		isShapeKey(input.shape) &&
		config.allowed.shapes.includes(input.shape)
			? input.shape
			: defaults.shape;
	const density =
		config.visitorControls.density !== false &&
		isDensityKey(input.density) &&
		config.allowed.densities.includes(input.density)
			? input.density
			: defaults.density;
	const motion =
		config.visitorControls.motion !== false &&
		isMotionKey(input.motion) &&
		config.allowed.motions.includes(input.motion)
			? input.motion
			: defaults.motion;

	return { skin, material, mode, shape, density, motion };
}

export function readStoredThemePreference(
	storage: StorageLike | null | undefined,
	config: ThemeConfig = THEME_CONFIG,
): ThemePreference {
	if (!storage) return normalizeThemePreference(undefined, config);
	try {
		const legacyKey = config.legacyStorageKeys?.experience;
		const legacy = legacyKey ? parseStoredRecord(storage.getItem(legacyKey)) : {};
		const stored = parseStoredRecord(storage.getItem(config.storageKey));
		return normalizeThemePreference({ ...legacy, ...stored }, config);
	} catch {
		return normalizeThemePreference(undefined, config);
	}
}

export function persistThemePreference(
	storage: StorageLike | null | undefined,
	input: unknown,
	config: ThemeConfig = THEME_CONFIG,
): ThemePreference {
	const preference = normalizeThemePreference(input, config);
	if (storage) {
		try {
			storage.setItem(config.storageKey, JSON.stringify(preference));
		} catch {
			// Local persistence failure must not break rendering or theme switching.
		}
	}
	return preference;
}

export function applyThemeAttributes(
	target: ThemeAttributeTarget,
	input: unknown,
	config: ThemeConfig = THEME_CONFIG,
): ThemePreference {
	const preference = normalizeThemePreference(input, config);
	target.dataset.skin = preference.skin;
	target.dataset.material = preference.material;
	target.dataset.mode = preference.mode;
	target.dataset.shape = preference.shape;
	target.dataset.density = preference.density;
	target.dataset.motion = preference.motion;
	return preference;
}

/** Resolve what a browser will visually paint for `system` mode. */
export function resolveColorMode(mode: ModeKey, prefersDark: boolean): "light" | "dark" {
	if (mode === "dark") return "dark";
	if (mode === "light") return "light";
	return prefersDark ? "dark" : "light";
}

/**
 * Public HTML cache identity for route-cache helpers/tests. Visual preference
 * parameters are intentionally ignored so they can never fragment a public
 * cache key. Business query parameters are preserved for correctness.
 */
export function publicCacheIdentity(input: string | URL): string {
	const url = input instanceof URL ? new URL(input.href) : new URL(input, "https://cache.invalid");
	const entries = [...url.searchParams.entries()]
		.filter(([key]) => !VISUAL_QUERY_KEYS.has(key.toLowerCase()))
		.sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(bv));
	const query = new URLSearchParams(entries).toString();
	return `${url.pathname}${query ? `?${query}` : ""}`;
}

function safeJson(value: unknown): string {
	return JSON.stringify(value).replace(/</g, "\\u003c");
}

/**
 * Blocking first-paint boot script placed in <head>. It reads only allow-listed
 * localStorage records and writes the six visual data attributes. It never
 * reads or writes the URL and never contacts the CMS.
 */
export function buildThemeBootScript(config: ThemeConfig = THEME_CONFIG): string {
	const defaults = normalizeThemePreference(config.defaults, config);
	const runtimeConfig = {
		storageKey: config.storageKey,
		legacyStorageKeys: config.legacyStorageKeys,
		defaults,
		allowed: config.allowed,
		visitorControls: config.visitorControls,
	};
	return `(() => {
	const config = ${safeJson(runtimeConfig)};
	const root = document.documentElement;
	const fallback = config.defaults;
	let selected = { ...fallback };
	const readRecord = (storage, key) => {
		if (!storage || !key) return {};
		try {
			const raw = storage.getItem(key);
			const parsed = raw ? JSON.parse(raw) : null;
			return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
		} catch {
			return {};
		}
	};
	try {
		const storage = globalThis.localStorage;
		const legacy = readRecord(storage, config.legacyStorageKeys && config.legacyStorageKeys.experience);
		const stored = readRecord(storage, config.storageKey);
		const parsed = { ...legacy, ...stored };
		if (config.visitorControls.skin !== false && config.allowed.skins.includes(parsed.skin)) selected.skin = parsed.skin;
		if (config.visitorControls.material !== false && config.allowed.materials.includes(parsed.material)) selected.material = parsed.material;
		if (config.visitorControls.mode !== false && config.allowed.modes.includes(parsed.mode)) selected.mode = parsed.mode;
		if (config.visitorControls.shape !== false && config.allowed.shapes.includes(parsed.shape)) selected.shape = parsed.shape;
		if (config.visitorControls.density !== false && config.allowed.densities.includes(parsed.density)) selected.density = parsed.density;
		if (config.visitorControls.motion !== false && config.allowed.motions.includes(parsed.motion)) selected.motion = parsed.motion;
	} catch {
		selected = { ...fallback };
	}
	root.dataset.skin = selected.skin;
	root.dataset.material = selected.material;
	root.dataset.mode = selected.mode;
	root.dataset.shape = selected.shape;
	root.dataset.density = selected.density;
	root.dataset.motion = selected.motion;
})();`;
}
