import type {
	IndustryModule,
	LegacyModuleKey,
	ModuleId,
	ModuleType,
} from "./contracts.ts";

/** Formal Advertising V1.0 module IDs in P01–P10 order (DEMO baseline). */
export const FORMAL_MODULE_IDS: readonly ModuleId[] = [
	"storefront",
	"letters",
	"lightbox",
	"wayfinding",
	"facility",
	"printing",
	"landscape",
	"metal",
	"display",
	"site-pack",
] as const;

export const MODULE_CODE_BY_ID: Readonly<Record<ModuleId, string>> = {
	storefront: "P01",
	letters: "P02",
	lightbox: "P03",
	wayfinding: "P04",
	facility: "P05",
	printing: "P06",
	landscape: "P07",
	metal: "P08",
	display: "P09",
	"site-pack": "P10",
};

/**
 * Legacy spec keys are read-only migration aliases. They must be normalized
 * before composition/render and never stored as formal module IDs.
 */
export const LEGACY_MODULE_KEY_ALIASES: Readonly<Record<LegacyModuleKey, ModuleId>> = {
	"outdoor-facility": "facility",
	"metal-facade": "metal",
	"digital-display": "display",
};

const FORMAL_MODULE_ID_SET: ReadonlySet<string> = new Set(FORMAL_MODULE_IDS);
const LEGACY_MODULE_KEY_SET: ReadonlySet<string> = new Set(Object.keys(LEGACY_MODULE_KEY_ALIASES));

export function isFormalModuleId(value: string): value is ModuleId {
	return FORMAL_MODULE_ID_SET.has(value);
}

export function isLegacyModuleKey(value: string): value is LegacyModuleKey {
	return LEGACY_MODULE_KEY_SET.has(value);
}

/** Normalize any accepted input to a formal module id; unknown values return null. */
export function normalizeModuleKey(value: string): ModuleId | null {
	if (isFormalModuleId(value)) return value;
	if (isLegacyModuleKey(value)) return LEGACY_MODULE_KEY_ALIASES[value];
	return null;
}

export type LegacyKeyResolution =
	| { ok: true; id: ModuleId; wasAlias: boolean }
	| { ok: false; code: "UNKNOWN_MODULE_KEY"; input: string };

/** Explicit resolution result for composers/migrations; never returns a legacy key as an id. */
export function resolveLegacyModuleKey(value: string): LegacyKeyResolution {
	if (isFormalModuleId(value)) return { ok: true, id: value, wasAlias: false };
	if (isLegacyModuleKey(value)) return { ok: true, id: LEGACY_MODULE_KEY_ALIASES[value], wasAlias: true };
	return { ok: false, code: "UNKNOWN_MODULE_KEY", input: value };
}

export interface ModuleRuntimeState {
	readonly supported: boolean;
	readonly enabled: boolean;
	readonly capabilityVerified: boolean;
	readonly publicClaimAllowed: boolean;
}

export function defaultModuleRuntimeState(
	module: Pick<IndustryModule, "defaultState">,
): ModuleRuntimeState {
	// Every module defaults to supported, capability NOT verified and public claim NOT allowed;
	// core modules default enabled, conditional/optional modules default disabled.
	return {
		supported: module.defaultState.supported,
		enabled: module.defaultState.enabled,
		capabilityVerified: module.defaultState.capabilityVerified,
		publicClaimAllowed: module.defaultState.publicClaimAllowed,
	};
}

/**
 * Whether a module's public entry points/content centers should be visible.
 * Conditional/optional modules require capability verification before enable.
 * Disabling a module only hides public entries; admin data is preserved.
 */
export function isContentCenterVisible(
	module: Pick<IndustryModule, "type" | "offBehavior">,
	state: ModuleRuntimeState,
): boolean {
	if (!state.supported || !state.enabled) return false;
	if (module.type !== "core" && !state.capabilityVerified) return false;
	return module.offBehavior === "hide-entry-preserve-data";
}

/**
 * Public claims require all four state dimensions: supported + enabled +
 * capability verified + public-claim permission. Template support alone never
 * authorizes a public capability claim.
 */
export function isPublicClaimAllowed(
	module: Pick<IndustryModule, "type" | "offBehavior">,
	state: ModuleRuntimeState,
): boolean {
	return isContentCenterVisible(module, state) && state.capabilityVerified && state.publicClaimAllowed;
}

export function isModuleType(value: string): value is ModuleType {
	return value === "core" || value === "conditional" || value === "optional";
}
