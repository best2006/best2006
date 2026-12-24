import { PluginRouteError, definePlugin, type PluginRoute } from "emdash";

import {
	DEFAULT_SITE_LOCALE,
	PRIVATE_EVIDENCE_MAX_BYTES,
	SITE_CONFIG_KEY,
	SITE_OPERATIONS_PLUGIN_ID,
	SITE_OPERATIONS_PLUGIN_VERSION,
	SITE_OPERATIONS_STORAGE,
} from "./constants.ts";
import {
	applyEnterpriseDraftInit,
	parseApplyEnterpriseDraftInitInput,
	parseRollbackEnterpriseDraftInitInput,
	preflightEnterpriseDraftInit,
	rollbackEnterpriseDraftInitRun,
} from "./draft-init.ts";
import {
	getInquiryDetail,
	listInquiries,
	parseInquiryIdInput,
	parseListInquiriesInput,
	parseUpdateStatusInput,
	updateInquiryStatus,
} from "./inquiries.ts";
import {
	getOperationRunDetail,
	listOperationRuns,
	parseListOperationRunsInput,
	parseOperationRunIdInput,
} from "./runs.ts";
import {
	SAFE_RESOURCE_ID_PATTERN,
	assertAllowedKeys,
	isRecord,
	isSafeText,
	safeErrorMessage,
} from "./shared.ts";
import {
	applySiteInit,
	parseApplySiteInitInput,
	parseEnterpriseSiteConfig,
	parseRollbackSiteInitInput,
	preflightSiteInit,
	rollbackSiteInitRun,
} from "./site-init.ts";
import {
	SiteOperationsError,
	type PrivateEvidencePutInput,
	type PrivateEvidencePutResult,
	type SiteOperationsRepository,
} from "./types.ts";

export { SITE_OPERATIONS_PLUGIN_ID, SITE_OPERATIONS_PLUGIN_VERSION };

/** 8 MiB matches EmDash's plugin route body cap; a 5 MiB file fits in base64. */
export const SITE_OPERATIONS_EVIDENCE_ROUTE_MAX_BYTES = 8 * 1024 * 1024;
const MAX_EVIDENCE_BASE64_LENGTH = Math.ceil(PRIVATE_EVIDENCE_MAX_BYTES / 3) * 4;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
const CONTENT_TYPE_PATTERN =
	/^(?:image\/jpeg|image\/png|image\/webp|image\/gif|application\/pdf|application\/octet-stream|text\/plain)$/i;

export interface SiteOperationsPluginOptions {
	/** Host-supplied durable repository factory. Missing or failing → 503. */
	readonly repositoryFactory?: () => SiteOperationsRepository | Promise<SiteOperationsRepository>;
	/** Host-supplied private evidence writer (D1 blob backend). */
	readonly privateEvidenceWriter?: (
		input: PrivateEvidencePutInput,
	) => Promise<PrivateEvidencePutResult>;
	readonly now?: () => Date;
	readonly randomId?: () => string;
}

interface Actor {
	readonly id: string;
	readonly role: number;
}

function actorFromUser(user: unknown): Actor | undefined {
	if (!isRecord(user)) return undefined;
	if (typeof user.id !== "string" || typeof user.role !== "number") return undefined;
	if (!SAFE_RESOURCE_ID_PATTERN.test(user.id)) return undefined;
	if (!Number.isSafeInteger(user.role)) return undefined;
	return { id: user.id, role: user.role };
}

function requireActor(user: unknown): Actor {
	const actor = actorFromUser(user);
	if (!actor) {
		throw new SiteOperationsError(
			"FORBIDDEN",
			403,
			"Authenticated actor is required for this operation",
		);
	}
	return actor;
}

function routeError(error: unknown): PluginRouteError {
	if (error instanceof SiteOperationsError) {
		const status =
			error.status >= 400 && error.status <= 599 ? Math.trunc(error.status) : 503;
		return new PluginRouteError(error.code, error.message, status, error.details);
	}
	if (error instanceof PluginRouteError) return error;
	return new PluginRouteError(
		"SITE_OPERATIONS_UNAVAILABLE",
		"Site operations are unavailable",
		503,
		error instanceof Error ? { reason: safeErrorMessage(error) } : undefined,
	);
}

