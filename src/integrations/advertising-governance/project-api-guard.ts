import type { EmDashHandlers } from "emdash/astro";

import {
	authorizeProjectAction,
	PROJECT_ROLE,
	PROJECT_RESTRICTED_FIELDS,
	type ProjectAccessActor,
	type ProjectAccessGrant,
	type ProjectAction,
	type ProjectAuditRecord,
	type ProjectRestrictedField,
} from "../../plugins/advertising-governance/project-access.ts";
import { ADVERTISING_GOVERNANCE_PLUGIN_ID } from "../../plugins/advertising-governance/plugin.ts";
import {
	createProjectApiGuardStore,
	type GuardRelationProjectScope,
	type ProjectApiGuardStore,
} from "./project-access-store.ts";
import {
	filterProjectAggregatePayload,
	filterProjectListPayload,
	isPlainRecord,
	redactCaseProjectReferences,
	redactProjectRestrictedFields,
	type ProjectFilteredViewSurface,
} from "./project-response-policy.ts";

const GOVERNED_PUBLIC_COLLECTIONS = new Set([
	"products",
	"cases",
	"solutions",
	"services",
	"knowledge",
]);
const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,100}$/;
const SAFE_HEADER_VALUE_PATTERN = /^[\x20-\x7e]{1,200}$/;
const SAFE_PATH_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._~:_-]{0,299}$/;
const SAFE_FIELD_SLUG_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_AUDIT_FIELD_NAMES = 50;
const MAX_PROJECT_WRITE_BODY_BYTES = 10 * 1024 * 1024;

export interface ProjectApiGuardUser {
	readonly id?: unknown;
	readonly role?: unknown;
	readonly disabled?: unknown;
}

export interface ProjectApiGuardContext {
	readonly url: URL;
	readonly request: Request;
	readonly locals: {
		readonly user?: ProjectApiGuardUser | null;
		readonly emdash?: {
			readonly db?: EmDashHandlers["db"];
			readonly hooks?: {
				readonly getHookProviders?: (
					hookName: string,
				) => ReadonlyArray<{ readonly pluginId?: unknown }>;
			};
		};
	};
}

export interface ProjectApiGuardOptions {
	readonly store?: ProjectApiGuardStore;
	readonly now?: () => Date;
	readonly randomId?: () => string;
}

export type ProjectApiGuardNext = () => Promise<Response>;

type ProjectItemAccess =
	| "read"
	| "update"
	| "publish-state-change"
	| "admin"
	| "deny";

interface StaticAuditPlan {
	readonly action: ProjectAction;
	readonly projectId: string | null;
	readonly summary?: readonly string[];
}

export type ProjectApiGuardClassification =
	| {
			readonly kind: "pass";
			readonly redactCaseProjectRefs?: boolean;
	  }
	| {
			readonly kind: "blocked";
			readonly status: number;
			readonly code: string;
			readonly message: string;
			readonly audit: StaticAuditPlan;
	  }
	| {
			readonly kind: "project-list";
			readonly includeTrash: boolean;
	  }
	| {
			readonly kind: "project-create";
	  }
	| {
			readonly kind: "project-item";
			readonly projectId: string;
			readonly access: ProjectItemAccess;
			readonly isWrite: boolean;
			readonly auditAction: ProjectAction;
			readonly auditSummary?: readonly string[];
			readonly redactRestricted: boolean;
			readonly inspectRestrictedBody: boolean;
			readonly deny?: {
				readonly status: number;
				readonly code: string;
				readonly message: string;
			};
	  }
	| {
			readonly kind: "project-admin-only";
			readonly isWrite: boolean;
			readonly auditAction: ProjectAction;
			readonly auditSummary?: readonly string[];
	  }
	| {
			readonly kind: "case-reference";
			readonly relation: string;
	  }
	| {
			readonly kind: "revision-by-id";
			readonly revisionId: string;
			readonly mode: "read" | "restore";
	  }
	| {
			readonly kind: "governed-publish";
	  }
	| {
			readonly kind: "project-backup-settings";
	  }
	| {
			readonly kind: "project-filtered-view";
			readonly surface: ProjectFilteredViewSurface;
	  }
	| {
			readonly kind: "project-snapshot";
	  };

function normalizeMethod(value: string): string {
	const method = value.toUpperCase();
	return method === "HEAD" ? "GET" : method;
}

/**
 * Decode the pathname conservatively. Astro routes on the fully decoded path;
 * this guard must not compare the raw encoded path and be bypassed by %70.
 */
export function decodeGuardPathname(pathname: string): string | null {
	let current = pathname;
	try {
		for (let index = 0; index <= 10; index += 1) {
			const decoded = decodeURIComponent(current);
			if (decoded === current) return decoded;
			if (index === 10) return null;
			current = decoded;
		}
	} catch {
		return null;
	}
	return current;
}

function getEmDashApiSegments(pathname: string): readonly string[] | null {
	const segments = pathname.split("/").filter(Boolean);
	for (let index = 0; index < segments.length - 1; index += 1) {
		if (
			segments[index].toLowerCase() === "_emdash" &&
			segments[index + 1].toLowerCase() === "api"
		) {
			return segments.slice(index + 2);
		}
	}
	return null;
}

function isSafeProjectIdentifier(value: string): boolean {
	return SAFE_PATH_IDENTIFIER_PATTERN.test(value);
}

function itemPlan(input: {
	projectId: string;
	access: ProjectItemAccess;
	isWrite: boolean;
	auditAction: ProjectAction;
	auditSummary?: readonly string[];
	redactRestricted?: boolean;
	inspectRestrictedBody?: boolean;
	deny?: { status: number; code: string; message: string };
}): ProjectApiGuardClassification {
	return {
		kind: "project-item",
		projectId: input.projectId,
		access: input.access,
		isWrite: input.isWrite,
		auditAction: input.auditAction,
		...(input.auditSummary ? { auditSummary: input.auditSummary } : {}),
		redactRestricted:
			input.redactRestricted ??
			(input.access !== "admin" && input.access !== "deny"),
		inspectRestrictedBody: input.inspectRestrictedBody ?? input.access === "update",
		...(input.deny ? { deny: input.deny } : {}),
	};
}

