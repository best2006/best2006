import packJson from "../../industry-packs/advertising/pack.json" with { type: "json" };
import modulesConfigJson from "../../site-config/modules.json" with { type: "json" };
import type {
	ModuleId,
	ModuleType,
	OffBehavior,
	PublicCenterCollection,
} from "../lib/content/contracts.ts";
import {
	FORMAL_MODULE_IDS,
	isContentCenterVisible,
	type ModuleRuntimeState,
} from "../lib/content/module-state.ts";

export interface PackModuleDefinition {
	readonly code: string;
	readonly id: ModuleId;
	readonly name: string;
	readonly type: ModuleType;
	readonly defaultEnabled: boolean;
	readonly dependencies: readonly string[];
	readonly requiredCollections: readonly string[];
	readonly contentCenters: readonly PublicCenterCollection[];
	readonly offBehavior: OffBehavior;
}

export interface EnterpriseModuleState {
	readonly enabled: boolean;
	readonly capabilityVerified: boolean;
	readonly publicClaimAllowed: boolean;
}

export interface SiteModulesConfig {
	readonly defaults: Readonly<Record<string, Partial<EnterpriseModuleState>>>;
}

export interface RuntimeModuleDefinition extends PackModuleDefinition {
	readonly state: ModuleRuntimeState;
}

const PACK_MODULES = (packJson as unknown as { modules: PackModuleDefinition[] }).modules;
const DEFAULT_SITE_MODULES = modulesConfigJson as unknown as SiteModulesConfig;

export function resolveModuleRuntime(
	siteConfig: SiteModulesConfig = DEFAULT_SITE_MODULES,
): readonly RuntimeModuleDefinition[] {
	return PACK_MODULES.map((module) => {
		const configured = siteConfig.defaults?.[module.id];
		const enabled =
			typeof configured?.enabled === "boolean" ? configured.enabled : module.defaultEnabled === true;
		return {
			...module,
			state: {
				supported: true,
				enabled,
				capabilityVerified: configured?.capabilityVerified === true,
				publicClaimAllowed: configured?.publicClaimAllowed === true,
			},
		};
	});
}

export function visibleModuleIds(
	runtime: readonly RuntimeModuleDefinition[] = resolveModuleRuntime(),
): readonly ModuleId[] {
	return runtime
		.filter((module) =>
			isContentCenterVisible(
				{ type: module.type, offBehavior: module.offBehavior },
				module.state,
			),
		)
		.map((module) => module.id);
}

export function primaryModulesForCenter(
	center: PublicCenterCollection,
	runtime: readonly RuntimeModuleDefinition[] = resolveModuleRuntime(),
): readonly ModuleId[] {
	const visible = new Set(visibleModuleIds(runtime));
	return runtime
		.filter((module) => module.contentCenters.includes(center) && visible.has(module.id))
		.map((module) => module.id);
}

export function isCenterVisible(
	center: PublicCenterCollection,
	runtime: readonly RuntimeModuleDefinition[] = resolveModuleRuntime(),
): boolean {
	return primaryModulesForCenter(center, runtime).length > 0;
}

export function visibleCenterIds(
	runtime: readonly RuntimeModuleDefinition[] = resolveModuleRuntime(),
): readonly PublicCenterCollection[] {
	const centers = new Set<PublicCenterCollection>();
	for (const module of runtime) {
		if (
			isContentCenterVisible(
				{ type: module.type, offBehavior: module.offBehavior },
				module.state,
			)
		) {
			for (const center of module.contentCenters) centers.add(center);
		}
	}
	return [...centers];
}

/**
 * Content with no module assignment (or `general`) follows the center entry.
 * Content assigned to a disabled, unverified, or unknown module is hidden.
 * This is a view-layer decision only; it never mutates or deletes CMS data.
 */
export function isEntryVisibleForCenter(
	data: unknown,
	center: PublicCenterCollection,
	runtime: readonly RuntimeModuleDefinition[] = resolveModuleRuntime(),
): boolean {
	if (!isCenterVisible(center, runtime)) return false;
	if (typeof data !== "object" || data === null || Array.isArray(data)) return false;
	const primaryModule = (data as Record<string, unknown>).primary_module;
	if (primaryModule === undefined || primaryModule === null || primaryModule === "" || primaryModule === "general") {
		return true;
	}
	if (typeof primaryModule !== "string") return false;
	return (primaryModulesForCenter(center, runtime) as readonly string[]).includes(primaryModule);
}

export function filterEntriesForCenter<T>(
	entries: readonly T[],
	getData: (entry: T) => unknown,
	center: PublicCenterCollection,
	runtime: readonly RuntimeModuleDefinition[] = resolveModuleRuntime(),
): T[] {
	return entries.filter((entry) => isEntryVisibleForCenter(getData(entry), center, runtime));
}

export function assertFormalModuleConfig(
	siteConfig: SiteModulesConfig = DEFAULT_SITE_MODULES,
): { readonly ok: boolean; readonly unknownKeys: readonly string[]; readonly missingKeys: readonly ModuleId[] } {
	const configured = Object.keys(siteConfig.defaults ?? {});
	const known = new Set<string>(FORMAL_MODULE_IDS);
	return {
		ok: configured.every((key) => known.has(key)) && FORMAL_MODULE_IDS.every((key) => configured.includes(key)),
		unknownKeys: configured.filter((key) => !known.has(key)),
		missingKeys: FORMAL_MODULE_IDS.filter((key) => !configured.includes(key)),
	};
}