async function repositoryFor(
	options: SiteOperationsPluginOptions,
): Promise<SiteOperationsRepository> {
	if (!options.repositoryFactory) {
		throw new SiteOperationsError(
			"SITE_OPERATIONS_UNAVAILABLE",
			503,
			"Site operations storage is unavailable",
		);
	}
	try {
		return await options.repositoryFactory();
	} catch (error) {
		if (error instanceof SiteOperationsError) throw error;
		throw new SiteOperationsError(
			"SITE_OPERATIONS_UNAVAILABLE",
			503,
			"Site operations storage is unavailable",
		);
	}
}

function parseEmptyInput(value: unknown): Record<string, never> {
	if (value === undefined || value === null) return {};
	const input = assertAllowedKeys(value, []);
	return input as Record<string, never>;
}

function parseSiteInitPreflightInput(value: unknown): {
	readonly enterprise?: NonNullable<ReturnType<typeof parseEnterpriseSiteConfig>>;
} {
	if (value === undefined || value === null) return {};
	const input = assertAllowedKeys(value, ["enterprise"]);
	if (input.enterprise === undefined) return {};
	const enterprise = parseEnterpriseSiteConfig(input.enterprise);
	return enterprise ? { enterprise } : {};
}

function parsePrivateEvidencePutInput(value: unknown): PrivateEvidencePutInput {
	const input = assertAllowedKeys(value, [
		"projectId",
		"mediaId",
		"contentType",
		"filename",
		"bytesBase64",
	]);
	if (
		typeof input.projectId !== "string" ||
		input.projectId.length > 200 ||
		!SAFE_RESOURCE_ID_PATTERN.test(input.projectId)
	) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid private evidence project id");
	}
	if (
		typeof input.mediaId !== "string" ||
		input.mediaId.length > 200 ||
		!SAFE_RESOURCE_ID_PATTERN.test(input.mediaId)
	) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid private evidence media id");
	}
	if (typeof input.contentType !== "string" || !CONTENT_TYPE_PATTERN.test(input.contentType.trim())) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid private evidence content type");
	}
	if (
		!isSafeText(input.filename, 255) ||
		input.filename.includes("/") ||
		input.filename.includes("\\")
	) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid private evidence filename");
	}
	if (
		typeof input.bytesBase64 !== "string" ||
		input.bytesBase64.length === 0 ||
		input.bytesBase64.length > MAX_EVIDENCE_BASE64_LENGTH ||
		input.bytesBase64.length % 4 !== 0 ||
		!BASE64_PATTERN.test(input.bytesBase64)
	) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid private evidence payload");
	}
	return {
		projectId: input.projectId,
		mediaId: input.mediaId,
		contentType: input.contentType.trim().toLowerCase(),
		filename: input.filename,
		bytesBase64: input.bytesBase64,
	};
}

export interface SiteConfigReadView {
	readonly schemaVersion: number;
	readonly status: string;
	readonly privacyPolicyVersion: string;
	readonly updatedAt: string;
	readonly runId: string;
	readonly source: Readonly<Record<string, unknown>>;
	readonly brand: Readonly<Record<string, unknown>>;
	readonly verified?: { readonly at: string; readonly by: string };
}

async function readSiteConfigView(
	repository: SiteOperationsRepository,
): Promise<SiteConfigReadView | null> {
	const config = await repository.siteConfig.get(SITE_CONFIG_KEY);
	if (!config) return null;
	const source = isRecord(config.source) ? config.source : {};
	const brand = isRecord(config.brand) ? config.brand : {};
	const sourceView: Record<string, unknown> = {};
	for (const key of [
		"brandStatus",
		"modulesStatus",
		"navigationStatus",
		"packId",
		"packVersion",
		"enterpriseVerified",
	]) {
		const value = source[key];
		if (typeof value === "string" || typeof value === "boolean") sourceView[key] = value;
	}
	const brandView: Record<string, unknown> = {};
	for (const key of ["name", "tagline", "status"]) {
		const value = brand[key];
		if (typeof value === "string") brandView[key] = value;
	}
	const verified =
		config.verified && isRecord(config.verified)
			? {
					at: typeof config.verified.at === "string" ? config.verified.at : "",
					by: typeof config.verified.by === "string" ? config.verified.by : "",
				}
			: undefined;
	return {
		schemaVersion: config.schemaVersion,
		status: config.status,
		privacyPolicyVersion: config.privacyPolicyVersion,
		updatedAt: config.updatedAt,
		runId: config.runId,
		source: sourceView,
		brand: brandView,
		...(verified ? { verified } : {}),
	};
}