function classifyProjectContentRoute(
	rest: readonly string[],
	method: string,
): ProjectApiGuardClassification {
	if (rest.length === 0) {
		if (method === "GET") return { kind: "project-list", includeTrash: false };
		if (method === "POST") return { kind: "project-create" };
		if (method === "OPTIONS") return { kind: "pass" };
		return {
			kind: "project-admin-only",
			isWrite: method !== "GET",
			auditAction: "project.update",
		};
	}

	const first = rest[0];
	const firstLower = first.toLowerCase();

	if (rest.length === 1 && firstLower === "authors") {
		return {
			kind: "project-admin-only",
			isWrite: false,
			auditAction: "project.read",
		};
	}
	if (rest.length === 1 && firstLower === "trash") {
		if (method === "GET") {
			return { kind: "project-list", includeTrash: true };
		}
		return {
			kind: "project-admin-only",
			isWrite: true,
			auditAction: "project.update",
			auditSummary: ["trash_operation"],
		};
	}

	const projectId = first;
	if (!isSafeProjectIdentifier(projectId)) {
		return {
			kind: "blocked",
			status: 400,
			code: "INVALID_REQUEST",
			message: "Invalid Project identifier",
			audit: { action: "project.read", projectId: null },
		};
	}

	const tail = rest.slice(1).map((segment) => segment.toLowerCase());
	const head = tail[0] ?? null;

	if (tail.length === 0) {
		if (method === "GET") {
			return itemPlan({
				projectId,
				access: "read",
				isWrite: false,
				auditAction: "project.read",
			});
		}
		if (method === "PUT" || method === "PATCH") {
			return itemPlan({
				projectId,
				access: "update",
				isWrite: true,
				auditAction: "project.update",
			});
		}
		if (method === "DELETE") {
			return itemPlan({
				projectId,
				access: "admin",
				isWrite: true,
				auditAction: "project.update",
				auditSummary: ["deleted"],
			});
		}
		return itemPlan({
			projectId,
			access: "admin",
			isWrite: true,
			auditAction: "project.update",
		});
	}

	if (head === "publish") {
		return itemPlan({
			projectId,
			access: "deny",
			isWrite: true,
			auditAction: "project.publish_state_change",
			deny: {
				status: 403,
				code: "PROJECT_PUBLISH_FORBIDDEN",
				message: "Projects cannot be published",
			},
		});
	}

	if (head === "schedule") {
		if (method === "DELETE") {
			return itemPlan({
				projectId,
				access: "admin",
				isWrite: true,
				auditAction: "project.publish_state_change",
				auditSummary: ["unscheduled"],
			});
		}
		return itemPlan({
			projectId,
			access: "deny",
			isWrite: true,
			auditAction: "project.publish_state_change",
			deny: {
				status: 403,
				code: "PROJECT_PUBLISH_FORBIDDEN",
				message: "Projects cannot be scheduled for publication",
			},
		});
	}

	if (head === "preview-url") {
		return itemPlan({
			projectId,
			access: "deny",
			isWrite: false,
			auditAction: "project.read",
			deny: {
				status: 403,
				code: "PROJECT_PREVIEW_FORBIDDEN",
				message: "Project preview links are not available",
			},
		});
	}

	if (head === "unpublish") {
		return itemPlan({
			projectId,
			access: "publish-state-change",
			isWrite: true,
			auditAction: "project.publish_state_change",
			auditSummary: ["unpublished"],
		});
	}

	if (head === "restore" && method === "POST") {
		return itemPlan({
			projectId,
			access: "admin",
			isWrite: true,
			auditAction: "project.update",
			auditSummary: ["restored"],
		});
	}

	if (head === "permanent" && method === "DELETE") {
		return itemPlan({
			projectId,
			access: "admin",
			isWrite: true,
			auditAction: "project.update",
			auditSummary: ["permanent_delete"],
		});
	}

	if (head === "duplicate" && method === "POST") {
		return itemPlan({
			projectId,
			access: "admin",
			isWrite: true,
			auditAction: "project.create",
			auditSummary: ["duplicate"],
		});
	}

	if (head === "discard-draft" && method === "POST") {
		return itemPlan({
			projectId,
			access: "update",
			isWrite: true,
			auditAction: "project.update",
			auditSummary: ["discarded_draft"],
			inspectRestrictedBody: false,
		});
	}

	if (head === "compare" || head === "translations") {
		return itemPlan({
			projectId,
			access: "read",
			isWrite: false,
			auditAction: "project.read",
		});
	}

	if (head === "revisions") {
		if (tail.length === 1 && method === "POST") {
			return itemPlan({
				projectId,
				access: "update",
				isWrite: true,
				auditAction: "project.update",
				auditSummary: ["recovery_revision"],
				inspectRestrictedBody: true,
			});
		}
		return itemPlan({
			projectId,
			access: method === "GET" ? "read" : "admin",
			isWrite: method !== "GET",
			auditAction: method === "GET" ? "project.read" : "project.update",
		});
	}

	if (head === "references") {
		return itemPlan({
			projectId,
			access: "read",
			isWrite: false,
			auditAction: "project.read",
		});
	}

	if (head === "terms") {
		if (method === "POST") {
			return itemPlan({
				projectId,
				access: "update",
				isWrite: true,
				auditAction: "project.update",
				auditSummary: ["taxonomy_terms"],
				inspectRestrictedBody: false,
			});
		}
		return itemPlan({
			projectId,
			access: "read",
			isWrite: false,
			auditAction: "project.read",
		});
	}

	if (head === "lock") {
		if (method === "GET") {
			return itemPlan({
				projectId,
				access: "read",
				isWrite: false,
				auditAction: "project.read",
			});
		}
		return itemPlan({
			projectId,
			access: "update",
			isWrite: true,
			auditAction: "project.update",
			auditSummary: ["edit_lock"],
			inspectRestrictedBody: false,
		});
	}

	if (head === "room") {
		return itemPlan({
			projectId,
			access: "update",
			isWrite: true,
			auditAction: "project.update",
			auditSummary: ["coediting_room"],
			inspectRestrictedBody: false,
		});
	}

	if (head === "threads") {
		if (method === "GET") {
			return itemPlan({
				projectId,
				access: "read",
				isWrite: false,
				auditAction: "project.read",
			});
		}
		return itemPlan({
			projectId,
			access: "update",
			isWrite: true,
			auditAction: "project.update",
			auditSummary: ["editorial_threads"],
			inspectRestrictedBody: false,
		});
	}

	if (head === "plugin-extensions") {
		return itemPlan({
			projectId,
			access: "admin",
			isWrite: method !== "GET",
			auditAction: method === "GET" ? "project.read" : "project.update",
			auditSummary: method === "GET" ? undefined : ["plugin_extension"],
			inspectRestrictedBody: false,
		});
	}

	if (method === "GET") {
		return itemPlan({
			projectId,
			access: "read",
			isWrite: false,
			auditAction: "project.read",
		});
	}

	return itemPlan({
		projectId,
		access: "admin",
		isWrite: true,
		auditAction: "project.update",
		auditSummary: ["native_admin_operation"],
		inspectRestrictedBody: false,
	});
}

