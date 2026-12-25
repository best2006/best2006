import {
	ContentSaveRejectedError,
	PluginRouteError,
	definePlugin,
	pluginResponse,
	type PluginRoute,
} from "emdash";

import {
	ProjectAccessError,
	createProjectAccessService,
	privateEvidenceStorageKey,
	projectGrantStorageKey,
	PROJECT_RESTRICTED_FIELDS,
	normalizePrivateEvidenceReference,
	normalizeProjectGrant,
	type PrivateEvidenceBackend,
	type ProjectAccessActor,
	type ProjectAccessRepository,
	type ProjectAuditRecord,
	type ProjectContentSource,
} from "./project-access.ts";
import {
	evaluateDemoClaimSaveGuard,
	evaluateDemoOriginPublishGate,
	evaluatePublishPolicy,
	toPublishPolicyDecision,
	toSaveRejectionMessage,
} from "./publish-policy.ts";
import {
	resolveTrustedProjectCaseRelation,
	type ProjectCaseRelationResolver,
} from "./project-case-relations.ts";
import {
	evaluateProductCategoryModuleConsistency,
	type ProductCategoryTerm,
} from "../../lib/content/product-module-map.ts";

export const ADVERTISING_GOVERNANCE_PLUGIN_ID = "advertising-governance";
export const ADVERTISING_GOVERNANCE_PLUGIN_VERSION = "1.0.0";

export interface AdvertisingGovernancePluginOptions {
	readonly now?: () => Date;
	readonly randomId?: () => string;
	/** Set false for an owner-operated site that publishes without a review workflow. */
	readonly publishPolicyEnabled?: boolean;
	/**
	 * Trusted read-only host port for deriving project_cases relation membership
	 * from real EmDash relation edges. The standard EmDash 1.8 hook event does
	 * not provide relation ids, so omitting this port makes Case publishing and
	 * scheduling fail closed.
	 */
	readonly projectCaseRelationResolver?: ProjectCaseRelationResolver;
	/**
	 * Optional host-supplied Project access repository. A repository used for
	 * grant writes MUST implement the atomic `commitGrantWithAudit` port. The
	 * default plugin-storage adapter intentionally does not implement it, so
	 * grant writes fail closed until the host supplies an atomic backend.
	 */
	readonly projectAccessRepository?: ProjectAccessRepository;
	/**
	 * Independent private evidence backend. Never pass the public MEDIA bucket
	 * binding or its public CDN. When omitted, private evidence reads fail closed.
	 */
	readonly privateEvidenceBackend?: PrivateEvidenceBackend;
}

