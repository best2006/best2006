import type { Locale } from "../emdash/types.ts";
import type { PublicContentQuery, PublicEntryResult, PublicQueryResult } from "../emdash/types.ts";
import type {
	MediaDeliveryConfig,
	MediaDeliveryContext,
	MediaDeliveryDecision,
	MediaDeliveryInput,
} from "../emdash/media-delivery.ts";

export type { Locale } from "../emdash/types.ts";
export type { PublicContentQuery, PublicEntryResult, PublicQueryResult } from "../emdash/types.ts";
export type {
	MediaDeliveryConfig,
	MediaDeliveryContext,
	MediaDeliveryDecision,
	MediaDeliveryInput,
} from "../emdash/media-delivery.ts";

export type ModuleCode =
	| "P01"
	| "P02"
	| "P03"
	| "P04"
	| "P05"
	| "P06"
	| "P07"
	| "P08"
	| "P09"
	| "P10";

/** Formal Advertising V1.0 module IDs (DEMO baseline). Legacy spec keys are migration aliases only. */
export type ModuleId =
	| "storefront"
	| "letters"
	| "lightbox"
	| "wayfinding"
	| "facility"
	| "printing"
	| "landscape"
	| "metal"
	| "display"
	| "site-pack";

/** Historical spec keys accepted only when reading legacy drafts/migration records. */
export type LegacyModuleKey = "outdoor-facility" | "metal-facade" | "digital-display";

export type ModuleType = "core" | "conditional" | "optional";

/**
 * Module state dimensions are managed separately:
 * template support, enterprise enablement, capability verification and
 * public-claim permission. `core` support never implies enterprise capability.
 */
export type ModuleState = "supported" | "enabled" | "capabilityVerified" | "publicClaimAllowed";

export type CapabilityVerificationPolicy = "before-enable" | "before-public-claim";

export type OffBehavior = "hide-entry-preserve-data";

export interface IndustryModule {
	code: ModuleCode;
	/** Restricted formal module id; legacy keys never appear here. */
	id: ModuleId;
	name: string;
	type: ModuleType;
	requiredCollections: readonly string[];
	contentCenters: readonly string[];
	dependencies: readonly ModuleId[];
	defaultEnabled: boolean;
	defaultState: Readonly<Record<ModuleState, boolean>>;
	capabilityVerification: CapabilityVerificationPolicy;
	offBehavior: OffBehavior;
	boundary: string;
}

/** Public content centers never include internal `projects`. */
export type PublicCenterCollection = "products" | "cases" | "solutions" | "services" | "knowledge";

export interface ContentCenterTaxonomyRoute {
	taxonomy: string;
	listRoute: string;
	indexable: "by-audit" | false;
	noindexByDefault: boolean;
}

export interface ContentCenterDefinition {
	id: string;
	collection: PublicCenterCollection;
	label: string;
	/** Explicit route base, e.g. `/products` (no root catch-all). */
	route: string;
	listRoute: string;
	detailRoute: string;
	listTemplate: string;
	detailTemplate: string;
	taxonomies: readonly string[];
	/** Public scalar filter fields only; non-scalar fields are never listed. */
	filterFields: readonly string[];
	taxonomyRoutes: readonly ContentCenterTaxonomyRoute[];
	locales: readonly Locale[];
	indexable: boolean;
	publicOnly: true;
	publishedOnly: true;
	publishGate: string;
	semanticFilterKeys?: readonly string[];
}

export interface IndustryRegistryRoute {
	center: string;
	list: string;
	detail: string;
}

export interface IndustryRegistry {
	packId: string;
	packVersion: string;
	manifestHash: string;
	modules: readonly IndustryModule[];
	contentCenters: readonly ContentCenterDefinition[];
	routes: readonly IndustryRegistryRoute[];
	conflicts: readonly string[];
	warnings?: readonly string[];
}

export interface SeedCompositionResult {
	seedPath: "seed/seed.json";
	baseSeedPath?: "seed/base.seed.json";
	registryPath: "src/industry/active.json";
	manifestHash: string;
	added: string[];
	deprecated: string[];
	conflicts: string[];
	warnings: string[];
}