/**
 * Classify a request path and method without touching user state or the DB.
 * Returns null for paths outside the Project governance boundary.
 */
export function classifyProjectApiGuardRequest(
	methodValue: string,
	pathname: string,
): ProjectApiGuardClassification | null {
	const decoded = decodeGuardPathname(pathname);
	if (decoded === null) {
		const rawLower = pathname.toLowerCase();
		if (rawLower.includes("_emdash") || rawLower.includes("%5femdash")) {
			return {
				kind: "blocked",
				status: 400,
				code: "INVALID_REQUEST",
				message: "Invalid EmDash API path",
				audit: { action: "project.read", projectId: null },
			};
		}
		return null;
	}
	const api = getEmDashApiSegments(decoded);
	if (!api || api.length === 0) return null;

	const method = normalizeMethod(methodValue);
	const lower = api.map((segment) => segment.toLowerCase());

	if (lower[0] === "snapshot") {
		return { kind: "project-snapshot" };
	}

	if (lower[0] === "dashboard" && lower.length === 1 && method === "GET") {
		return { kind: "project-filtered-view", surface: "dashboard" };
	}
	if (lower[0] === "calendar" && lower.length === 1 && method === "GET") {
		return { kind: "project-filtered-view", surface: "calendar" };
	}
	if (lower[0] === "search" && lower.length === 1 && method === "GET") {
		return { kind: "project-filtered-view", surface: "search" };
	}
	if (
		lower[0] === "search" &&
		lower[1] === "suggest" &&
		lower.length === 2 &&
		method === "GET"
	) {
		return { kind: "project-filtered-view", surface: "search-suggest" };
	}

	// The MCP endpoint exposes generic content CRUD and is disabled in config
	// as well. Keep a middleware backstop in case the route is re-enabled.
	if (lower[0] === "mcp") {
		return {
			kind: "blocked",
			status: 403,
			code: "PROJECT_DATA_BOUNDARY",
			message: "Project data is not available through MCP",
			audit: { action: "project.read", projectId: null },
		};
	}

	if (lower[0] === "admin" && lower[1] === "plugins") {
		const pluginIndex = lower.indexOf(ADVERTISING_GOVERNANCE_PLUGIN_ID, 2);
		const action =
			pluginIndex === -1 ? undefined : lower[pluginIndex + 1];
		if (
			action === "disable" ||
			action === "uninstall" ||
			action === "update" ||
			action === "install"
		) {
			return {
				kind: "blocked",
				status: 403,
				code: "GOVERNANCE_PLUGIN_PROTECTED",
				message: "The advertising governance plugin cannot be disabled or replaced through the API",
				audit: { action: "project.permission.update", projectId: null },
			};
		}
	}

	if (
		lower[0] === "settings" &&
		lower[1] === "backups"
	) {
		const isScheduleUpdate = lower.length === 2 && method === "PUT";
		const isExport = lower[2] === "export" && method === "GET";
		const isArchiveCreate =
			lower[2] === "archives" && lower.length === 3 && method === "POST";
		const isArchiveDownload =
			lower[2] === "archives" && lower.length === 4 && method === "GET";
		if (isScheduleUpdate) {
			return { kind: "project-backup-settings" };
		}
		if (isExport || isArchiveCreate || isArchiveDownload) {
			return {
				kind: "blocked",
				status: 403,
				code: "PROJECT_EXPORT_FORBIDDEN",
				message: "Whole-site backup export is unavailable while Project access controls are enabled",
				audit: { action: "project.export", projectId: null },
			};
		}
	}

	if (lower[0] === "admin" && lower[1] === "transfer") {
		return {
			kind: "blocked",
			status: 403,
			code: "PROJECT_EXPORT_FORBIDDEN",
			message: "Site transfer is unavailable while Project access controls are enabled",
			audit: { action: "project.export", projectId: null },
		};
	}

	if (lower[0] === "import") {
		return {
			kind: "blocked",
			status: 403,
			code: "PROJECT_IMPORT_FORBIDDEN",
			message: "Site import is unavailable while Project access controls are enabled",
			audit: { action: "project.update", projectId: null, summary: ["import"] },
		};
	}

	if (lower[0] === "revisions" && api[1]) {
		const revisionId = api[1];
		if (!isSafeProjectIdentifier(revisionId)) {
			return {
				kind: "blocked",
				status: 400,
				code: "INVALID_REQUEST",
				message: "Invalid revision identifier",
				audit: { action: "project.read", projectId: null },
			};
		}
		if (lower.length === 2 && method === "GET") {
			return { kind: "revision-by-id", revisionId, mode: "read" };
		}
		if (lower.length === 3 && lower[2] === "restore" && method === "POST") {
			return { kind: "revision-by-id", revisionId, mode: "restore" };
		}
		return { kind: "pass" };
	}

	if (
		lower[0] === "visual-editing" &&
		lower[1] === "content" &&
		api[2]
	) {
		const collection = lower[2];
		if (collection === "projects") {
			const projectId = api[3] ?? "";
			if (!isSafeProjectIdentifier(projectId)) {
				return {
					kind: "blocked",
					status: 400,
					code: "INVALID_REQUEST",
					message: "Invalid Project identifier",
					audit: { action: "project.publish_state_change", projectId: null },
				};
			}
			if (lower[4] === "publish") {
				return itemPlan({
					projectId,
					access: "deny",
					isWrite: true,
					auditAction: "project.publish_state_change",
					deny: {
						status: 403,
						code: "PROJECT_PUBLISH_FORBIDDEN",
						message: "Projects cannot be published",
					},
				});
			}
			return itemPlan({
				projectId,
				access: "admin",
				isWrite: method !== "GET",
				auditAction: method === "GET" ? "project.read" : "project.update",
			});
		}
		if (
			GOVERNED_PUBLIC_COLLECTIONS.has(collection) &&
			lower[4] === "publish" &&
			method === "POST"
		) {
			return { kind: "governed-publish" };
		}
		return { kind: "pass" };
	}

	if (lower[0] === "content" && api[1]) {
		const collection = lower[1];

		if (collection === "projects") {
			return classifyProjectContentRoute(api.slice(2), method);
		}

		if (collection === "cases") {
			if (
				api[2] &&
				(lower[3] === "publish" || lower[3] === "schedule") &&
				method === "POST"
			) {
				return { kind: "governed-publish" };
			}
			if (
				api[2] &&
				api[4] &&
				lower[3] === "references" &&
				lower.length === 6 &&
				(lower[5] === "parents" || lower[5] === "children")
			) {
				return { kind: "case-reference", relation: api[4] };
			}
			return { kind: "pass", redactCaseProjectRefs: true };
		}

		if (
			GOVERNED_PUBLIC_COLLECTIONS.has(collection) &&
			api[2] &&
			(lower[3] === "publish" || lower[3] === "schedule") &&
			method === "POST"
		) {
			return { kind: "governed-publish" };
		}
	}

	return { kind: "pass" };
}

