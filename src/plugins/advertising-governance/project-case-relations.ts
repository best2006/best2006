export const PROJECT_CASES_RELATION_SLUG = "project_cases" as const;

/**
 * Trusted host relation-resolution input. It contains only immutable identity
 * from the EmDash content hook event; it deliberately excludes `content.data`,
 * client-supplied fields and the test/compatibility `references.project` shape.
 */
export interface ProjectCaseRelationInput {
	readonly relation: typeof PROJECT_CASES_RELATION_SLUG;
	readonly caseEntryId: string;
	readonly caseTranslationGroup: string;
	readonly caseLocale: string | null;
	readonly caseSlug: string | null;
}

export interface LinkedProjectSnapshot {
	readonly id: string;
	readonly status?: string | null;
	readonly data: Record<string, unknown>;
}

export type ProjectCaseRelationResolution =
	| { readonly status: "none" }
	| { readonly status: "linked"; readonly project: LinkedProjectSnapshot }
	| { readonly status: "error"; readonly code?: string };

/**
 * Read-only trusted port consumed by the native plugin hooks. The host
 * implementation derives the Case's linked Project from the real
 * `project_cases` relation edges, never from ordinary content fields.
 */
export interface ProjectCaseRelationResolver {
	resolve(input: ProjectCaseRelationInput): Promise<ProjectCaseRelationResolution>;
}

/**
 * Narrow read-only source interface for the host-side adapter. The plugin
 * supplies `createProjectCaseRelationResolver()` to enforce empty/multiple/
 * error semantics uniformly.
 */
export interface ProjectCaseRelationSource {
	/**
	 * Return the `parent_group` values linked from the Case's translation group
	 * through the real `project_cases` relation. Return `[]` only when the query
	 * succeeded and no edge exists.
	 */
	listLinkedProjectGroups(caseTranslationGroup: string): Promise<readonly string[]>;
	/**
	 * Resolve one relation-edge `parent_group` to the Project content record
	 * used for publish checks. Return `null` when it cannot be resolved.
	 */
	getProjectSnapshot(
		projectGroup: string,
		caseLocale: string | null,
	): Promise<LinkedProjectSnapshot | null>;
}

export type TrustedProjectCaseRelation =
	| { readonly status: "none" }
	| { readonly status: "linked"; readonly project: LinkedProjectSnapshot }
	| { readonly status: "error" };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
	return Object.keys(record).every((key) => allowed.includes(key));
}

function hasControlCharacter(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 32 || code === 127) return true;
	}
	return false;
}

function safeIdentifier(value: unknown, maxLength: number): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value.length <= maxLength &&
		value.trim() === value &&
		!/\s/.test(value) &&
		!hasControlCharacter(value)
	);
}

function safeOptionalText(value: unknown, maxLength: number): string | null | undefined {
	if (value === undefined || value === null || value === "") return null;
	if (
		typeof value !== "string" ||
		value.length > maxLength ||
		hasControlCharacter(value)
	) {
		return undefined;
	}
	return value;
}

export function normalizeLinkedProjectSnapshot(value: unknown): LinkedProjectSnapshot | null {
	if (!isRecord(value) || !hasOnlyKeys(value, ["id", "status", "data"])) return null;
	if (!safeIdentifier(value.id, 300)) return null;
	if (!isRecord(value.data)) return null;
	if (
		value.status !== undefined &&
		value.status !== null &&
		(typeof value.status !== "string" || hasControlCharacter(value.status))
	) {
		return null;
	}
	return {
		id: value.id,
		status: typeof value.status === "string" ? value.status : null,
		data: value.data,
	};
}

export function normalizeProjectCaseRelationResolution(
	value: unknown,
): ProjectCaseRelationResolution | null {
	if (!isRecord(value) || typeof value.status !== "string") return null;
	if (value.status === "none") {
		return hasOnlyKeys(value, ["status"]) ? { status: "none" } : null;
	}
	if (value.status === "error") {
		if (!hasOnlyKeys(value, ["status", "code"])) return null;
		if (value.code === undefined) return { status: "error" };
		if (!safeIdentifier(value.code, 80)) return null;
		return { status: "error", code: value.code };
	}
	if (value.status === "linked") {
		if (!hasOnlyKeys(value, ["status", "project"])) return null;
		const project = normalizeLinkedProjectSnapshot(value.project);
		if (!project) return null;
		return { status: "linked", project };
	}
	return null;
}

/**
 * Build the port input from the real EmDash policy event content. A missing or
 * malformed translation group fails closed because relation edges are keyed by
 * translation group.
 */
export function buildProjectCaseRelationInput(content: unknown): ProjectCaseRelationInput | null {
	if (!isRecord(content)) return null;
	if (!safeIdentifier(content.id, 300)) return null;
	if (!safeIdentifier(content.translationGroup, 300)) return null;
	const caseLocale = safeOptionalText(content.locale, 64);
	const caseSlug = safeOptionalText(content.slug, 200);
	if (caseLocale === undefined || caseSlug === undefined) return null;
	return Object.freeze({
		relation: PROJECT_CASES_RELATION_SLUG,
		caseEntryId: content.id,
		caseTranslationGroup: content.translationGroup,
		caseLocale,
		caseSlug,
	});
}

/**
 * Host adapter factory. It centralizes the trusted semantics:
 * - no edges => `{ status: "none" }` (authoritative zero links);
 * - exactly one edge and a valid Project snapshot => `{ status: "linked" }`;
 * - more than one edge, missing Project, invalid snapshot or any source error
 *   => `{ status: "error" }`, which the publish policy treats as fail closed.
 */
export function createProjectCaseRelationResolver(
	source: ProjectCaseRelationSource,
): ProjectCaseRelationResolver {
	return {
		async resolve(input) {
			try {
				const groups = await source.listLinkedProjectGroups(input.caseTranslationGroup);
				if (!Array.isArray(groups)) {
					return { status: "error", code: "INVALID_RELATION_SOURCE_RESULT" };
				}
				const uniqueGroups = new Set<string>();
				for (const group of groups) {
					if (!safeIdentifier(group, 300)) {
						return { status: "error", code: "INVALID_PROJECT_GROUP" };
					}
					uniqueGroups.add(group);
				}
				if (uniqueGroups.size === 0) return { status: "none" };
				if (uniqueGroups.size > 1) {
					return { status: "error", code: "MULTIPLE_LINKED_PROJECTS" };
				}
				const projectGroup = uniqueGroups.values().next().value as string;
				const snapshot = normalizeLinkedProjectSnapshot(
					await source.getProjectSnapshot(projectGroup, input.caseLocale),
				);
				if (!snapshot) return { status: "error", code: "LINKED_PROJECT_NOT_RESOLVED" };
				return { status: "linked", project: snapshot };
			} catch {
				return { status: "error", code: "RELATION_LOOKUP_FAILED" };
			}
		},
	};
}

/**
 * Invoke an injected resolver once for a Case hook event and reduce every
 * malformed/error path to the single fail-closed `error` state used by policy.
 */
export async function resolveTrustedProjectCaseRelation(
	content: unknown,
	resolver: ProjectCaseRelationResolver | undefined,
): Promise<TrustedProjectCaseRelation> {
	const input = buildProjectCaseRelationInput(content);
	if (!input || !resolver || typeof resolver.resolve !== "function") {
		return { status: "error" };
	}
	try {
		const raw = await resolver.resolve(input);
		const normalized = normalizeProjectCaseRelationResolution(raw);
		if (!normalized || normalized.status === "error") return { status: "error" };
		return normalized;
	} catch {
		return { status: "error" };
	}
}

