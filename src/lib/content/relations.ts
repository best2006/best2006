export type RelationPublicResolution = "never" | "published-targets-only";

export interface RelationDeclaration {
	slug: string;
	parentCollection: string;
	childCollection: string;
	direction: "parent-to-child";
	fieldOnParent: string | null;
	fieldOnChild: string | null;
	cardinality: {
		readonly maxChildrenPerParent: number | null;
		readonly maxParentsPerChild: number | null;
	};
	public: boolean;
	publicResolution: RelationPublicResolution;
	publishedTargetsOnly: true;
	draftTargetBehavior: "omit";
	description: string;
}

/**
 * Internal Project → Case link. One Project may have many Cases; each Case has
 * at most one Project. The Project end is never resolved for anonymous visitors.
 */
export const PROJECT_CASES_RELATION = {
	slug: "project_cases",
	parentCollection: "projects",
	childCollection: "cases",
	direction: "parent-to-child",
	fieldOnParent: "cases",
	fieldOnChild: "project",
	cardinality: { maxChildrenPerParent: null, maxParentsPerChild: 1 },
	public: false,
	publicResolution: "never",
	publishedTargetsOnly: true,
	draftTargetBehavior: "omit",
	description:
		"Internal Project ↔ public Case link. Case publish/schedule must prove a valid Project link or an approved independent source policy with evidence.",
} as const satisfies RelationDeclaration;

/** Public related-content relations. Only published, publicly visible targets may be rendered. */
export const PUBLIC_RELATIONS = [
	{
		slug: "related_products",
		parentCollection: "products",
		childCollection: "products",
		direction: "parent-to-child",
		fieldOnParent: "related_products",
		fieldOnChild: null,
		cardinality: { maxChildrenPerParent: 4, maxParentsPerChild: null },
		public: true,
		publicResolution: "published-targets-only",
		publishedTargetsOnly: true,
		draftTargetBehavior: "omit",
		description: "Self-relation: a product may reference up to 4 related products.",
	},
	{
		slug: "related_cases",
		parentCollection: "cases",
		childCollection: "cases",
		direction: "parent-to-child",
		fieldOnParent: "related_cases",
		fieldOnChild: null,
		cardinality: { maxChildrenPerParent: 6, maxParentsPerChild: null },
		public: true,
		publicResolution: "published-targets-only",
		publishedTargetsOnly: true,
		draftTargetBehavior: "omit",
		description: "Self-relation: a case may reference up to 6 related cases.",
	},
	{
		slug: "related_services",
		parentCollection: "services",
		childCollection: "services",
		direction: "parent-to-child",
		fieldOnParent: "related_services",
		fieldOnChild: null,
		cardinality: { maxChildrenPerParent: 4, maxParentsPerChild: null },
		public: true,
		publicResolution: "published-targets-only",
		publishedTargetsOnly: true,
		draftTargetBehavior: "omit",
		description: "Self-relation: a service may reference up to 4 related services.",
	},
	{
		slug: "related_knowledge",
		parentCollection: "knowledge",
		childCollection: "knowledge",
		direction: "parent-to-child",
		fieldOnParent: "related_knowledge",
		fieldOnChild: null,
		cardinality: { maxChildrenPerParent: 6, maxParentsPerChild: null },
		public: true,
		publicResolution: "published-targets-only",
		publishedTargetsOnly: true,
		draftTargetBehavior: "omit",
		description: "Self-relation: a knowledge article may reference up to 6 related articles.",
	},
	{
		slug: "solution_products",
		parentCollection: "solutions",
		childCollection: "products",
		direction: "parent-to-child",
		fieldOnParent: "related_products",
		fieldOnChild: null,
		cardinality: { maxChildrenPerParent: 12, maxParentsPerChild: null },
		public: true,
		publicResolution: "published-targets-only",
		publishedTargetsOnly: true,
		draftTargetBehavior: "omit",
		description: "A solution may reference up to 12 related products.",
	},
	{
		slug: "solution_cases",
		parentCollection: "solutions",
		childCollection: "cases",
		direction: "parent-to-child",
		fieldOnParent: "related_cases",
		fieldOnChild: null,
		cardinality: { maxChildrenPerParent: 8, maxParentsPerChild: null },
		public: true,
		publicResolution: "published-targets-only",
		publishedTargetsOnly: true,
		draftTargetBehavior: "omit",
		description: "A solution may reference up to 8 related cases.",
	},
	{
		slug: "solution_services",
		parentCollection: "solutions",
		childCollection: "services",
		direction: "parent-to-child",
		fieldOnParent: "related_services",
		fieldOnChild: null,
		cardinality: { maxChildrenPerParent: 8, maxParentsPerChild: null },
		public: true,
		publicResolution: "published-targets-only",
		publishedTargetsOnly: true,
		draftTargetBehavior: "omit",
		description: "A solution may reference up to 8 related services.",
	},
] as const satisfies readonly RelationDeclaration[];

export const ALL_RELATIONS: readonly RelationDeclaration[] = [
	PROJECT_CASES_RELATION,
	...PUBLIC_RELATIONS,
];

const PUBLIC_RELATION_SLUGS: ReadonlySet<string> = new Set(PUBLIC_RELATIONS.map((relation) => relation.slug));

export function isPublicRelation(slug: string): boolean {
	return PUBLIC_RELATION_SLUGS.has(slug);
}

/** Only public relations may be resolved for anonymous visitors; `project_cases` is always rejected. */
export function assertPublicRelation(slug: string): void {
	if (!isPublicRelation(slug)) {
		throw new RangeError(`Relation "${slug}" is not publicly resolvable`);
	}
}