function resolveActor(user: ProjectApiGuardUser | null | undefined): ProjectAccessActor | null {
	if (
		!user ||
		user.disabled === true ||
		typeof user.id !== "string" ||
		user.id.length === 0 ||
		user.id.length > 200 ||
		!Number.isInteger(user.role) ||
		typeof user.role !== "number"
	) {
		return null;
	}
	return { id: user.id, role: user.role };
}

function hasRegisteredGovernanceHooks(context: ProjectApiGuardContext): boolean {
	const hooks = context.locals.emdash?.hooks;
	if (!hooks || typeof hooks.getHookProviders !== "function") return false;
	try {
		for (const hookName of [
			"content:beforePublish",
			"content:beforeSchedule",
		] as const) {
			const providers = hooks.getHookProviders(hookName);
			if (
				!Array.isArray(providers) ||
				!providers.some(
					(provider) =>
						provider?.pluginId === ADVERTISING_GOVERNANCE_PLUGIN_ID,
				)
			) {
				return false;
			}
		}
		return true;
	} catch {
		return false;
	}
}

function resolveRequestId(request: Request, randomId: () => string): string {
	const header = request.headers.get("x-request-id");
	if (header && SAFE_REQUEST_ID_PATTERN.test(header)) return header;
	return `prjreq_${randomId()}`.slice(0, 100);
}

function makeAuditRecord(input: {
	action: ProjectAction;
	actor: ProjectAccessActor | null;
	projectId: string | null;
	result: ProjectAuditRecord["result"];
	requestId: string;
	timestamp: string;
	randomId: () => string;
	changedFieldsSummary?: readonly string[];
}): ProjectAuditRecord {
	const auditId = `audit_${input.timestamp.replace(/[^0-9]/g, "")}_${input.randomId()}`.slice(0, 180);
	const safeProjectId =
		input.projectId && SAFE_HEADER_VALUE_PATTERN.test(input.projectId)
			? input.projectId
			: null;
	return {
		auditId,
		action: input.action,
		actorId: input.actor?.id ?? "anonymous",
		projectId: safeProjectId,
		result: input.result,
		timestamp: input.timestamp,
		requestId: input.requestId,
		...(input.changedFieldsSummary && input.changedFieldsSummary.length > 0
			? { changedFieldsSummary: input.changedFieldsSummary.slice(0, MAX_AUDIT_FIELD_NAMES) }
			: {}),
	};
}

function errorResponse(status: number, code: string, message: string): Response {
	return Response.json(
		{ success: false, error: { code, message } },
		{
			status,
			headers: {
				"Cache-Control": "private, no-store",
				"X-Content-Type-Options": "nosniff",
				"Referrer-Policy": "no-referrer",
			},
		},
	);
}

async function appendAuditStrict(
	store: ProjectApiGuardStore,
	record: ProjectAuditRecord,
): Promise<boolean> {
	try {
		await store.appendAudit(record);
		return true;
	} catch {
		return false;
	}
}

async function appendAuditBestEffort(
	store: ProjectApiGuardStore | null,
	record: ProjectAuditRecord,
): Promise<void> {
	if (!store) return;
	try {
		await store.appendAudit(record);
	} catch {
		console.error("[project-api-guard] Failed to append audit record");
	}
}

function sanitizeFieldSummary(keys: readonly string[]): string[] {
	const unique: string[] = [];
	for (const key of keys) {
		if (
			unique.length >= MAX_AUDIT_FIELD_NAMES ||
			!SAFE_FIELD_SLUG_PATTERN.test(key) ||
			unique.includes(key)
		) {
			continue;
		}
		unique.push(key);
	}
	return unique;
}

type RestrictedWriteInspectionFailureReason =
	| "restricted_fields"
	| "status"
	| "published_at"
	| "invalid_json"
	| "invalid_shape"
	| "too_large"
	| "unreadable";

type RestrictedWriteInspection =
	| { readonly allowed: true; readonly fields: string[] }
	| {
			readonly allowed: false;
			readonly reason: RestrictedWriteInspectionFailureReason;
			readonly fields: string[];
	  };

async function readBoundedRequestBodyText(
	request: Request,
): Promise<
	| { readonly ok: true; readonly text: string }
	| { readonly ok: false; readonly reason: "too_large" | "unreadable" }
> {
	const declaredLength = request.headers.get("content-length");
	if (declaredLength !== null && /^\d+$/.test(declaredLength.trim())) {
		const declaredBytes = Number(declaredLength.trim());
		if (
			!Number.isSafeInteger(declaredBytes) ||
			declaredBytes > MAX_PROJECT_WRITE_BODY_BYTES
		) {
			return { ok: false, reason: "too_large" };
		}
	}

	let copy: ReturnType<typeof request.clone>;
	try {
		copy = request.clone();
	} catch {
		return { ok: false, reason: "unreadable" };
	}
	const body = copy.body;
	if (!body) return { ok: true, text: "" };

	const reader = body.getReader();
	const decoder = new TextDecoder();
	const parts: string[] = [];
	let totalBytes = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			totalBytes += value.byteLength;
			if (totalBytes > MAX_PROJECT_WRITE_BODY_BYTES) {
				try {
					void reader.cancel().catch(() => undefined);
				} catch {
					// The stream is already being rejected below.
				}
				return { ok: false, reason: "too_large" };
			}
			parts.push(decoder.decode(value, { stream: true }));
		}
		parts.push(decoder.decode());
		return { ok: true, text: parts.join("") };
	} catch {
		try {
			void reader.cancel().catch(() => undefined);
		} catch {
			// The read failure is already converted to a generic guard error.
		}
		return { ok: false, reason: "unreadable" };
	} finally {
		try {
			reader.releaseLock();
		} catch {
			// A cancelled/errored reader may already have released its lock.
		}
	}
}

