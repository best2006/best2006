export const PROJECT_COLLECTION = "projects" as const;

export const PROJECT_ROLE = {
	SUBSCRIBER: 10,
	CONTRIBUTOR: 20,
	AUTHOR: 30,
	EDITOR: 40,
	ADMIN: 50,
} as const;

export const PROJECT_RESTRICTED_FIELDS = [
	"client_contact",
	"site_address",
	"contract_refs",
	"authorization_refs",
	"internal_notes",
	"evidence_refs",
] as const;

export type ProjectRestrictedField = (typeof PROJECT_RESTRICTED_FIELDS)[number];
export type ProjectGrantAccess = "enterprise_editor" | "reviewer";

export type ProjectAction =
	| "project.read"
	| "project.create"
	| "project.update"
	| "project.publish_state_change"
	| "project.private_media.read"
	| "project.private_media.download"
	| "project.export"
	| "project.permission.update";

export interface ProjectAccessActor {
	readonly id: string;
	readonly role: number;
}

export interface ProjectAccessGrant {
	readonly userId: string;
	readonly projectId: string;
	readonly access: ProjectGrantAccess;
	readonly restrictedFields: readonly ProjectRestrictedField[];
}

export interface ProjectAuditRecord {
	readonly auditId: string;
	readonly action: ProjectAction;
	readonly actorId: string;
	readonly projectId: string | null;
	readonly mediaId?: string;
	readonly result: "allowed" | "denied" | "not_found" | "unavailable" | "error";
	readonly timestamp: string;
	readonly requestId: string;
	readonly changedFieldsSummary?: readonly string[];
}

export interface StoredProject {
	readonly id: string;
	readonly status?: string | null;
	readonly data: Record<string, unknown>;
}

export interface ProjectContentSource {
	get(collection: typeof PROJECT_COLLECTION, id: string): Promise<StoredProject | null>;
}

export interface PrivateEvidenceReference {
	readonly mediaId: string;
	readonly projectId: string;
	readonly storageKey: string;
	readonly contentType?: string | null;
	readonly filename?: string | null;
}

export interface PrivateEvidenceBackend {
	read(reference: PrivateEvidenceReference): Promise<{
		readonly bytes: Uint8Array;
		readonly contentType?: string | null;
		readonly filename?: string | null;
	} | null>;
}

export interface ProjectGrantAuditCommitInput {
	readonly grant: ProjectAccessGrant;
	readonly audit: ProjectAuditRecord;
}

export type ProjectGrantAuditCommitResult =
	| { readonly status: "committed"; readonly auditId: string }
	| { readonly status: "unsupported" };

export interface ProjectAccessRepository {
	getGrant(userId: string, projectId: string): Promise<ProjectAccessGrant | null>;
	getPrivateEvidence(mediaId: string): Promise<PrivateEvidenceReference | null>;
	appendAudit(record: ProjectAuditRecord): Promise<void>;
	/**
	 * Atomically commit a grant and its success audit record.
	 *
	 * Implementations MUST make both records durable together or neither
	 * externally visible. A backend that cannot provide that guarantee MUST
	 * omit this method or return `{ status: "unsupported" }`; it must not
	 * implement it as two independent writes. The service never falls back to
	 * separate grant/audit writes.
	 */
	commitGrantWithAudit?(
		input: ProjectGrantAuditCommitInput,
	): Promise<ProjectGrantAuditCommitResult>;
}

export type ProjectAccessErrorCode =
	| "PROJECT_ACCESS_DENIED"
	| "PROJECT_NOT_FOUND"
	| "PROJECT_ACCESS_UNAVAILABLE"
	| "PROJECT_AUDIT_UNAVAILABLE"
	| "PROJECT_GRANT_COMMIT_FAILED"
	| "PRIVATE_EVIDENCE_UNAVAILABLE"
	| "PROJECT_GRANT_INVALID";

export class ProjectAccessError extends Error {
	readonly code: ProjectAccessErrorCode;
	readonly status: number;

	constructor(code: ProjectAccessErrorCode, status: number, message: string) {
		super(message);
		this.name = "ProjectAccessError";
		this.code = code;
		this.status = status;
	}
}