interface StorageCollectionLike {
	get(id: string): Promise<unknown | null>;
	put(id: string, value: unknown): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function storageCollection(
	storage: unknown,
	name: "project_access_grants" | "project_audit_log" | "private_evidence_index",
): StorageCollectionLike {
	if (!isRecord(storage)) {
		throw new ProjectAccessError(
			"PROJECT_ACCESS_UNAVAILABLE",
			503,
			"Project access could not be completed",
		);
	}
	const collection = storage[name];
	if (
		!isRecord(collection) ||
		typeof collection.get !== "function" ||
		typeof collection.put !== "function"
	) {
		throw new ProjectAccessError(
			"PROJECT_ACCESS_UNAVAILABLE",
			503,
			"Project access could not be completed",
		);
	}
	return collection as unknown as StorageCollectionLike;
}

function createRepository(ctx: {
	readonly storage: unknown;
}): ProjectAccessRepository {
	const grants = () => storageCollection(ctx.storage, "project_access_grants");
	const audit = () => storageCollection(ctx.storage, "project_audit_log");
	const evidence = () => storageCollection(ctx.storage, "private_evidence_index");

	return {
		async getGrant(userId, projectId) {
			return normalizeProjectGrant(
				await grants().get(projectGrantStorageKey(userId, projectId)),
				userId,
				projectId,
			);
		},
		async getPrivateEvidence(mediaId) {
			return normalizePrivateEvidenceReference(
				await evidence().get(privateEvidenceStorageKey(mediaId)),
			);
		},
		async appendAudit(record: ProjectAuditRecord) {
			// Append-only: each record has its own immutable key; never update/delete.
			await audit().put(record.auditId, record);
		},
	};
}

function repositoryFor(
	ctx: { readonly storage: unknown },
	options: AdvertisingGovernancePluginOptions,
): ProjectAccessRepository {
	return options.projectAccessRepository ?? createRepository(ctx);
}

function createContentSource(ctx: {
	readonly content?: {
		get(collection: string, id: string): Promise<{
			readonly id: string;
			readonly status?: string | null;
			readonly data: Record<string, unknown>;
		} | null>;
	};
}): ProjectContentSource {
	return {
		async get(collection, id) {
			if (!ctx.content || typeof ctx.content.get !== "function") {
				throw new Error("Content read capability unavailable");
			}
			const entry = await ctx.content.get(collection, id);
			if (!entry) return null;
			return {
				id: entry.id,
				status: typeof entry.status === "string" ? entry.status : null,
				data: isRecord(entry.data) ? entry.data : {},
			};
		},
	};
}

function actorFromUser(user: unknown): ProjectAccessActor | undefined {
	if (!isRecord(user)) return undefined;
	if (typeof user.id !== "string" || typeof user.role !== "number") return undefined;
	return { id: user.id, role: user.role };
}

function routeError(error: unknown): PluginRouteError {
	if (error instanceof ProjectAccessError) {
		switch (error.status) {
			case 400:
				return new PluginRouteError(error.code, error.message, 400);
			case 403:
				return new PluginRouteError(error.code, error.message, 403);
			case 404:
				return new PluginRouteError(error.code, error.message, 404);
			default:
				return new PluginRouteError(error.code, error.message, 503);
		}
	}
	return new PluginRouteError(
		"PROJECT_ACCESS_UNAVAILABLE",
		"Project access could not be completed",
		503,
	);
}

const RESTRICTED_FIELD_SET: ReadonlySet<string> = new Set(PROJECT_RESTRICTED_FIELDS);

function inputRecord(value: unknown, allowedKeys: readonly string[]): Record<string, unknown> {
	if (!isRecord(value)) throw PluginRouteError.badRequest("Invalid project request");
	const keys = Object.keys(value);
	if (keys.some((key) => !allowedKeys.includes(key))) {
		throw PluginRouteError.badRequest("Invalid project request");
	}
	return value;
}

function requiredId(value: unknown): string {
	if (typeof value !== "string" || value.length === 0 || value.length > 200) {
		throw PluginRouteError.badRequest("Invalid project request");
	}
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 32 || code === 127) {
			throw PluginRouteError.badRequest("Invalid project request");
		}
	}
	return value;
}

function parseProjectReadInput(value: unknown): { projectId: string } {
	const input = inputRecord(value, ["projectId"]);
	return { projectId: requiredId(input.projectId) };
}

function parseProjectEvidenceReadInput(value: unknown): {
	projectId: string;
	mediaId: string;
	download: boolean;
} {
	const input = inputRecord(value, ["projectId", "mediaId", "download"]);
	if (input.download !== undefined && typeof input.download !== "boolean") {
		throw PluginRouteError.badRequest("Invalid project request");
	}
	return {
		projectId: requiredId(input.projectId),
		mediaId: requiredId(input.mediaId),
		download: input.download === true,
	};
}

function parseProjectGrantPutInput(value: unknown): {
	userId: string;
	projectId: string;
	access: "enterprise_editor" | "reviewer";
	restrictedFields: string[];
} {
	const input = inputRecord(value, ["userId", "projectId", "access", "restrictedFields"]);
	if (input.access !== "enterprise_editor" && input.access !== "reviewer") {
		throw PluginRouteError.badRequest("Invalid project grant");
	}
	const restrictedFields = input.restrictedFields ?? [];
	if (
		!Array.isArray(restrictedFields) ||
		restrictedFields.some(
			(field) => typeof field !== "string" || !RESTRICTED_FIELD_SET.has(field),
		)
	) {
		throw PluginRouteError.badRequest("Invalid project grant");
	}
	return {
		userId: requiredId(input.userId),
		projectId: requiredId(input.projectId),
		access: input.access,
		restrictedFields: [...new Set(restrictedFields as string[])],
	};
}