async function inspectRequestForRestrictedWrites(
	request: Request,
	allowedRestrictedFields: ReadonlySet<string>,
	options: { readonly enforceStatusAndPublishedAt: boolean },
): Promise<RestrictedWriteInspection> {
	const raw = await readBoundedRequestBodyText(request);
	if (!raw.ok) {
		return { allowed: false, reason: raw.reason, fields: [] };
	}
	if (!raw.text.trim()) {
		return { allowed: false, reason: "invalid_json", fields: [] };
	}

	let body: unknown;
	try {
		body = JSON.parse(raw.text);
	} catch {
		return { allowed: false, reason: "invalid_json", fields: [] };
	}
	if (!isPlainRecord(body)) {
		return { allowed: false, reason: "invalid_shape", fields: [] };
	}

	let data: Record<string, unknown> | null = null;
	if (body.data !== undefined) {
		if (!isPlainRecord(body.data)) {
			return { allowed: false, reason: "invalid_shape", fields: [] };
		}
		data = body.data;
	}
	const keys = data ? Object.keys(data) : [];
	const summary = sanitizeFieldSummary(keys);

	if (options.enforceStatusAndPublishedAt) {
		if (Object.hasOwn(body, "status") && body.status !== undefined) {
			return { allowed: false, reason: "status", fields: summary };
		}
		if (body.publishedAt !== undefined && body.publishedAt !== null) {
			return { allowed: false, reason: "published_at", fields: summary };
		}
	}

	if (data) {
		for (const field of PROJECT_RESTRICTED_FIELDS) {
			if (Object.hasOwn(data, field) && !allowedRestrictedFields.has(field)) {
				return {
					allowed: false,
					reason: "restricted_fields",
					fields: summary,
				};
			}
		}
	}
	return { allowed: true, fields: summary };
}

type RewriteResult =
	| { readonly ok: true; readonly response: Response }
	| { readonly ok: false };

async function rewriteJsonResponse(
	response: Response,
	transform: (payload: unknown) => unknown | null,
	options: { redactCaseProjectReferencesOnly?: boolean } = {},
): Promise<RewriteResult> {
	if (!response.ok) {
		return { ok: true, response };
	}
	const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
	if (!contentType.includes("application/json")) {
		// Project responses are expected to be JSON. If a non-JSON body is ever
		// returned for a restricted response, fail closed rather than pass it.
		return options.redactCaseProjectReferencesOnly
			? { ok: true, response }
			: { ok: false };
	}

	const copy = response.clone();
	let payload: unknown;
	try {
		payload = await response.json();
	} catch {
		return { ok: false };
	}
	const transformed = transform(payload);
	if (transformed === null) {
		return { ok: false };
	}
	if (Object.is(transformed, payload)) {
		return { ok: true, response: copy };
	}

	const headers = new Headers(copy.headers);
	headers.delete("content-length");
	headers.set("Cache-Control", "private, no-store");
	headers.set("X-Content-Type-Options", "nosniff");
	headers.set("Referrer-Policy", "no-referrer");
	return {
		ok: true,
		response: new Response(JSON.stringify(transformed), {
			status: copy.status,
			statusText: copy.statusText,
			headers,
		}),
	};
}

function auditResultForResponse(response: Response): ProjectAuditRecord["result"] {
	if (response.status === 404) return "not_found";
	if (response.status === 503) return "unavailable";
	return "error";
}

function allowedRestrictedFieldsFor(
	decision: { readonly restrictedFields: readonly ProjectRestrictedField[] } | null,
	isAdmin: boolean,
): readonly ProjectRestrictedField[] {
	if (isAdmin) return PROJECT_RESTRICTED_FIELDS;
	return decision?.restrictedFields ?? [];
}

async function authorizeProjectItem(input: {
	classification: Extract<ProjectApiGuardClassification, { kind: "project-item" }>;
	actor: ProjectAccessActor;
	store: ProjectApiGuardStore;
}): Promise<
	| { readonly allowed: true; readonly grant: ProjectAccessGrant | null; readonly restrictedFields: readonly ProjectRestrictedField[] }
	| { readonly allowed: false }
> {
	const { classification, actor, store } = input;
	if (classification.access === "deny") return { allowed: false };
	if (actor.role === PROJECT_ROLE.ADMIN) {
		return {
			allowed: true,
			grant: null,
			restrictedFields: PROJECT_RESTRICTED_FIELDS,
		};
	}
	if (classification.access === "admin") return { allowed: false };

	const grant = await store.getGrant(actor.id, classification.projectId);
	const action: ProjectAction | null =
		classification.access === "read"
			? "project.read"
			: classification.access === "update"
				? "project.update"
				: classification.access === "publish-state-change"
					? "project.publish_state_change"
					: null;
	if (!action) return { allowed: false };
	const decision = authorizeProjectAction(actor, action, grant);
	if (!decision.allowed) return { allowed: false };
	return {
		allowed: true,
		grant,
		restrictedFields: decision.effectiveRestrictedFields,
	};
}

function extractResponseProjectIds(payload: unknown): string[] {
	if (
		!isPlainRecord(payload) ||
		payload.success !== true ||
		!isPlainRecord(payload.data) ||
		!Array.isArray(payload.data.items)
	) {
		return [];
	}
	const ids: string[] = [];
	for (const item of payload.data.items) {
		if (isPlainRecord(item) && typeof item.id === "string") ids.push(item.id);
	}
	return ids;
}

function extractResponseProjectId(payload: unknown): string | null {
	if (
		!isPlainRecord(payload) ||
		payload.success !== true ||
		!isPlainRecord(payload.data) ||
		!isPlainRecord(payload.data.item)
	) {
		return null;
	}
	const id = payload.data.item.id;
	return typeof id === "string" && SAFE_HEADER_VALUE_PATTERN.test(id) ? id : null;
}

async function parseJsonPayload(
	response: Response,
): Promise<{ ok: true; payload: unknown; copy: Response } | { ok: false }> {
	const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
	if (!contentType.includes("application/json")) return { ok: false };
	try {
		return { ok: true, payload: await response.clone().json(), copy: response };
	} catch {
		return { ok: false };
	}
}