export interface ProjectAccessDependencies {
	readonly content: ProjectContentSource;
	readonly repository: ProjectAccessRepository;
	readonly privateEvidenceBackend?: PrivateEvidenceBackend;
	readonly now?: () => Date;
	readonly randomId?: () => string;
}

export interface ProjectAccessResult {
	readonly id: string;
	readonly status: string | null;
	readonly data: Record<string, unknown>;
	readonly redactedFields: readonly ProjectRestrictedField[];
}

export interface PrivateEvidenceResult {
	readonly bytes: Uint8Array;
	readonly contentType: string;
	readonly filename: string;
	readonly download: boolean;
	readonly requestId: string;
}

export interface ProjectAccessService {
	readProject(input: {
		readonly actor?: ProjectAccessActor;
		readonly projectId: string;
		readonly requestId?: string;
	}): Promise<ProjectAccessResult>;
	readPrivateEvidence(input: {
		readonly actor?: ProjectAccessActor;
		readonly projectId: string;
		readonly mediaId: string;
		readonly download: boolean;
		readonly requestId?: string;
	}): Promise<PrivateEvidenceResult>;
	putGrant(input: {
		readonly actor?: ProjectAccessActor;
		readonly grant: unknown;
		readonly requestId?: string;
	}): Promise<ProjectAccessGrant>;
}

const RESTRICTED_FIELD_SET: ReadonlySet<string> = new Set(PROJECT_RESTRICTED_FIELDS);
const SAFE_REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,100}$/;
const SAFE_MEDIA_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;
const SAFE_CONTENT_TYPE_PATTERN =
	/^(?:image\/jpeg|image\/png|image\/webp|image\/gif|application\/pdf|application\/octet-stream|text\/plain)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function isSafeResourceId(value: unknown): value is string {
	if (!isNonEmptyString(value) || value.length > 200) return false;
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 32 || code === 127) return false;
	}
	return true;
}

function normalizeRestrictedFields(value: unknown): ProjectRestrictedField[] | null {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) return null;
	const fields = new Set<ProjectRestrictedField>();
	for (const entry of value) {
		if (typeof entry !== "string" || !RESTRICTED_FIELD_SET.has(entry)) return null;
		fields.add(entry as ProjectRestrictedField);
	}
	return [...fields];
}

export function normalizeProjectGrant(
	value: unknown,
	expectedUserId?: string,
	expectedProjectId?: string,
): ProjectAccessGrant | null {
	if (!isRecord(value)) return null;
	if (!isSafeResourceId(value.userId) || !isSafeResourceId(value.projectId)) return null;
	if (expectedUserId !== undefined && value.userId !== expectedUserId) return null;
	if (expectedProjectId !== undefined && value.projectId !== expectedProjectId) return null;
	if (value.access !== "enterprise_editor" && value.access !== "reviewer") return null;
	const restrictedFields = normalizeRestrictedFields(value.restrictedFields);
	if (restrictedFields === null) return null;
	return {
		userId: value.userId,
		projectId: value.projectId,
		access: value.access,
		restrictedFields,
	};
}

export function projectGrantStorageKey(userId: string, projectId: string): string {
	return `grant:${encodeURIComponent(userId)}:${encodeURIComponent(projectId)}`;
}

export function privateEvidenceStorageKey(mediaId: string): string {
	return `evidence:${encodeURIComponent(mediaId)}`;
}

export function normalizePrivateEvidenceReference(
	value: unknown,
): PrivateEvidenceReference | null {
	if (!isRecord(value)) return null;
	if (!isSafeResourceId(value.mediaId) || !isSafeResourceId(value.projectId)) return null;
	if (!isNonEmptyString(value.storageKey) || value.storageKey.length > 1000) return null;
	const contentType =
		value.contentType === undefined || value.contentType === null
			? null
			: typeof value.contentType === "string"
				? value.contentType
				: null;
	const filename =
		value.filename === undefined || value.filename === null
			? null
			: typeof value.filename === "string"
				? value.filename
				: null;
	return {
		mediaId: value.mediaId,
		projectId: value.projectId,
		storageKey: value.storageKey,
		contentType,
		filename,
	};
}

export interface ProjectAuthorizationDecision {
	readonly allowed: boolean;
	readonly effectiveRestrictedFields: readonly ProjectRestrictedField[];
}

