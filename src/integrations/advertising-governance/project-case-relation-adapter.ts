import { handleContentGet, RevisionRepository } from "emdash";
import { getDb } from "emdash/runtime";

import {
	createProjectCaseRelationResolver,
	type LinkedProjectSnapshot,
	type ProjectCaseRelationResolver,
	type ProjectCaseRelationSource,
} from "../../plugins/advertising-governance/index.ts";

type GetHostDb = typeof getDb;
type GetHostContent = typeof handleContentGet;
type HostDb = Awaited<ReturnType<GetHostDb>>;

export interface HostRevisionSnapshot {
	readonly collection: string;
	readonly entryId: string;
	readonly data: Record<string, unknown>;
}

export interface HostProjectCaseRelationDependencies {
	readonly getDb?: GetHostDb;
	readonly getContent?: GetHostContent;
	readonly getRevision?: (
		db: HostDb,
		revisionId: string,
	) => Promise<HostRevisionSnapshot | null>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyIdentifier(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value.length <= 300 &&
		value.trim() === value &&
		!/\s/.test(value)
	);
}

/**
 * Build the trusted host resolver consumed by the BE-02 native plugin.
 *
 * EmDash 1.8.0 policy events do not include project_cases relation ids. The
 * public content handler can hydrate both staged draft references
 * (`_references`) and live relation edges when includeDrafts is true. Using
 * that public API avoids direct access to internal relation repositories and
 * ensures a pending draft relation is visible before publish.
 */
export function createHostProjectCaseRelationResolver(
	dependencies: HostProjectCaseRelationDependencies = {},
): ProjectCaseRelationResolver {
	const resolveDb = dependencies.getDb ?? getDb;
	const getContent = dependencies.getContent ?? handleContentGet;
	const readRevision =
		dependencies.getRevision ??
		(async (db: HostDb, revisionId: string): Promise<HostRevisionSnapshot | null> => {
			const revision = await new RevisionRepository(db).findById(revisionId);
			if (!revision) return null;
			return {
				collection: revision.collection,
				entryId: revision.entryId,
				data: revision.data,
			};
		});

	return {
		async resolve(input) {
			let dbPromise: ReturnType<GetHostDb> | null = null;
			let projectIdByGroup: Map<string, string> | null = null;

			const getHostDb = (): ReturnType<GetHostDb> => {
				dbPromise ??= resolveDb();
				return dbPromise;
			};

			const loadCaseProjectReferences = async (): Promise<Map<string, string>> => {
				if (projectIdByGroup) return projectIdByGroup;

				const db = await getHostDb();
				const caseResult = await getContent(
					db,
					"cases",
					input.caseEntryId,
					input.caseLocale ?? undefined,
					{ includeDrafts: true },
					{ exactId: true },
				);
				if (!caseResult.success) {
					throw new Error("Case relation source could not read the Case entry");
				}

				const caseItem = caseResult.data.item;
				if (
					!isRecord(caseItem) ||
					caseItem.type !== "cases" ||
					caseItem.id !== input.caseEntryId
				) {
					throw new Error("Case relation source returned an invalid Case record");
				}

				const references = isRecord(caseItem.references) ? caseItem.references : null;
				const projectPage = references && isRecord(references.project) ? references.project : null;
				if (!projectPage || !Array.isArray(projectPage.children)) {
					throw new Error("project relation was not hydrated for this Case");
				}
				if (projectPage.nextCursor !== undefined) {
					throw new Error("project relation returned an incomplete page");
				}

				const resolved = new Map<string, string>();
				for (const child of projectPage.children) {
					if (
						!isRecord(child) ||
						child.collection !== "projects" ||
						!isNonEmptyIdentifier(child.id) ||
						!isNonEmptyIdentifier(child.translationGroup)
					) {
						throw new Error("project relation contains an invalid Project reference");
					}
					resolved.set(child.translationGroup, child.id);
				}
				projectIdByGroup = resolved;
				return resolved;
			};

			const source: ProjectCaseRelationSource = {
				async listLinkedProjectGroups(caseTranslationGroup) {
					if (caseTranslationGroup !== input.caseTranslationGroup) {
						throw new Error("Relation source received an unexpected translation group");
					}
					const resolved = await loadCaseProjectReferences();
					return [...resolved.keys()];
				},
				async getProjectSnapshot(projectGroup, caseLocale) {
					const resolved = await loadCaseProjectReferences();
					const projectId = resolved.get(projectGroup);
					if (!projectId) return null;

					const db = await getHostDb();
					const projectResult = await getContent(
						db,
						"projects",
						projectId,
						caseLocale ?? undefined,
						undefined,
						{ exactId: true },
					);
					if (!projectResult.success) return null;

					const project = projectResult.data.item;
					if (
						!isRecord(project) ||
						project.type !== "projects" ||
						project.id !== projectId ||
						!isRecord(project.data)
					) {
						return null;
					}

					// EmDash keeps saved draft-only data in the referenced revision and
					// leaves the content-table columns at their last published values.
					// Projects are never published, so the base columns alone would
					// miss every later Project edit. Overlay the current draft exactly
					// as EmDash's runtime content read does; a dangling or mismatched
					// pointer fails closed rather than validating stale data.
					let effectiveData: Record<string, unknown> = project.data;
					if (project.draftRevisionId !== undefined && project.draftRevisionId !== null) {
						if (!isNonEmptyIdentifier(project.draftRevisionId)) return null;
						let revision: HostRevisionSnapshot | null;
						try {
							revision = await readRevision(db, project.draftRevisionId);
						} catch {
							return null;
						}
						if (
							!revision ||
							revision.collection !== "projects" ||
							revision.entryId !== project.id ||
							!isRecord(revision.data)
						) {
							return null;
						}
						const revisionData = Object.fromEntries(
							Object.entries(revision.data).filter(([key]) => !key.startsWith("_")),
						);
						effectiveData = { ...project.data, ...revisionData };
					}

					const snapshot: LinkedProjectSnapshot = {
						id: project.id,
						status: typeof project.status === "string" ? project.status : null,
						data: effectiveData,
					};
					return snapshot;
				},
			};

			return createProjectCaseRelationResolver(source).resolve(input);
		},
	};
}