export function createPlugin(options: SiteOperationsPluginOptions = {}) {
	const serviceContext = () => ({
		...(options.now ? { now: options.now } : {}),
		...(options.randomId ? { randomId: options.randomId } : {}),
	});

	const inquiriesListRoute: PluginRoute = {
		methods: ["POST"],
		permission: "content:read_drafts",
		request: { body: "json", maxBytes: 4096 },
		handler: async (routeCtx) => {
			try {
				const input = parseListInquiriesInput(routeCtx.input ?? {});
				const repository = await repositoryFor(options);
				const result = await listInquiries(repository, input);
				return { ok: true, ...result };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const inquiriesDetailRoute: PluginRoute = {
		methods: ["POST"],
		permission: "content:read_drafts",
		request: { body: "json", maxBytes: 4096 },
		handler: async (routeCtx) => {
			try {
				const { inquiryId } = parseInquiryIdInput(routeCtx.input);
				const repository = await repositoryFor(options);
				const detail = await getInquiryDetail(repository, inquiryId);
				return { ok: true, ...detail };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const inquiriesStatusRoute: PluginRoute = {
		methods: ["POST"],
		permission: "plugins:manage",
		request: { body: "json", maxBytes: 4096 },
		handler: async (routeCtx) => {
			try {
				const actor = requireActor(routeCtx.user);
				const input = parseUpdateStatusInput(routeCtx.input);
				const repository = await repositoryFor(options);
				const result = await updateInquiryStatus(
					repository,
					{ ...input, actor },
					serviceContext(),
				);
				return { ok: true, ...result };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const siteInitPreflightRoute: PluginRoute = {
		methods: ["POST"],
		permission: "plugins:manage",
		request: { body: "json", maxBytes: 16384 },
		handler: async (routeCtx) => {
			try {
				const input = parseSiteInitPreflightInput(routeCtx.input);
				const repository = await repositoryFor(options);
				const preflight = await preflightSiteInit(repository, input);
				return { ok: true, preflight };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const siteInitApplyRoute: PluginRoute = {
		methods: ["POST"],
		permission: "plugins:manage",
		request: { body: "json", maxBytes: 16384 },
		handler: async (routeCtx) => {
			try {
				const actor = requireActor(routeCtx.user);
				const input = parseApplySiteInitInput(routeCtx.input);
				const repository = await repositoryFor(options);
				const result = await applySiteInit(repository, input, {
					actor,
					...serviceContext(),
				});
				return { ok: true, ...result };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const siteInitRollbackRoute: PluginRoute = {
		methods: ["POST"],
		permission: "plugins:manage",
		request: { body: "json", maxBytes: 4096 },
		handler: async (routeCtx) => {
			try {
				const actor = requireActor(routeCtx.user);
				const input = parseRollbackSiteInitInput(routeCtx.input);
				const repository = await repositoryFor(options);
				const result = await rollbackSiteInitRun(repository, input, {
					actor,
					...serviceContext(),
				});
				return { ok: true, ...result };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const siteConfigReadRoute: PluginRoute = {
		methods: ["POST"],
		permission: "content:read_drafts",
		request: { body: "json", maxBytes: 2048 },
		handler: async (routeCtx) => {
			try {
				parseEmptyInput(routeCtx.input);
				const repository = await repositoryFor(options);
				return { ok: true, config: await readSiteConfigView(repository) };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const draftsPreflightRoute: PluginRoute = {
		methods: ["POST"],
		permission: "plugins:manage",
		request: { body: "json", maxBytes: 2048 },
		handler: async (routeCtx) => {
			try {
				parseEmptyInput(routeCtx.input);
				const repository = await repositoryFor(options);
				const preflight = await preflightEnterpriseDraftInit(repository);
				return { ok: true, preflight };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const draftsApplyRoute: PluginRoute = {
		methods: ["POST"],
		permission: "plugins:manage",
		request: { body: "json", maxBytes: 4096 },
		handler: async (routeCtx) => {
			try {
				const actor = requireActor(routeCtx.user);
				const input = parseApplyEnterpriseDraftInitInput(routeCtx.input);
				const repository = await repositoryFor(options);
				const result = await applyEnterpriseDraftInit(repository, input, {
					actor,
					...serviceContext(),
				});
				return { ok: true, ...result };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const draftsRollbackRoute: PluginRoute = {
		methods: ["POST"],
		permission: "plugins:manage",
		request: { body: "json", maxBytes: 4096 },
		handler: async (routeCtx) => {
			try {
				const actor = requireActor(routeCtx.user);
				const input = parseRollbackEnterpriseDraftInitInput(routeCtx.input);
				const repository = await repositoryFor(options);
				const result = await rollbackEnterpriseDraftInitRun(repository, input, {
					actor,
					...serviceContext(),
				});
				return { ok: true, ...result };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const runsListRoute: PluginRoute = {
		methods: ["POST"],
		permission: "content:read_drafts",
		request: { body: "json", maxBytes: 4096 },
		handler: async (routeCtx) => {
			try {
				const input = parseListOperationRunsInput(routeCtx.input ?? {});
				const repository = await repositoryFor(options);
				const result = await listOperationRuns(repository, input);
				return { ok: true, ...result };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const runsDetailRoute: PluginRoute = {
		methods: ["POST"],
		permission: "content:read_drafts",
		request: { body: "json", maxBytes: 4096 },
		handler: async (routeCtx) => {
			try {
				const { runId } = parseOperationRunIdInput(routeCtx.input);
				const repository = await repositoryFor(options);
				const detail = await getOperationRunDetail(repository, runId);
				return { ok: true, ...detail };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	const evidencePutRoute: PluginRoute = {
		methods: ["POST"],
		permission: "plugins:manage",
		request: { body: "json", maxBytes: SITE_OPERATIONS_EVIDENCE_ROUTE_MAX_BYTES },
		handler: async (routeCtx) => {
			try {
				requireActor(routeCtx.user);
				const input = parsePrivateEvidencePutInput(routeCtx.input);
				if (!options.privateEvidenceWriter) {
					throw new SiteOperationsError(
						"PRIVATE_EVIDENCE_UNAVAILABLE",
						503,
						"Private evidence storage is unavailable",
					);
				}
				let evidence: PrivateEvidencePutResult;
				try {
					evidence = await options.privateEvidenceWriter(input);
				} catch (error) {
					if (error instanceof SiteOperationsError) throw error;
					throw new SiteOperationsError(
						"PRIVATE_EVIDENCE_UNAVAILABLE",
						503,
						"Private evidence could not be stored",
					);
				}
				return { ok: true, evidence };
			} catch (error) {
				throw routeError(error);
			}
		},
	};

	return definePlugin({
		id: SITE_OPERATIONS_PLUGIN_ID,
		displayName: "Site Operations",
		description:
			"Controlled site initialization, enterprise draft initialization, inquiry operations, operation audit runs, and private evidence upload.",
		version: SITE_OPERATIONS_PLUGIN_VERSION,
		storage: SITE_OPERATIONS_STORAGE,
		routes: {
			"inquiries/list": inquiriesListRoute,
			"inquiries/detail": inquiriesDetailRoute,
			"inquiries/status": inquiriesStatusRoute,
			"site/init/preflight": siteInitPreflightRoute,
			"site/init/apply": siteInitApplyRoute,
			"site/init/rollback": siteInitRollbackRoute,
			"site/config/read": siteConfigReadRoute,
			"drafts/preflight": draftsPreflightRoute,
			"drafts/apply": draftsApplyRoute,
			"drafts/rollback": draftsRollbackRoute,
			"runs/list": runsListRoute,
			"runs/detail": runsDetailRoute,
			"evidence/put": evidencePutRoute,
		},
	});
}

export { DEFAULT_SITE_LOCALE, isRecord };