/**
 * Server-side Project authorization. EmDash `hidden` and UI visibility are not
 * inputs to this decision. Administrators have full access; every other actor
 * needs an explicit per-Project grant.
 */
export function authorizeProjectAction(
	actor: ProjectAccessActor | undefined,
	action: ProjectAction,
	grant: ProjectAccessGrant | null,
): ProjectAuthorizationDecision {
	if (
		!actor ||
		!isSafeResourceId(actor.id) ||
		!Number.isInteger(actor.role) ||
		actor.role < PROJECT_ROLE.CONTRIBUTOR
	) {
		return { allowed: false, effectiveRestrictedFields: [] };
	}
	if (actor.role === PROJECT_ROLE.ADMIN) {
		if (
			grant !== null &&
			(grant.userId !== actor.id || grant.access !== "enterprise_editor" && grant.access !== "reviewer")
		) {
			return { allowed: false, effectiveRestrictedFields: [] };
		}
		return {
			allowed: true,
			effectiveRestrictedFields: [...PROJECT_RESTRICTED_FIELDS],
		};
	}
	if (!grant || grant.userId !== actor.id) {
		return { allowed: false, effectiveRestrictedFields: [] };
	}

	const isEditor = grant.access === "enterprise_editor";
	const isReviewer = grant.access === "reviewer";
	let allowed = false;
	switch (action) {
		case "project.read":
			allowed = isEditor || isReviewer;
			break;
		case "project.create":
		case "project.update":
		case "project.export":
			allowed = isEditor;
			break;
		case "project.publish_state_change":
			allowed = isReviewer;
			break;
		case "project.private_media.read":
		case "project.private_media.download":
			allowed = (isEditor || isReviewer) && grant.restrictedFields.includes("evidence_refs");
			break;
		case "project.permission.update":
			allowed = false;
			break;
	}
	if (!allowed) return { allowed: false, effectiveRestrictedFields: [] };
	return {
		allowed: true,
		effectiveRestrictedFields: isEditor || isReviewer ? grant.restrictedFields : [],
	};
}

function makeRequestId(
	dependencies: ProjectAccessDependencies,
	candidate: string | undefined,
): string {
	if (typeof candidate === "string" && SAFE_REQUEST_ID_PATTERN.test(candidate)) {
		return candidate;
	}
	return `prjreq_${dependencies.randomId ? dependencies.randomId() : crypto.randomUUID()}`;
}

function safeAuditId(dependencies: ProjectAccessDependencies, timestamp: string): string {
	const suffix = dependencies.randomId ? dependencies.randomId() : crypto.randomUUID();
	return `audit_${timestamp.replace(/[^0-9]/g, "")}_${suffix}`.slice(0, 180);
}

async function appendAudit(
	dependencies: ProjectAccessDependencies,
	input: Omit<ProjectAuditRecord, "auditId" | "timestamp">,
	timestamp: string,
): Promise<boolean> {
	try {
		await dependencies.repository.appendAudit({
			...input,
			auditId: safeAuditId(dependencies, timestamp),
			timestamp,
		});
		return true;
	} catch {
		return false;
	}
}

function deniedError(): ProjectAccessError {
	return new ProjectAccessError("PROJECT_ACCESS_DENIED", 403, "Project access denied");
}

function notFoundError(): ProjectAccessError {
	return new ProjectAccessError("PROJECT_NOT_FOUND", 404, "Project not available");
}

function unavailableError(): ProjectAccessError {
	return new ProjectAccessError(
		"PROJECT_ACCESS_UNAVAILABLE",
		503,
		"Project access could not be completed",
	);
}

function auditUnavailableError(): ProjectAccessError {
	return new ProjectAccessError(
		"PROJECT_AUDIT_UNAVAILABLE",
		503,
		"Project access could not be completed",
	);
}

function grantCommitFailedError(): ProjectAccessError {
	return new ProjectAccessError(
		"PROJECT_GRANT_COMMIT_FAILED",
		503,
		"Project grant could not be committed",
	);
}

function privateEvidenceUnavailableError(): ProjectAccessError {
	return new ProjectAccessError(
		"PRIVATE_EVIDENCE_UNAVAILABLE",
		503,
		"Private evidence is unavailable",
	);
}

