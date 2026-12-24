import componentsMappingJson from "../../../industry-packs/advertising/mappings/components.json" with { type: "json" };
import routesMappingJson from "../../../industry-packs/advertising/mappings/routes.json" with { type: "json" };
import packJson from "../../../industry-packs/advertising/pack.json" with { type: "json" };
import attributesJson from "../../../industry-packs/advertising/attributes/attributes.json" with { type: "json" };
import enumsJson from "../../../industry-packs/advertising/dictionaries/enums.json" with { type: "json" };
import productsCenter from "../../../industry-packs/advertising/content-centers/products.json" with { type: "json" };
import casesCenter from "../../../industry-packs/advertising/content-centers/cases.json" with { type: "json" };
import solutionsCenter from "../../../industry-packs/advertising/content-centers/solutions.json" with { type: "json" };
import servicesCenter from "../../../industry-packs/advertising/content-centers/services.json" with { type: "json" };
import knowledgeCenter from "../../../industry-packs/advertising/content-centers/knowledge.json" with { type: "json" };
import productsType from "../../../industry-packs/advertising/content-types/products.json" with { type: "json" };
import casesType from "../../../industry-packs/advertising/content-types/cases.json" with { type: "json" };
import solutionsType from "../../../industry-packs/advertising/content-types/solutions.json" with { type: "json" };
import servicesType from "../../../industry-packs/advertising/content-types/services.json" with { type: "json" };
import knowledgeType from "../../../industry-packs/advertising/content-types/knowledge.json" with { type: "json" };
import type {
	ContentCenterDefinition,
	PublicCenterCollection,
} from "../../lib/content/contracts.ts";
import type { UiKey } from "../../i18n/dictionaries.ts";

export interface SchemaFieldValidation {
	readonly options?: readonly string[];
	readonly min?: number;
	readonly max?: number;
	readonly maxItems?: number;
	readonly minLength?: number;
	readonly maxLength?: number;
}

export interface SchemaFieldDefinition {
	readonly slug: string;
	readonly label?: string;
	readonly type: string;
	readonly required?: boolean;
	readonly indexed?: boolean;
	readonly searchable?: boolean;
	readonly defaultValue?: unknown;
	readonly validation?: SchemaFieldValidation;
}

export interface ContentTypeSchema {
	readonly id: string;
	readonly collection: {
		readonly slug: string;
		readonly label: string;
		readonly labelSingular?: string;
		readonly description?: string;
		readonly urlPattern?: string;
		readonly routable?: boolean;
		readonly titleField?: string;
		readonly fields: readonly SchemaFieldDefinition[];
	};
}

export interface EntityComponentMapping {
	readonly collection: string;
	readonly center: string;
	readonly components: Readonly<Record<string, string>>;
	readonly relationFields?: readonly string[];
	readonly neverRenderFields?: readonly string[];
}

export interface EnumDictionary {
	readonly id: string;
	readonly label: string;
	readonly options: readonly { readonly code: string; readonly label: string }[];
}

export interface PublicAttributeDefinition {
	readonly id: string;
	readonly label: string;
	readonly dataType: string;
	readonly unit: string | null;
	readonly enumDictionary: string | null;
	readonly public: string;
	readonly storage?: {
		readonly fields?: readonly { readonly collection: string; readonly field: string }[];
	};
}

export interface ComponentMappingDocument {
	readonly templates: Readonly<Record<string, unknown>>;
	readonly entityMappings: readonly EntityComponentMapping[];
	readonly internalCollections: readonly { readonly collection: string; readonly publicComponent: null }[];
	readonly relationRendering: {
		readonly publicRelations: readonly string[];
		readonly nonPublicRelations: readonly string[];
	};
}

export interface RouteMappingDocument {
	readonly reservedSystemRoutes: readonly string[];
	readonly forbiddenRoutePatterns: readonly { readonly pattern: string; readonly reason: string }[];
	readonly contentCenterRoutes: readonly {
		readonly center: PublicCenterCollection;
		readonly collection: PublicCenterCollection;
		readonly list: string;
		readonly detail: string;
		readonly taxonomyRoutes: readonly {
			readonly taxonomy: string;
			readonly list: string;
			readonly indexable: "by-audit" | false;
			readonly noindexByDefault: boolean;
		}[];
	}[];
	readonly projectRoutes: readonly unknown[];
}

export interface ContentCenterWithPagination extends ContentCenterDefinition {
	readonly pagination?: {
		readonly mode: "cursor";
		readonly defaultLimit: number;
		readonly maxLimit: number;
	};
}

const rawCenters = [
	productsCenter,
	casesCenter,
	solutionsCenter,
	servicesCenter,
	knowledgeCenter,
] as unknown as ContentCenterWithPagination[];