/**
 * Trusted native EmDash plugin factory. The site wiring must pass this module
 * as a native descriptor in the EmDash integration; it is intentionally not
 * wired here because astro.config.mjs is outside the BE-02 file boundary.
 */
export function createPlugin(options: AdvertisingGovernancePluginOptions = {}) {
	const now = options.now ?? (() => new Date());
	// The narrow content:beforeSave guard is registered only for the host-wired
	// plugin (production plugin-entry injects projectAccessRepository). The bare
	// factory without trusted host ports keeps its historical hook surface.
	const saveGuardEnabled = options.projectAccessRepository !== undefined;
	const publishPolicyEnabled = options.publishPolicyEnabled !== false;

	const productCategoryModuleIssues = async (
		event: { readonly collection: string; readonly content?: unknown },
		ctx: unknown,
	) => {
		if (event.collection !== "products") return [];
		const content = isRecord(event.content) ? event.content : null;
		if (!content || typeof content.id !== "string" || content.id.length === 0) return [];

		const taxonomies = (
			ctx as
				| {
						readonly taxonomies?: {
							readonly getEntryTerms?: (
								collection: string,
								entryId: string,
								options?: { readonly taxonomy?: string },
							) => Promise<readonly ProductCategoryTerm[]>;
							readonly getTerms?: (taxonomy: string) => Promise<readonly ProductCategoryTerm[]>;
						};
				  }
				| undefined
		)?.taxonomies;
		// Release 1.8 only provides taxonomy access to plugins that declare it.
		// Unit tests that do not supply a taxonomy reader keep the older policy
		// surface; production wiring declares taxonomies:read below.
		if (!taxonomies?.getEntryTerms || !taxonomies.getTerms) return [];

		try {
			const [assigned, terms] = await Promise.all([
				taxonomies.getEntryTerms(event.collection, content.id, {
					taxonomy: "product_category",
				}),
				taxonomies.getTerms("product_category"),
			]);
			return evaluateProductCategoryModuleConsistency(
				event.collection,
				content.data,
				assigned,
				terms,
			);
		} catch {
			return [
				{
					ruleId: "products.category_module",
					message: "无法核验产品分类与主业务模块，请稍后重试。",
				},
			];
		}
	};

	const projectReadRoute: PluginRoute = {
		methods: ["POST"],
		permission: "content:read_drafts",
		request: { body: "json", maxBytes: 4096 },
		handler: async (routeCtx) => {
			const input = parseProjectReadInput(routeCtx.input);
			const service = createProjectAccessService({
				content: createContentSource(routeCtx),
				repository: repositoryFor(routeCtx, options),
				privateEvidenceBackend: options.privateEvidenceBackend,
				now,
				randomId: options.randomId,
			});
			try {
				return await service.readProject({
					actor: actorFromUser(routeCtx.user),
					projectId: input.projectId,
				});
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const projectEvidenceReadRoute: PluginRoute = {
		methods: ["POST"],
		permission: "content:read_drafts",
		request: { body: "json", maxBytes: 4096 },
		response: "raw",
		handler: async (routeCtx) => {
			const input = parseProjectEvidenceReadInput(routeCtx.input);
			const service = createProjectAccessService({
				content: createContentSource(routeCtx),
				repository: repositoryFor(routeCtx, options),
				privateEvidenceBackend: options.privateEvidenceBackend,
				now,
				randomId: options.randomId,
			});
			try {
				const result = await service.readPrivateEvidence({
					actor: actorFromUser(routeCtx.user),
					projectId: input.projectId,
					mediaId: input.mediaId,
					download: input.download === true,
				});
				return pluginResponse({
					status: 200,
					headers: {
						"Content-Type": result.contentType,
						"Content-Disposition": `${result.download ? "attachment" : "inline"}; filename="${result.filename}"`,
						"Cache-Control": "private, no-store, max-age=0",
						"X-Content-Type-Options": "nosniff",
						"Referrer-Policy": "no-referrer",
					},
					body: { kind: "bytes", value: result.bytes },
				});
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const projectGrantPutRoute: PluginRoute = {
		methods: ["POST"],
		permission: "plugins:manage",
		request: { body: "json", maxBytes: 4096 },
		handler: async (routeCtx) => {
			const input = parseProjectGrantPutInput(routeCtx.input);
			const service = createProjectAccessService({
				content: createContentSource(routeCtx),
				repository: repositoryFor(routeCtx, options),
				privateEvidenceBackend: options.privateEvidenceBackend,
				now,
				randomId: options.randomId,
			});
			try {
				return {
					ok: true,
					grant: await service.putGrant({
						actor: actorFromUser(routeCtx.user),
						grant: input,
					}),
				};
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	return definePlugin({
		id: ADVERTISING_GOVERNANCE_PLUGIN_ID,
		displayName: "Advertising Governance",
		description:
			"Native publish/schedule policy, Project server-side access control, private evidence access, and audit logging.",
		version: ADVERTISING_GOVERNANCE_PLUGIN_VERSION,
		capabilities: saveGuardEnabled
			? (["hooks.content-policy:register", "content:read", "content:write", "taxonomies:read"] as const)
			: (["hooks.content-policy:register", "content:read", "taxonomies:read"] as const),
		storage: {
			project_access_grants: {
				indexes: ["userId", "projectId"],
			},
			project_audit_log: {
				indexes: ["projectId", "actorId", "action", "result", "timestamp"],
			},
			private_evidence_index: {
				indexes: ["projectId", "mediaId"],
			},
		},
		hooks: {
			"content:beforePublish": async (event, ctx) => {
				const content = isRecord(event.content) ? event.content : {};
				const categoryIssues = await productCategoryModuleIssues(event, ctx);
				if (categoryIssues.length > 0) return toPublishPolicyDecision(categoryIssues);
				if (!publishPolicyEnabled) return undefined;
				const originGateIssues = evaluateDemoOriginPublishGate(
					event.collection,
					content.data,
				);
				if (originGateIssues.length > 0) {
					return toPublishPolicyDecision(originGateIssues);
				}
				const trustedCaseRelation =
					event.collection === "cases"
						? await resolveTrustedProjectCaseRelation(
								content,
								options.projectCaseRelationResolver,
							)
						: undefined;
				const issues = evaluatePublishPolicy({
					collection: event.collection,
					data: content.data,
					locale: content.locale,
					now: now(),
					trustedCaseRelation,
				});
				return toPublishPolicyDecision(issues);
			},
			"content:beforeSchedule": async (event, ctx) => {
				const content = isRecord(event.content) ? event.content : {};
				const categoryIssues = await productCategoryModuleIssues(event, ctx);
				if (categoryIssues.length > 0) return toPublishPolicyDecision(categoryIssues);
				if (!publishPolicyEnabled) return undefined;
				const originGateIssues = evaluateDemoOriginPublishGate(
					event.collection,
					content.data,
				);
				if (originGateIssues.length > 0) {
					return toPublishPolicyDecision(originGateIssues);
				}
				const trustedCaseRelation =
					event.collection === "cases"
						? await resolveTrustedProjectCaseRelation(
								content,
								options.projectCaseRelationResolver,
							)
						: undefined;
				const issues = evaluatePublishPolicy({
					collection: event.collection,
					data: content.data,
					locale: content.locale,
					now: now(),
					trustedCaseRelation,
				});
				return toPublishPolicyDecision(issues);
			},
			...(saveGuardEnabled
				? {
						"content:beforeSave": async (event, ctx) => {
							const incomingData = isRecord(event.content) ? event.content : {};
							let existingData: unknown;
							let existingResolved = true;
							if (event.isNew !== true && typeof event.id === "string" && event.id.length > 0) {
								try {
									const existing = ctx.content?.get
										? await ctx.content.get(event.collection, event.id)
										: null;
									if (existing && isRecord(existing.data)) existingData = existing.data;
									else existingResolved = false;
								} catch {
									existingResolved = false;
								}
							}
							const issues = evaluateDemoClaimSaveGuard({
								collection: event.collection,
								incomingData,
								existingData,
								existingResolved,
							});
							if (issues.length > 0) {
								throw new ContentSaveRejectedError(toSaveRejectionMessage(issues));
							}
							return undefined;
						},
					}
				: {}),
		},
		routes: {
			"projects/read": projectReadRoute,
			"projects/evidence/read": projectEvidenceReadRoute,
			"projects/grants/put": projectGrantPutRoute,
		},
	});
}