export async function handleProjectNativeGuard(
	context: ProjectApiGuardContext,
	next: ProjectApiGuardNext,
	options: ProjectApiGuardOptions = {},
): Promise<Response> {
	const classification = classifyProjectApiGuardRequest(
		context.request.method,
		context.url.pathname,
	);
	if (!classification) return next();

	const now = options.now ?? (() => new Date());
	const randomId = options.randomId ?? (() => crypto.randomUUID());
	const actor = resolveActor(context.locals.user);
	const db = context.locals.emdash?.db;
	const store =
		options.store ?? (db ? createProjectApiGuardStore(db) : null);
	const timestamp = now().toISOString();
	const requestId = resolveRequestId(context.request, randomId);

	const audit = (
		action: ProjectAction,
		projectId: string | null,
		result: ProjectAuditRecord["result"],
		summary?: readonly string[],
	) =>
		makeAuditRecord({
			action,
			actor,
			projectId,
			result,
			requestId,
			timestamp,
			randomId,
			...(summary ? { changedFieldsSummary: summary } : {}),
		});

	if (classification.kind === "pass") {
		const response = await next();
		if (!classification.redactCaseProjectRefs) return response;
		if (actor?.role === PROJECT_ROLE.ADMIN) return response;
		const redacted = await rewriteJsonResponse(
			response,
			redactCaseProjectReferences,
			{ redactCaseProjectReferencesOnly: true },
		);
		return redacted.ok ? redacted.response : response.status >= 400 ? response : errorResponse(503, "PROJECT_ACCESS_UNAVAILABLE", "Project access could not be completed");
	}

	if (classification.kind === "project-filtered-view") {
		const response = await next();
		if (actor?.role === PROJECT_ROLE.ADMIN) return response;
		const filtered = await rewriteJsonResponse(response, (payload) =>
			filterProjectAggregatePayload(payload, classification.surface),
		);
		if (!filtered.ok) {
			return errorResponse(
				503,
				"PROJECT_ACCESS_UNAVAILABLE",
				"Project access could not be completed",
			);
		}
		return filtered.response;
	}

	if (classification.kind === "project-snapshot") {
		if (actor?.role === PROJECT_ROLE.ADMIN) {
			if (!store) {
				return errorResponse(
					503,
					"PROJECT_ACCESS_UNAVAILABLE",
					"Project access could not be completed",
				);
			}
			const recorded = await appendAuditStrict(
				store,
				audit("project.export", null, "allowed", ["site_snapshot"]),
			);
			if (!recorded) {
				return errorResponse(
					503,
					"PROJECT_AUDIT_UNAVAILABLE",
					"Project audit could not be completed",
				);
			}
			return next();
		}
		if (actor) {
			await appendAuditBestEffort(
				store,
				audit("project.export", null, "denied", ["site_snapshot"]),
			);
			return errorResponse(403, "PROJECT_ACCESS_DENIED", "Project access denied");
		}
		// The native snapshot route verifies a signed preview request itself.
		// Without an actor, only pass that signed-preview path through; the
		// route returns 401 when the header is absent or invalid.
		const previewSignature = context.request.headers.get("x-preview-signature");
		if (
			previewSignature &&
			previewSignature.trim().length > 0 &&
			previewSignature.length <= 4096
		) {
			return next();
		}
		await appendAuditBestEffort(
			store,
			audit("project.export", null, "denied", ["site_snapshot"]),
		);
		return errorResponse(401, "NOT_AUTHENTICATED", "Authentication required");
	}

	if (!actor) {
		await appendAuditBestEffort(
			store,
			audit(
				classification.kind === "blocked"
					? classification.audit.action
					: classification.kind === "governed-publish"
						? "project.publish_state_change"
						: "project.read",
				classification.kind === "project-item"
					? classification.projectId
					: null,
				"denied",
			),
		);
		return errorResponse(401, "NOT_AUTHENTICATED", "Authentication required");
	}

	if (classification.kind === "blocked") {
		await appendAuditBestEffort(
			store,
			audit(
				classification.audit.action,
				classification.audit.projectId,
				"denied",
				classification.audit.summary,
			),
		);
		return errorResponse(
			classification.status,
			classification.code,
			classification.message,
		);
	}

	if (classification.kind === "project-backup-settings") {
		if (actor.role !== PROJECT_ROLE.ADMIN) {
			await appendAuditBestEffort(
				store,
				audit("project.export", null, "denied", ["scheduled_backup"]),
			);
			return errorResponse(403, "PROJECT_ACCESS_DENIED", "Project access denied");
		}
		let requestedEnabled: unknown = undefined;
		try {
			const body: unknown = await context.request.clone().json();
			if (isPlainRecord(body)) requestedEnabled = body.enabled;
		} catch {
			requestedEnabled = undefined;
		}
		if (requestedEnabled === false) {
			if (!store) {
				return errorResponse(
					503,
					"PROJECT_ACCESS_UNAVAILABLE",
					"Project access could not be completed",
				);
			}
			const recorded = await appendAuditStrict(
				store,
				audit("project.export", null, "allowed", [
					"scheduled_backup_disabled",
				]),
			);
			if (!recorded) {
				return errorResponse(
					503,
					"PROJECT_AUDIT_UNAVAILABLE",
					"Project audit could not be completed",
				);
			}
			const response = await next();
			if (!response.ok) {
				await appendAuditBestEffort(
					store,
					audit(
						"project.export",
						null,
						auditResultForResponse(response),
						["scheduled_backup_disabled"],
					),
				);
			}
			return response;
		}
		await appendAuditBestEffort(
			store,
			audit("project.export", null, "denied", ["scheduled_backup"]),
		);
		return errorResponse(
			403,
			"PROJECT_EXPORT_FORBIDDEN",
			"Whole-site scheduled backup export is unavailable while Project access controls are enabled",
		);
	}

	if (!store) {
		return errorResponse(
			503,
			"PROJECT_ACCESS_UNAVAILABLE",
			"Project access could not be completed",
		);
	}

	if (classification.kind === "case-reference") {
		let scope: GuardRelationProjectScope;
		try {
			scope = await store.resolveRelationProjectScope(classification.relation);
		} catch {
			await appendAuditBestEffort(
				store,
				audit("project.read", null, "unavailable"),
			);
			return errorResponse(
				503,
				"PROJECT_ACCESS_UNAVAILABLE",
				"Project access could not be completed",
			);
		}
		const isAdmin = actor.role === PROJECT_ROLE.ADMIN;
		if (scope !== "project" && scope !== "other" && scope !== "unknown") {
			return errorResponse(
				503,
				"PROJECT_ACCESS_UNAVAILABLE",
				"Project access could not be completed",
			);
		}
		if (scope === "project") {
			if (!isAdmin) {
				await appendAuditBestEffort(
					store,
					audit("project.read", null, "denied"),
				);
				return errorResponse(403, "PROJECT_ACCESS_DENIED", "Project access denied");
			}
			const recorded = await appendAuditStrict(
				store,
				audit("project.read", null, "allowed"),
			);
			if (!recorded) {
				return errorResponse(
					503,
					"PROJECT_AUDIT_UNAVAILABLE",
					"Project audit could not be completed",
				);
			}
			return next();
		}
		if (scope === "unknown") {
			if (!isAdmin) {
				await appendAuditBestEffort(
					store,
					audit("project.read", null, "denied"),
				);
				return errorResponse(403, "PROJECT_ACCESS_DENIED", "Project access denied");
			}
			return next();
		}

		const response = await next();
		if (isAdmin) return response;
		const redacted = await rewriteJsonResponse(
			response,
			redactCaseProjectReferences,
			{ redactCaseProjectReferencesOnly: true },
		);
		return redacted.ok
			? redacted.response
			: response.status >= 400
				? response
				: errorResponse(
						503,
						"PROJECT_ACCESS_UNAVAILABLE",
						"Project access could not be completed",
					);
	}

	if (classification.kind === "governed-publish") {
		let active = false;
		try {
			active = await store.isGovernancePluginActive();
		} catch {
			active = false;
		}
		if (active && hasRegisteredGovernanceHooks(context)) return next();
		await appendAuditBestEffort(
			store,
			audit("project.publish_state_change", null, "unavailable"),
		);
		return errorResponse(
			503,
			"GOVERNANCE_UNAVAILABLE",
			"Content governance is unavailable",
		);
	}

	if (classification.kind === "project-list") {
		const isAdmin = actor.role === PROJECT_ROLE.ADMIN;
		let allowedGrantsById: Map<string, ProjectAccessGrant> | null = null;
		if (!isAdmin) {
			let grants: readonly ProjectAccessGrant[];
			try {
				grants = await store.listGrants(actor.id);
			} catch {
				await appendAuditBestEffort(
					store,
					audit("project.read", null, "unavailable"),
				);
				return errorResponse(
					503,
					"PROJECT_ACCESS_UNAVAILABLE",
					"Project access could not be completed",
				);
			}
			allowedGrantsById = new Map();
			for (const grant of grants) {
				const decision = authorizeProjectAction(actor, "project.read", grant);
				if (decision.allowed) allowedGrantsById.set(grant.projectId, grant);
			}
			if (allowedGrantsById.size === 0) {
				await appendAuditBestEffort(
					store,
					audit("project.read", null, "denied"),
				);
				return errorResponse(403, "PROJECT_ACCESS_DENIED", "Project access denied");
			}
		}

		const response = await next();
		if (!response.ok) {
			await appendAuditBestEffort(
				store,
				audit("project.read", null, auditResultForResponse(response)),
			);
			return response;
		}

		let finalResponse = response;
		let visibleProjectIds: string[] = [];
		const parsed = await parseJsonPayload(response);
		if (!parsed.ok) {
			if (!isAdmin) {
				return errorResponse(
					503,
					"PROJECT_ACCESS_UNAVAILABLE",
					"Project access could not be completed",
				);
			}
			finalResponse = response;
		} else {
			visibleProjectIds = extractResponseProjectIds(parsed.payload);
			finalResponse = parsed.copy;
			if (!isAdmin && allowedGrantsById) {
				const filtered = filterProjectListPayload(parsed.payload, allowedGrantsById);
				if (filtered === null) {
					return errorResponse(
						503,
						"PROJECT_ACCESS_UNAVAILABLE",
						"Project access could not be completed",
					);
				}
				const headers = new Headers(parsed.copy.headers);
				headers.delete("content-length");
				headers.set("Cache-Control", "private, no-store");
				headers.set("X-Content-Type-Options", "nosniff");
				headers.set("Referrer-Policy", "no-referrer");
				finalResponse = new Response(JSON.stringify(filtered), {
					status: parsed.copy.status,
					statusText: parsed.copy.statusText,
					headers,
				});
				visibleProjectIds = extractResponseProjectIds(filtered);
			}
		}

		const auditTargets =
			visibleProjectIds.length > 0 ? visibleProjectIds : [null];
		for (const projectId of auditTargets) {
			const recorded = await appendAuditStrict(
				store,
				audit("project.read", projectId, "allowed"),
			);
			if (!recorded) {
				return errorResponse(
					503,
					"PROJECT_AUDIT_UNAVAILABLE",
					"Project audit could not be completed",
				);
			}
		}
		return finalResponse;
	}

	if (classification.kind === "project-admin-only") {
		if (actor.role !== PROJECT_ROLE.ADMIN) {
			await appendAuditBestEffort(
				store,
				audit(classification.auditAction, null, "denied", classification.auditSummary),
			);
			return errorResponse(403, "PROJECT_ACCESS_DENIED", "Project access denied");
		}

		if (classification.isWrite) {
			const recorded = await appendAuditStrict(
				store,
				audit(classification.auditAction, null, "allowed", classification.auditSummary),
			);
			if (!recorded) {
				return errorResponse(
					503,
					"PROJECT_AUDIT_UNAVAILABLE",
					"Project audit could not be completed",
				);
			}
		}
		const response = await next();
		if (!response.ok) {
			await appendAuditBestEffort(
				store,
				audit(
					classification.auditAction,
					null,
					auditResultForResponse(response),
					classification.auditSummary,
				),
			);
			return response;
		}
		if (!classification.isWrite) {
			const recorded = await appendAuditStrict(
				store,
				audit(classification.auditAction, null, "allowed", classification.auditSummary),
			);
			if (!recorded) {
				return errorResponse(
					503,
					"PROJECT_AUDIT_UNAVAILABLE",
					"Project audit could not be completed",
				);
			}
		}
		return response;
	}

	if (classification.kind === "project-create") {
		if (actor.role !== PROJECT_ROLE.ADMIN) {
			await appendAuditBestEffort(
				store,
				audit("project.create", null, "denied"),
			);
			return errorResponse(403, "PROJECT_ACCESS_DENIED", "Project access denied");
		}
		const intentRecorded = await appendAuditStrict(
			store,
			audit("project.create", null, "allowed", ["create_requested"]),
		);
		if (!intentRecorded) {
			return errorResponse(
				503,
				"PROJECT_AUDIT_UNAVAILABLE",
				"Project audit could not be completed",
			);
		}
		const response = await next();
		if (!response.ok) {
			await appendAuditBestEffort(
				store,
				audit(
					"project.create",
					null,
					auditResultForResponse(response),
					["create_requested"],
				),
			);
			return response;
		}
		const parsed = await parseJsonPayload(response);
		const createdProjectId = parsed.ok
			? extractResponseProjectId(parsed.payload)
			: null;
		await appendAuditBestEffort(
			store,
			audit(
				"project.create",
				createdProjectId,
				"allowed",
				["created"],
			),
		);
		return response;
	}

	if (classification.kind === "revision-by-id") {
		let metadata;
		try {
			metadata = await store.getRevisionMetadata(classification.revisionId);
		} catch {
			return errorResponse(
				503,
				"PROJECT_ACCESS_UNAVAILABLE",
				"Project access could not be completed",
			);
		}
		if (!metadata) {
			return next();
		}
		if (metadata.collection !== "projects") {
			const response = await next();
			if (metadata.collection !== "cases" || actor.role === PROJECT_ROLE.ADMIN) {
				return response;
			}
			const redacted = await rewriteJsonResponse(
				response,
				redactCaseProjectReferences,
				{ redactCaseProjectReferencesOnly: true },
			);
			return redacted.ok ? redacted.response : response.status >= 400 ? response : errorResponse(503, "PROJECT_ACCESS_UNAVAILABLE", "Project access could not be completed");
		}

		const equivalent = itemPlan({
			projectId: metadata.entryId,
			access: classification.mode === "read" ? "read" : "admin",
			isWrite: classification.mode === "restore",
			auditAction: classification.mode === "read" ? "project.read" : "project.update",
			auditSummary: classification.mode === "restore" ? ["revision_restore"] : undefined,
			inspectRestrictedBody: false,
		});
		if (equivalent.kind !== "project-item") {
			return errorResponse(500, "PROJECT_ACCESS_UNAVAILABLE", "Project access could not be completed");
		}
		return handleAuthorizedProjectItem({
			classification: equivalent,
			actor,
			store,
			context,
			next,
			audit,
			timestamp,
		});
	}

	if (classification.kind === "project-item") {
		return handleAuthorizedProjectItem({
			classification,
			actor,
			store,
			context,
			next,
			audit,
			timestamp,
		});
	}

	return next();
}