const rawSchemas = [
	productsType,
	casesType,
	solutionsType,
	servicesType,
	knowledgeType,
] as unknown as ContentTypeSchema[];

export const CONTENT_CENTERS: readonly ContentCenterWithPagination[] = rawCenters;
export const CONTENT_TYPE_SCHEMAS: Readonly<Record<PublicCenterCollection, ContentTypeSchema>> = {
	products: rawSchemas.find((item) => item.collection.slug === "products")!,
	cases: rawSchemas.find((item) => item.collection.slug === "cases")!,
	solutions: rawSchemas.find((item) => item.collection.slug === "solutions")!,
	services: rawSchemas.find((item) => item.collection.slug === "services")!,
	knowledge: rawSchemas.find((item) => item.collection.slug === "knowledge")!,
};

export const COMPONENT_MAPPING = componentsMappingJson as unknown as ComponentMappingDocument;
export const ROUTE_MAPPING = routesMappingJson as unknown as RouteMappingDocument;
export const PACK_DOCUMENT = packJson as unknown as {
	readonly id: string;
	readonly version: string;
	readonly modules: readonly {
		readonly id: string;
		readonly name: string;
		readonly type: string;
		readonly contentCenters: readonly string[];
	}[];
};
export const ATTRIBUTE_DEFINITIONS = (attributesJson as unknown as {
	attributes: readonly PublicAttributeDefinition[];
}).attributes;
export const ENUM_DICTIONARIES = (enumsJson as unknown as {
	enums: readonly EnumDictionary[];
}).enums;

const CENTER_BY_COLLECTION = new Map<PublicCenterCollection, ContentCenterWithPagination>(
	CONTENT_CENTERS.map((center) => [center.collection, center]),
);

const ENUM_BY_ID = new Map(ENUM_DICTIONARIES.map((dictionary) => [dictionary.id, dictionary]));

export const PUBLIC_CENTER_COLLECTIONS: readonly PublicCenterCollection[] = [
	"products",
	"cases",
	"solutions",
	"services",
	"knowledge",
];

export function isPublicCenterCollection(value: unknown): value is PublicCenterCollection {
	return typeof value === "string" && (PUBLIC_CENTER_COLLECTIONS as readonly string[]).includes(value);
}

export function getContentCenter(collection: PublicCenterCollection): ContentCenterWithPagination {
	const center = CENTER_BY_COLLECTION.get(collection);
	if (!center) throw new RangeError(`Unsupported public content center: ${collection}`);
	return center;
}

export function getCenterSchema(collection: PublicCenterCollection): ContentTypeSchema {
	return CONTENT_TYPE_SCHEMAS[collection];
}

export function getFieldDefinition(
	collection: PublicCenterCollection,
	fieldSlug: string,
): SchemaFieldDefinition | undefined {
	return getCenterSchema(collection).collection.fields.find((field) => field.slug === fieldSlug);
}

export function getComponentMapping(collection: PublicCenterCollection): EntityComponentMapping | undefined {
	return COMPONENT_MAPPING.entityMappings.find((mapping) => mapping.collection === collection);
}

export function getEnumDictionary(id: string | null | undefined): EnumDictionary | undefined {
	return id ? ENUM_BY_ID.get(id) : undefined;
}

export function getEnumLabel(enumId: string | null | undefined, code: string): string {
	return getEnumDictionary(enumId)?.options.find((option) => option.code === code)?.label ?? code;
}

export function getModuleDisplayName(moduleId: string | null | undefined): string | null {
	if (!moduleId || moduleId === "general") return null;
	return PACK_DOCUMENT.modules.find((module) => module.id === moduleId)?.name ?? null;
}

export function getTaxonomyRoute(
	center: ContentCenterDefinition,
	taxonomyName: string,
): ContentCenterDefinition["taxonomyRoutes"][number] | undefined {
	return center.taxonomyRoutes.find((route) => route.taxonomy === taxonomyName);
}

export function getCenterRouteBase(collection: PublicCenterCollection): string {
	return getContentCenter(collection).route;
}

export function listPaginationLimit(collection: PublicCenterCollection): number {
	return getContentCenter(collection).pagination?.defaultLimit ?? 12;
}

export function centerTitleKey(collection: PublicCenterCollection): UiKey {
	return `center.${collection}.title`;
}

export function centerDescriptionKey(collection: PublicCenterCollection): UiKey {
	return `center.${collection}.description`;
}

/**
 * The label used in breadcrumbs stays in sync with the primary navigation
 * wording instead of the longer page-title copy used by content centers.
 */
export function centerNavigationKey(collection: PublicCenterCollection): UiKey {
	switch (collection) {
		case "products":
			return "nav.products";
		case "cases":
			return "nav.cases";
		case "solutions":
			return "nav.solutions";
		case "services":
			return "nav.services";
		case "knowledge":
			return "nav.knowledge";
	}
}