function grantInvalidError(): ProjectAccessError {
	return new ProjectAccessError("PROJECT_GRANT_INVALID", 400, "Project grant is invalid");
}

function filterProjectData(
	data: Record<string, unknown>,
	allowedRestrictedFields: readonly ProjectRestrictedField[],
): { data: Record<string, unknown>; redactedFields: ProjectRestrictedField[] } {
	const allowed = new Set<string>(allowedRestrictedFields);
	const filtered: Record<string, unknown> = {};
	const redactedFields: ProjectRestrictedField[] = [];
	for (const [key, value] of Object.entries(data)) {
		if (RESTRICTED_FIELD_SET.has(key) && !allowed.has(key)) {
			redactedFields.push(key as ProjectRestrictedField);
			continue;
		}
		filtered[key] = value;
	}
	return { data: filtered, redactedFields };
}

function normalizePrivateContentType(
	candidate: string | null | undefined,
	fallback: string | null | undefined,
): string | null {
	const raw = (candidate ?? fallback ?? "application/octet-stream").split(";", 1)[0].trim().toLowerCase();
	return SAFE_CONTENT_TYPE_PATTERN.test(raw) ? raw : null;
}

function safeFilename(
	candidate: string | null | undefined,
	fallback: string | null | undefined,
	mediaId: string,
): string {
	const source = (candidate ?? fallback ?? `evidence-${mediaId}`).trim();
	const base = source.split(/[\\/]/).pop() ?? "";
	let cleaned = "";
	for (const character of base) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 32 || code === 127 || character === '"' || character === ";") continue;
		cleaned += character;
	}
	cleaned = cleaned.replace(/[^\w.\- ()]/g, "_").trim().slice(0, 160);
	return cleaned || `evidence-${mediaId}`;
}