async function handleAuthorizedProjectItem(input: {
	classification: Extract<ProjectApiGuardClassification, { kind: "project-item" }>;
	actor: ProjectAccessActor;
	store: ProjectApiGuardStore;
	context: ProjectApiGuardContext;
	next: ProjectApiGuardNext;
	audit: (
		action: ProjectAction,
		projectId: string | null,
		result: ProjectAuditRecord["result"],
		summary?: readonly string[],
	) => ProjectAuditRecord;
	timestamp: string,
}): Promise<Response> {
	const { classification, actor, store, context, next, audit } = input;

	if (classification.access === "deny" && classification.deny) {
		await appendAuditBestEffort(
			store,
			audit(
				classification.auditAction,
				classification.projectId,
				"denied",
				classification.auditSummary,
			),
		);
		return errorResponse(
			classification.deny.status,
			classification.deny.code,
			classification.deny.message,
		);
	}

	let decision;
	try {
		decision = await authorizeProjectItem({
			classification,
			actor,
			store,
		});
	} catch {
		await appendAuditBestEffort(
			store,
			audit(classification.auditAction, classification.projectId, "unavailable", classification.auditSummary),
		);
		return errorResponse(
			503,
			"PROJECT_ACCESS_UNAVAILABLE",
			"Project access could not be completed",
		);
	}

	if (!decision.allowed) {
		await appendAuditBestEffort(
			store,
			audit(
				classification.auditAction,
				classification.projectId,
				"denied",
				classification.auditSummary,
			),
		);
		return errorResponse(403, "PROJECT_ACCESS_DENIED", "Project access denied");
	}

	const isAdmin = actor.role === PROJECT_ROLE.ADMIN;
	const allowedRestricted = allowedRestrictedFieldsFor(decision, isAdmin);
	let fieldSummary = classification.auditSummary ?? [];

	if (
		classification.access === "update" &&
		classification.inspectRestrictedBody
	) {
		const inspection = await inspectRequestForRestrictedWrites(
			context.request,
			new Set<string>(allowedRestricted),
			{ enforceStatusAndPublishedAt: !isAdmin },
		);
		if (inspection.fields.length > 0) fieldSummary = inspection.fields;
		if (!inspection.allowed) {
			await appendAuditBestEffort(
				store,
				audit(
					classification.auditAction,
					classification.projectId,
					"denied",
					fieldSummary,
				),
			);
			if (inspection.reason === "too_large") {
				return errorResponse(
					413,
					"PROJECT_WRITE_TOO_LARGE",
					"Project write request is too large",
				);
			}
			if (
				inspection.reason === "invalid_json" ||
				inspection.reason === "invalid_shape" ||
				inspection.reason === "unreadable"
			) {
				return errorResponse(
					400,
					"PROJECT_WRITE_INVALID",
					"Project write request could not be validated",
				);
			}
			return errorResponse(403, "PROJECT_ACCESS_DENIED", "Project access denied");
		}
	}

	if (classification.isWrite) {
		const recorded = await appendAuditStrict(
			store,
			audit(
				classification.auditAction,
				classification.projectId,
				"allowed",
				fieldSummary,
			),
		);
		if (!recorded) {
			return errorResponse(
				503,
				"PROJECT_AUDIT_UNAVAILABLE",
				"Project audit could not be completed",
			);
		}
	}

	const response = await next();

	if (!response.ok) {
		await appendAuditBestEffort(
			store,
			audit(
				classification.auditAction,
				classification.projectId,
				auditResultForResponse(response),
				fieldSummary,
			),
		);
		return response;
	}

	let finalResponse = response;
	if (!isAdmin && classification.redactRestricted) {
		const redacted = await rewriteJsonResponse(
			response,
			(payload) => redactProjectRestrictedFields(payload, allowedRestricted),
		);
		if (!redacted.ok) {
			return errorResponse(
				503,
				"PROJECT_ACCESS_UNAVAILABLE",
				"Project access could not be completed",
			);
		}
		finalResponse = redacted.response;
	}

	if (!classification.isWrite) {
		const recorded = await appendAuditStrict(
			store,
			audit(
				classification.auditAction,
				classification.projectId,
				"allowed",
				fieldSummary,
			),
		);
		if (!recorded) {
			return errorResponse(
				503,
				"PROJECT_AUDIT_UNAVAILABLE",
				"Project audit could not be completed",
			);
		}
	}
	return finalResponse;
}