export function createProjectAccessService(
	dependencies: ProjectAccessDependencies,
): ProjectAccessService {
	const now = (): Date => dependencies.now?.() ?? new Date();

	async function loadGrant(
		actor: ProjectAccessActor,
		projectId: string,
	): Promise<ProjectAccessGrant | null> {
		if (actor.role === PROJECT_ROLE.ADMIN) return null;
		try {
			return normalizeProjectGrant(
				await dependencies.repository.getGrant(actor.id, projectId),
				actor.id,
				projectId,
			);
		} catch {
			throw unavailableError();
		}
	}

	async function readProject(input: {
		readonly actor?: ProjectAccessActor;
		readonly projectId: string;
		readonly requestId?: string;
	}): Promise<ProjectAccessResult> {
		const current = now();
		const timestamp = current.toISOString();
		const requestId = makeRequestId(dependencies, input.requestId);
		const projectId = isSafeResourceId(input.projectId) ? input.projectId : null;

		if (!input.actor || !isSafeResourceId(input.actor.id) || projectId === null) {
			await appendAudit(
				dependencies,
				{
					action: "project.read",
					actorId: input.actor && isSafeResourceId(input.actor.id) ? input.actor.id : "anonymous",
					projectId,
					result: "denied",
					requestId,
				},
				timestamp,
			);
			throw deniedError();
		}

		let grant: ProjectAccessGrant | null = null;
		try {
			grant = await loadGrant(input.actor, projectId);
		} catch {
			await appendAudit(
				dependencies,
				{
					action: "project.read",
					actorId: input.actor.id,
					projectId,
					result: "error",
					requestId,
				},
				timestamp,
			);
			throw unavailableError();
		}

		const authorization = authorizeProjectAction(input.actor, "project.read", grant);
		if (!authorization.allowed) {
			await appendAudit(
				dependencies,
				{
					action: "project.read",
					actorId: input.actor.id,
					projectId,
					result: "denied",
					requestId,
				},
				timestamp,
			);
			throw deniedError();
		}

		let project: StoredProject | null;
		try {
			project = await dependencies.content.get(PROJECT_COLLECTION, projectId);
		} catch {
			await appendAudit(
				dependencies,
				{
					action: "project.read",
					actorId: input.actor.id,
					projectId,
					result: "error",
					requestId,
				},
				timestamp,
			);
			throw unavailableError();
		}
		if (!project || !isRecord(project.data)) {
			await appendAudit(
				dependencies,
				{
					action: "project.read",
					actorId: input.actor.id,
					projectId,
					result: "not_found",
					requestId,
				},
				timestamp,
			);
			throw notFoundError();
		}

		const filtered = filterProjectData(
			project.data,
			authorization.effectiveRestrictedFields,
		);
		const auditRecorded = await appendAudit(
			dependencies,
			{
				action: "project.read",
				actorId: input.actor.id,
				projectId,
				result: "allowed",
				requestId,
			},
			timestamp,
		);
		if (!auditRecorded) throw auditUnavailableError();

		return {
			id: projectId,
			status: typeof project.status === "string" ? project.status : null,
			data: filtered.data,
			redactedFields: filtered.redactedFields,
		};
	}

	async function readPrivateEvidence(input: {
		readonly actor?: ProjectAccessActor;
		readonly projectId: string;
		readonly mediaId: string;
		readonly download: boolean;
		readonly requestId?: string;
	}): Promise<PrivateEvidenceResult> {
		const current = now();
		const timestamp = current.toISOString();
		const requestId = makeRequestId(dependencies, input.requestId);
		const action: ProjectAction = input.download
			? "project.private_media.download"
			: "project.private_media.read";
		const projectId = isSafeResourceId(input.projectId) ? input.projectId : null;
		const mediaId =
			typeof input.mediaId === "string" && SAFE_MEDIA_ID_PATTERN.test(input.mediaId)
				? input.mediaId
				: null;

		if (!input.actor || !isSafeResourceId(input.actor.id) || projectId === null || mediaId === null) {
			await appendAudit(
				dependencies,
				{
					action,
					actorId: input.actor && isSafeResourceId(input.actor.id) ? input.actor.id : "anonymous",
					projectId,
					...(mediaId ? { mediaId } : {}),
					result: "denied",
					requestId,
				},
				timestamp,
			);
			throw deniedError();
		}

		let grant: ProjectAccessGrant | null = null;
		try {
			grant = await loadGrant(input.actor, projectId);
		} catch {
			await appendAudit(
				dependencies,
				{
					action,
					actorId: input.actor.id,
					projectId,
					mediaId,
					result: "error",
					requestId,
				},
				timestamp,
			);
			throw unavailableError();
		}

		const authorization = authorizeProjectAction(input.actor, action, grant);
		if (!authorization.allowed) {
			await appendAudit(
				dependencies,
				{
					action,
					actorId: input.actor.id,
					projectId,
					mediaId,
					result: "denied",
					requestId,
				},
				timestamp,
			);
			throw deniedError();
		}

		let reference: PrivateEvidenceReference | null;
		try {
			reference = normalizePrivateEvidenceReference(
				await dependencies.repository.getPrivateEvidence(mediaId),
			);
		} catch {
			await appendAudit(
				dependencies,
				{
					action,
					actorId: input.actor.id,
					projectId,
					mediaId,
					result: "error",
					requestId,
				},
				timestamp,
			);
			throw privateEvidenceUnavailableError();
		}
		if (!reference || reference.mediaId !== mediaId || reference.projectId !== projectId) {
			await appendAudit(
				dependencies,
				{
					action,
					actorId: input.actor.id,
					projectId,
					mediaId,
					result: "denied",
					requestId,
				},
				timestamp,
			);
			throw new ProjectAccessError(
				"PRIVATE_EVIDENCE_UNAVAILABLE",
				404,
				"Private evidence is unavailable",
			);
		}

		if (!dependencies.privateEvidenceBackend) {
			await appendAudit(
				dependencies,
				{
					action,
					actorId: input.actor.id,
					projectId,
					mediaId,
					result: "unavailable",
					requestId,
				},
				timestamp,
			);
			throw privateEvidenceUnavailableError();
		}

		let payload: {
			readonly bytes: Uint8Array;
			readonly contentType?: string | null;
			readonly filename?: string | null;
		} | null;
		try {
			payload = await dependencies.privateEvidenceBackend.read(reference);
		} catch {
			await appendAudit(
				dependencies,
				{
					action,
					actorId: input.actor.id,
					projectId,
					mediaId,
					result: "error",
					requestId,
				},
				timestamp,
			);
			throw privateEvidenceUnavailableError();
		}
		if (!payload || !(payload.bytes instanceof Uint8Array)) {
			await appendAudit(
				dependencies,
				{
					action,
					actorId: input.actor.id,
					projectId,
					mediaId,
					result: "not_found",
					requestId,
				},
				timestamp,
			);
			throw new ProjectAccessError(
				"PRIVATE_EVIDENCE_UNAVAILABLE",
				404,
				"Private evidence is unavailable",
			);
		}

		const contentType = normalizePrivateContentType(
			payload.contentType,
			reference.contentType,
		);
		if (!contentType) {
			await appendAudit(
				dependencies,
				{
					action,
					actorId: input.actor.id,
					projectId,
					mediaId,
					result: "denied",
					requestId,
				},
				timestamp,
			);
			throw privateEvidenceUnavailableError();
		}

		// Audit must be durably accepted before any private bytes are returned.
		const auditRecorded = await appendAudit(
			dependencies,
			{
				action,
				actorId: input.actor.id,
				projectId,
				mediaId,
				result: "allowed",
				requestId,
			},
			timestamp,
		);
		if (!auditRecorded) throw auditUnavailableError();

		return {
			bytes: payload.bytes,
			contentType,
			filename: safeFilename(payload.filename, reference.filename, mediaId),
			download: input.download,
			requestId,
		};
	}

	async function putGrant(input: {
		readonly actor?: ProjectAccessActor;
		readonly grant: unknown;
		readonly requestId?: string;
	}): Promise<ProjectAccessGrant> {
		const current = now();
		const timestamp = current.toISOString();
		const requestId = makeRequestId(dependencies, input.requestId);
		const normalized =
			isRecord(input.grant) &&
			isSafeResourceId(input.grant.userId) &&
			isSafeResourceId(input.grant.projectId)
				? normalizeProjectGrant(input.grant)
				: null;
		const projectId = normalized?.projectId ?? null;

		if (!input.actor || input.actor.role !== PROJECT_ROLE.ADMIN) {
			await appendAudit(
				dependencies,
				{
					action: "project.permission.update",
					actorId: input.actor && isSafeResourceId(input.actor.id) ? input.actor.id : "anonymous",
					projectId,
					result: "denied",
					requestId,
				},
				timestamp,
			);
			throw deniedError();
		}
		if (!normalized) {
			await appendAudit(
				dependencies,
				{
					action: "project.permission.update",
					actorId: input.actor.id,
					projectId,
					result: "denied",
					requestId,
				},
				timestamp,
			);
			throw grantInvalidError();
		}

		const commitActor = input.actor;
		const successAudit: ProjectAuditRecord = {
			action: "project.permission.update",
			actorId: commitActor.id,
			projectId: normalized.projectId,
			result: "allowed",
			requestId,
			changedFieldsSummary: ["access", "restrictedFields"],
			auditId: safeAuditId(dependencies, timestamp),
			timestamp,
		};
		const commitGrantWithAudit = dependencies.repository.commitGrantWithAudit;
		const recordCommitFailure = async (): Promise<void> => {
			await appendAudit(
				dependencies,
				{
					action: "project.permission.update",
					actorId: commitActor.id,
					projectId: normalized.projectId,
					result: "error",
					requestId,
				},
				timestamp,
			);
		};

		if (typeof commitGrantWithAudit !== "function") {
			// Fail closed: never fall back to separate grant and audit writes.
			await recordCommitFailure();
			throw grantCommitFailedError();
		}

		let commitResult: ProjectGrantAuditCommitResult;
		try {
			commitResult = await commitGrantWithAudit.call(dependencies.repository, {
				grant: normalized,
				audit: successAudit,
			});
		} catch {
			await recordCommitFailure();
			throw grantCommitFailedError();
		}

		if (
			!isRecord(commitResult) ||
			commitResult.status !== "committed" ||
			commitResult.auditId !== successAudit.auditId
		) {
			await recordCommitFailure();
			throw grantCommitFailedError();
		}
		return normalized;
	}

	return { readProject, readPrivateEvidence, putGrant };
}

