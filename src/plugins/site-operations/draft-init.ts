import type { SeedFile } from "emdash";

import enterpriseDraftsTemplateJson from "../../../industry-packs/advertising/templates/enterprise-drafts.json" with {
	type: "json",
};
import {
	DEFAULT_SITE_LOCALE,
	ENTERPRISE_DRAFTS_INITIATIVE_KEY,
} from "./constants.ts";
import {
	SAFE_RESOURCE_ID_PATTERN,
	SAFE_RUN_ID_PATTERN,
	SAFE_SLUG_PATTERN,
	assertAllowedKeys,
	defaultRandomId,
	isRecord,
	isSafeResourceId,
	isSafeText,
	stableJsonHash,
} from "./shared.ts";
import { appendOperationItem, updateRunRecord } from "./site-init.ts";
import {
	SiteOperationsError,
	type ContentSnapshot,
	type OperationItemRecord,
	type OperationRunRecord,
	type SiteOperationsRepository,
} from "./types.ts";

export const ENTERPRISE_DRAFT_COLLECTIONS = [
	"products",
	"projects",
	"cases",
	"solutions",
	"services",
	"knowledge",
] as const;

export type EnterpriseDraftCollection = (typeof ENTERPRISE_DRAFT_COLLECTIONS)[number];

const COLLECTION_SET: ReadonlySet<string> = new Set(ENTERPRISE_DRAFT_COLLECTIONS);

function isEnterpriseDraftCollection(value: string): value is EnterpriseDraftCollection {
	return COLLECTION_SET.has(value);
}
const DRAFT_KINDS: ReadonlySet<string> = new Set(["draft-scaffold", "internal-draft-scaffold"]);
const ALLOWED_TEMPLATE_KEYS = ["id", "collection", "kind", "draft", "note"] as const;
const FORBIDDEN_DRAFT_KEYS = new Set(["status", "__proto__", "prototype", "constructor"]);

interface EnterpriseDraftTemplate {
	readonly id: string;
	readonly collection: EnterpriseDraftCollection;
	readonly kind: string;
	readonly draft: Record<string, unknown>;
	readonly note?: string;
}

interface EnterpriseDraftsTemplateFile {
	readonly schemaVersion: 1;
	readonly assetId: string;
	readonly description: string;
	readonly productionImportByDefault: false;
	readonly requiresExplicitImport: true;
	readonly targetStatus: "draft";
	readonly contentOrigin: "template_draft";
	readonly placeholderMarker: string;
	readonly templates: readonly EnterpriseDraftTemplate[];
}

function templateInvalid(message = "Enterprise draft templates are invalid"): SiteOperationsError {
	return new SiteOperationsError("DRAFT_TEMPLATE_INVALID", 503, message);
}

function parseTemplateFile(value: unknown): EnterpriseDraftsTemplateFile {
	if (!isRecord(value)) throw templateInvalid();
	const {
		schemaVersion,
		assetId,
		description,
		productionImportByDefault,
		requiresExplicitImport,
		targetStatus,
		contentOrigin,
		placeholderMarker,
		templates,
	} = value;
	if (schemaVersion !== 1) throw templateInvalid();
	if (!isSafeText(assetId, 200)) throw templateInvalid();
	if (typeof description !== "string" || description.length === 0 || description.length > 1000) {
		throw templateInvalid();
	}
	// These flags are the contract that prevents template scaffolds from ever
	// being imported as published enterprise claims by default.
	if (productionImportByDefault !== false) throw templateInvalid();
	if (requiresExplicitImport !== true) throw templateInvalid();
	if (targetStatus !== "draft") throw templateInvalid();
	if (contentOrigin !== "template_draft") throw templateInvalid();
	if (!isSafeText(placeholderMarker, 100)) throw templateInvalid();
	if (!Array.isArray(templates) || templates.length !== ENTERPRISE_DRAFT_COLLECTIONS.length) {
		throw templateInvalid();
	}

	const byCollection = new Map<EnterpriseDraftCollection, EnterpriseDraftTemplate>();
	const seenIds = new Set<string>();
	for (const raw of templates) {
		const entry = assertAllowedTemplateEntry(raw);
		if (!SAFE_RESOURCE_ID_PATTERN.test(entry.id)) throw templateInvalid();
		if (seenIds.has(entry.id)) throw templateInvalid();
		seenIds.add(entry.id);
		if (!isEnterpriseDraftCollection(entry.collection)) throw templateInvalid();
		if (byCollection.has(entry.collection)) throw templateInvalid();
		if (!DRAFT_KINDS.has(entry.kind)) throw templateInvalid();
		const draft = assertAllowedDraft(entry.draft, placeholderMarker, entry.collection);
		byCollection.set(entry.collection, {
			id: entry.id,
			collection: entry.collection,
			kind: entry.kind,
			draft,
			...(entry.note !== undefined ? { note: entry.note } : {}),
		});
	}
	if (byCollection.size !== ENTERPRISE_DRAFT_COLLECTIONS.length) throw templateInvalid();
	const ordered: EnterpriseDraftTemplate[] = [];
	for (const collection of ENTERPRISE_DRAFT_COLLECTIONS) {
		const template = byCollection.get(collection);
		if (!template) throw templateInvalid();
		ordered.push(template);
	}
	return {
		schemaVersion: 1,
		assetId,
		description,
		productionImportByDefault: false,
		requiresExplicitImport: true,
		targetStatus: "draft",
		contentOrigin: "template_draft",
		placeholderMarker,
		templates: ordered,
	};
}

function assertAllowedTemplateEntry(raw: unknown): {
	id: string;
	collection: string;
	kind: string;
	draft: Record<string, unknown>;
	note?: string;
} {
	if (!isRecord(raw)) throw templateInvalid();
	const keys = Object.keys(raw);
	if (keys.some((key) => !(ALLOWED_TEMPLATE_KEYS as readonly string[]).includes(key))) {
		throw templateInvalid();
	}
	if (typeof raw.id !== "string" || typeof raw.collection !== "string" || typeof raw.kind !== "string") {
		throw templateInvalid();
	}
	if (!isRecord(raw.draft)) throw templateInvalid();
	if (raw.note !== undefined && (typeof raw.note !== "string" || raw.note.length > 1000)) {
		throw templateInvalid();
	}
	return {
		id: raw.id,
		collection: raw.collection,
		kind: raw.kind,
		draft: raw.draft,
		...(raw.note !== undefined ? { note: raw.note } : {}),
	};
}

function assertAllowedDraft(
	raw: Record<string, unknown>,
	placeholderMarker: string,
	collection: string,
): Record<string, unknown> {
	for (const key of Object.keys(raw)) {
		if (FORBIDDEN_DRAFT_KEYS.has(key)) throw templateInvalid();
	}
	const title = raw.title;
	if (typeof title !== "string" || !title.startsWith(placeholderMarker)) {
		throw templateInvalid("Enterprise draft template title must carry the placeholder marker");
	}
	if (collection === "projects") {
		// Project records are internal only; they must never default to public reuse.
		if (raw.public_reuse_status !== "prohibited") {
			throw templateInvalid("Enterprise project draft must keep public reuse prohibited");
		}
	} else {
		if (raw.content_origin !== "template_draft") {
			throw templateInvalid("Enterprise draft template must declare template_draft origin");
		}
		if (raw.public_claim_status !== "pending_verification") {
			throw templateInvalid("Enterprise draft template must remain pending verification");
		}
	}
	return structuredClone(raw);
}

export function loadEnterpriseDraftsTemplateFile(): EnterpriseDraftsTemplateFile {
	return parseTemplateFile(enterpriseDraftsTemplateJson as unknown);
}

export function enterpriseDraftSlug(collection: EnterpriseDraftCollection): string {
	const slug = `enterprise-draft-${collection}-scaffold`;
	if (!SAFE_SLUG_PATTERN.test(slug)) throw templateInvalid();
	return slug;
}

export interface DraftInitPreflightItem {
	readonly templateId: string;
	readonly collection: EnterpriseDraftCollection;
	readonly slug: string;
	readonly locale: string;
	readonly title: string;
	readonly collectionExists: boolean;
	readonly slugConflict: boolean;
	readonly existingId?: string;
	readonly existingStatus?: string;
	readonly existingTrashed?: boolean;
}

export interface DraftInitPreflight {
	readonly kind: "enterprise-draft-init";
	readonly initiativeKey: string;
	readonly source: Record<string, unknown>;
	readonly templates: readonly DraftInitPreflightItem[];
	readonly alreadyAppliedRunId?: string;
	readonly blocking: readonly string[];
}

function sourceFor(file: EnterpriseDraftsTemplateFile): Record<string, unknown> {
	return {
		assetId: file.assetId,
		schemaVersion: file.schemaVersion,
		productionImportByDefault: file.productionImportByDefault,
		requiresExplicitImport: file.requiresExplicitImport,
		targetStatus: file.targetStatus,
		contentOrigin: file.contentOrigin,
		templateCount: file.templates.length,
	};
}

export async function preflightEnterpriseDraftInit(
	repository: SiteOperationsRepository,
): Promise<DraftInitPreflight> {
	const file = loadEnterpriseDraftsTemplateFile();
	const appliedRuns = await repository.operationRuns.query({
		where: {
			kind: "enterprise-draft-init",
			status: "succeeded",
			initiativeKey: ENTERPRISE_DRAFTS_INITIATIVE_KEY,
		},
		orderBy: { startedAt: "desc" },
		limit: 1,
	});
	const alreadyAppliedRunId = appliedRuns.items[0]?.data.runId;

	const items: DraftInitPreflightItem[] = [];
	const blocking: string[] = [];
	if (alreadyAppliedRunId) blocking.push("ALREADY_APPLIED");
	for (const template of file.templates) {
		const slug = enterpriseDraftSlug(template.collection);
		const collectionExists = await repository.hasCollection(template.collection);
		if (!collectionExists) {
			if (!blocking.includes("COLLECTION_MISSING")) blocking.push("COLLECTION_MISSING");
		}
		let existing: ContentSnapshot | null = null;
		if (collectionExists) {
			existing = await repository.findContentBySlug(
				template.collection,
				slug,
				DEFAULT_SITE_LOCALE,
			);
		}
		let trashed: { readonly id: string; readonly status: string } | null = null;
		if (collectionExists && !existing) {
			trashed = await repository.findTrashedContentBySlug(
				template.collection,
				slug,
				DEFAULT_SITE_LOCALE,
			);
		}
		const slugConflict = Boolean(existing || trashed);
		if (slugConflict && !blocking.includes("SLUG_CONFLICT")) blocking.push("SLUG_CONFLICT");
		items.push({
			templateId: template.id,
			collection: template.collection,
			slug,
			locale: DEFAULT_SITE_LOCALE,
			title: template.draft.title as string,
			collectionExists,
			slugConflict,
			...(existing ? { existingId: existing.id, existingStatus: existing.status } : {}),
			...(trashed
				? { existingId: trashed.id, existingStatus: trashed.status, existingTrashed: true }
				: {}),
		});
	}

	return {
		kind: "enterprise-draft-init",
		initiativeKey: ENTERPRISE_DRAFTS_INITIATIVE_KEY,
		source: sourceFor(file),
		templates: items,
		...(alreadyAppliedRunId ? { alreadyAppliedRunId } : {}),
		blocking,
	};
}

export interface ApplyEnterpriseDraftInitInput {
	readonly confirm: true;
	readonly requestId?: string;
}

export function parseApplyEnterpriseDraftInitInput(value: unknown): ApplyEnterpriseDraftInitInput {
	const input = assertAllowedKeys(value ?? {}, ["confirm", "requestId"]);
	if (input.confirm !== true) {
		throw new SiteOperationsError("CONFIRMATION_REQUIRED", 400, "Explicit confirmation is required");
	}
	if (
		input.requestId !== undefined &&
		(typeof input.requestId !== "string" || !SAFE_RUN_ID_PATTERN.test(input.requestId))
	) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid operation request id");
	}
	return {
		confirm: true,
		...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
	};
}

export interface RollbackEnterpriseDraftInitInput {
	readonly runId: string;
	readonly confirm: true;
}

export function parseRollbackEnterpriseDraftInitInput(
	value: unknown,
): RollbackEnterpriseDraftInitInput {
	const input = assertAllowedKeys(value ?? {}, ["runId", "confirm"]);
	if (!isSafeResourceId(input.runId) || !SAFE_RUN_ID_PATTERN.test(input.runId)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid operation run id");
	}
	if (input.confirm !== true) {
		throw new SiteOperationsError("CONFIRMATION_REQUIRED", 400, "Explicit confirmation is required");
	}
	return { runId: input.runId, confirm: true };
}

export interface EnterpriseDraftInitApplyResult {
	readonly run: OperationRunRecord;
	readonly preflight: Omit<DraftInitPreflight, "blocking">;
	readonly items: readonly OperationItemRecord[];
}

function conflictDetails(
	preflight: DraftInitPreflight,
	blockingCode: string,
): Record<string, unknown> {
	if (blockingCode === "COLLECTION_MISSING") {
		return {
			collections: preflight.templates
				.filter((entry) => !entry.collectionExists)
				.map((entry) => entry.collection),
		};
	}
	if (blockingCode === "SLUG_CONFLICT") {
		return {
			conflicts: preflight.templates
				.filter((entry) => entry.slugConflict)
				.map((entry) => ({
					collection: entry.collection,
					slug: entry.slug,
					locale: entry.locale,
					...(entry.existingId ? { existingId: entry.existingId } : {}),
					...(entry.existingTrashed ? { trashed: true } : {}),
				})),
		};
	}
	return {};
}

async function contentMatches(
	current: ContentSnapshot,
	expected: ContentSnapshot,
): Promise<boolean> {
	if (
		current.id !== expected.id ||
		current.collection !== expected.collection ||
		current.slug !== expected.slug ||
		current.locale !== expected.locale ||
		current.status !== expected.status ||
		current.updatedAt !== expected.updatedAt
	) {
		return false;
	}
	return (await stableJsonHash(current.data)) === (await stableJsonHash(expected.data));
}

export async function applyEnterpriseDraftInit(
	repository: SiteOperationsRepository,
	input: ApplyEnterpriseDraftInitInput,
	context: {
		readonly actor: { readonly id: string; readonly role: number };
		readonly now?: () => Date;
		readonly randomId?: () => string;
	},
): Promise<EnterpriseDraftInitApplyResult> {
	const now = context.now ?? (() => new Date());
	if (!isSafeResourceId(context.actor.id) || !Number.isSafeInteger(context.actor.role)) {
		throw new SiteOperationsError("FORBIDDEN", 403, "Authenticated actor is required");
	}
	const file = loadEnterpriseDraftsTemplateFile();
	const preflight = await preflightEnterpriseDraftInit(repository);
	if (preflight.blocking.includes("ALREADY_APPLIED")) {
		throw new SiteOperationsError(
			"ALREADY_APPLIED",
			409,
			"Enterprise draft initialization was already applied; use rollback or edit drafts directly",
			{
				runId: preflight.alreadyAppliedRunId,
				initiativeKey: preflight.initiativeKey,
			},
		);
	}
	if (preflight.blocking.includes("COLLECTION_MISSING")) {
		throw new SiteOperationsError(
			"COLLECTION_MISSING",
			409,
			"Required content collections are missing",
			conflictDetails(preflight, "COLLECTION_MISSING"),
		);
	}
	if (preflight.blocking.includes("SLUG_CONFLICT")) {
		throw new SiteOperationsError(
			"SLUG_CONFLICT",
			409,
			"Enterprise draft slug already exists",
			conflictDetails(preflight, "SLUG_CONFLICT"),
		);
	}

	const startedAt = now().toISOString();
	const runId = input.requestId ?? defaultRandomId("run");
	const planHash = await stableJsonHash({
		initiativeKey: preflight.initiativeKey,
		templates: preflight.templates.map((entry) => ({
			templateId: entry.templateId,
			collection: entry.collection,
			slug: entry.slug,
			locale: entry.locale,
		})),
	});
	const run: OperationRunRecord = {
		runId,
		kind: "enterprise-draft-init",
		initiativeKey: preflight.initiativeKey,
		status: "in_progress",
		startedAt,
		actorId: context.actor.id,
		actorRole: context.actor.role,
		source: preflight.source,
		planHash,
	};
	const created = await repository.operationRuns.compareAndSet(runId, null, run);
	if (!created.applied) {
		throw new SiteOperationsError("RUN_ID_CONFLICT", 409, "Operation run id already exists");
	}

	const items: OperationItemRecord[] = [];
	let sequence = 0;
	const recordItem = async (
		item: Omit<OperationItemRecord, "itemId" | "runId" | "createdAt">,
	): Promise<OperationItemRecord> => {
		sequence += 1;
		const stored = await appendOperationItem(repository, {
			...item,
			runId,
			createdAt: now().toISOString(),
			details: { ...(item.details ?? {}), sequence },
		});
		items.push(stored);
		return stored;
	};

	const createdItems: OperationItemRecord[] = [];
	try {
		for (const template of file.templates) {
			const slug = enterpriseDraftSlug(template.collection);
			const seed: SeedFile = {
				version: "1",
				defaultLocale: DEFAULT_SITE_LOCALE,
				content: {
					[template.collection]: [
						{
							id: template.id,
							slug,
							status: "draft",
							locale: DEFAULT_SITE_LOCALE,
							data: structuredClone(template.draft),
						},
					],
				},
			};
			const seedResult = await repository.applySeedContent(seed);
			if (seedResult.content.created !== 1) {
				throw new SiteOperationsError(
					"DRAFT_INIT_CONFLICT",
					409,
					"Enterprise draft could not be created",
					{ collection: template.collection, slug },
				);
			}
			const snapshot = await repository.findContentBySlug(
				template.collection,
				slug,
				DEFAULT_SITE_LOCALE,
			);
			if (!snapshot) {
				throw new SiteOperationsError(
					"DRAFT_INIT_READBACK_FAILED",
					503,
					"Created enterprise draft could not be read back",
					{ collection: template.collection, slug },
				);
			}
			if (snapshot.status !== "draft") {
				throw new SiteOperationsError(
					"DRAFT_INIT_STATUS_VIOLATION",
					503,
					"Enterprise draft was not stored as a draft",
					{ collection: template.collection, slug },
				);
			}
			const stored = await recordItem({
				kind: "content",
				targetId: snapshot.id,
				targetKey: `content:${template.collection}:${slug}:${DEFAULT_SITE_LOCALE}`,
				status: "created",
				collection: template.collection,
				slug,
				locale: snapshot.locale,
				snapshot,
				details: {
					templateId: template.id,
					seedCreated: seedResult.content.created,
					seedSkipped: seedResult.content.skipped,
				},
			});
			createdItems.push(stored);
		}

		const finishedAt = now().toISOString();
		const succeeded = await updateRunRecord(repository, runId, (current) => ({
			...current,
			status: "succeeded",
			finishedAt,
			summary: {
				draftsCreated: createdItems.length,
				status: "draft",
				collections: file.templates.map((template) => template.collection),
				published: 0,
			},
		}));
		return {
			run: succeeded,
			preflight: {
				kind: preflight.kind,
				initiativeKey: preflight.initiativeKey,
				source: preflight.source,
				templates: preflight.templates,
			},
			items,
		};
	} catch (error) {
		let compensated = 0;
		for (const applied of [...createdItems].reverse()) {
			const snapshot = applied.snapshot as ContentSnapshot | undefined;
			const collection = applied.collection;
			if (!snapshot || !collection) continue;
			try {
				const current = await repository.findContentById(collection, snapshot.id);
				if (!current) {
					await recordItem({
						kind: "content",
						targetId: snapshot.id,
						targetKey: applied.targetKey,
						status: "skipped",
						reason: "already-absent",
						collection,
						...(applied.slug ? { slug: applied.slug } : {}),
						locale: snapshot.locale,
						details: { compensating: true },
					});
					continue;
				}
				if (!(await contentMatches(current, snapshot))) {
					await recordItem({
						kind: "content",
						targetId: snapshot.id,
						targetKey: applied.targetKey,
						status: "skipped_modified",
						reason: "content-modified-since-create",
						collection,
						...(applied.slug ? { slug: applied.slug } : {}),
						locale: snapshot.locale,
						details: { compensating: true },
					});
					continue;
				}
				const deleted = await repository.softDeleteContent(collection, snapshot.id);
				if (deleted) compensated += 1;
				await recordItem({
					kind: "content",
					targetId: snapshot.id,
					targetKey: applied.targetKey,
					status: deleted ? "deleted" : "skipped",
					...(deleted ? {} : { reason: "delete-failed" }),
					collection,
					...(applied.slug ? { slug: applied.slug } : {}),
					locale: snapshot.locale,
					details: { compensating: true },
				});
			} catch {
				try {
					await recordItem({
						kind: "content",
						targetId: snapshot.id,
						targetKey: applied.targetKey,
						status: "failed",
						reason: "compensation-failed",
						collection,
						...(applied.slug ? { slug: applied.slug } : {}),
						locale: snapshot.locale,
						details: { compensating: true },
					});
				} catch {
					// Preserve the original failure even if the audit item cannot be stored.
				}
			}
		}
		const code = error instanceof SiteOperationsError ? error.code : "DRAFT_INIT_FAILED";
		const message =
			error instanceof SiteOperationsError ? error.message : "Enterprise draft initialization failed";
		try {
			await updateRunRecord(repository, runId, (current) => ({
				...current,
				status: "failed",
				finishedAt: now().toISOString(),
				error: { code, message },
				summary: { draftsCreated: createdItems.length, compensated },
			}));
		} catch {
			// Preserve the original failure; the run stays in_progress for audit.
		}
		if (error instanceof SiteOperationsError) throw error;
		throw new SiteOperationsError(code, 503, `${message} (run ${runId})`, { runId });
	}
}

export interface EnterpriseDraftInitRollbackResult {
	readonly rollbackRun: OperationRunRecord;
	readonly targetRun: OperationRunRecord;
	readonly items: readonly OperationItemRecord[];
}

async function rollbackDraftItem(
	repository: SiteOperationsRepository,
	item: OperationItemRecord,
	rollbackRunId: string,
	now: () => Date,
): Promise<OperationItemRecord> {
	const snapshot = item.snapshot as ContentSnapshot | undefined;
	const collection = item.collection ?? snapshot?.collection;
	const base = {
		runId: rollbackRunId,
		kind: "content" as const,
		targetId: item.targetId,
		targetKey: item.targetKey,
		collection,
		...(item.slug ? { slug: item.slug } : {}),
		...(snapshot ? { locale: snapshot.locale } : {}),
		createdAt: now().toISOString(),
	};
	if (!snapshot || !collection) {
		return appendOperationItem(repository, {
			...base,
			status: "skipped_modified",
			reason: "missing-snapshot",
		});
	}
	const current = await repository.findContentById(collection, snapshot.id);
	if (!current) {
		return appendOperationItem(repository, {
			...base,
			status: "skipped",
			reason: "already-absent",
		});
	}
	if (!(await contentMatches(current, snapshot))) {
		return appendOperationItem(repository, {
			...base,
			status: "skipped_modified",
			reason: "content-modified-since-init",
		});
	}
	const deleted = await repository.softDeleteContent(collection, snapshot.id);
	return appendOperationItem(repository, {
		...base,
		status: deleted ? "deleted" : "skipped",
		...(deleted ? {} : { reason: "delete-failed" }),
	});
}

export async function rollbackEnterpriseDraftInitRun(
	repository: SiteOperationsRepository,
	input: RollbackEnterpriseDraftInitInput,
	context: {
		readonly actor: { readonly id: string; readonly role: number };
		readonly now?: () => Date;
		readonly randomId?: () => string;
	},
): Promise<EnterpriseDraftInitRollbackResult> {
	const now = context.now ?? (() => new Date());
	if (!isSafeResourceId(context.actor.id) || !Number.isSafeInteger(context.actor.role)) {
		throw new SiteOperationsError("FORBIDDEN", 403, "Authenticated actor is required");
	}
	const target = await repository.operationRuns.get(input.runId);
	if (!target) {
		throw new SiteOperationsError("OPERATION_RUN_NOT_FOUND", 404, "Operation run not found");
	}
	if (target.kind !== "enterprise-draft-init") {
		throw new SiteOperationsError(
			"RUN_NOT_ROLLBACKABLE",
			409,
			"Only enterprise draft initialization runs can be rolled back with this operation",
		);
	}
	if (target.status !== "succeeded") {
		throw new SiteOperationsError(
			"RUN_NOT_ROLLBACKABLE",
			409,
			"Only a succeeded enterprise draft initialization run can be rolled back",
		);
	}
	const rollbackRunId = context.randomId?.() ?? defaultRandomId("rollback");
	const rollbackRun: OperationRunRecord = {
		runId: rollbackRunId,
		kind: "rollback",
		initiativeKey: `rollback:${target.initiativeKey}`,
		status: "in_progress",
		startedAt: now().toISOString(),
		actorId: context.actor.id,
		actorRole: context.actor.role,
		targetRunId: target.runId,
		source: target.source,
	};
	const created = await repository.operationRuns.compareAndSet(
		rollbackRunId,
		null,
		rollbackRun,
	);
	if (!created.applied) {
		throw new SiteOperationsError("RUN_ID_CONFLICT", 409, "Rollback run id already exists");
	}

	const originalItems = await repository.operationItems.query({
		where: { runId: target.runId },
		orderBy: { createdAt: "asc" },
		limit: 100,
	});
	const actionItems = originalItems.items
		.map((entry) => entry.data)
		.filter((item) => item.kind === "content" && item.status === "created")
		.sort((a, b) => {
			const aSequence = Number(
				isRecord(a.details) && typeof a.details.sequence === "number" ? a.details.sequence : 0,
			);
			const bSequence = Number(
				isRecord(b.details) && typeof b.details.sequence === "number" ? b.details.sequence : 0,
			);
			return bSequence - aSequence;
		});

	const rolloutItems: OperationItemRecord[] = [];
	let failed = false;
	for (const item of actionItems) {
		try {
			const rollbackItem = await rollbackDraftItem(repository, item, rollbackRunId, now);
			rolloutItems.push(rollbackItem);
			if (rollbackItem.status === "failed") failed = true;
		} catch {
			failed = true;
			rolloutItems.push(
				await appendOperationItem(repository, {
					runId: rollbackRunId,
					kind: "content",
					targetId: item.targetId,
					targetKey: item.targetKey,
					status: "failed",
					reason: "rollback-step-failed",
					collection: item.collection,
					...(item.slug ? { slug: item.slug } : {}),
					...(item.locale ? { locale: item.locale } : {}),
					createdAt: now().toISOString(),
				}),
			);
		}
	}
	const modified = rolloutItems.some(
		(item) => item.status === "skipped_modified" || item.status === "failed",
	);
	const finishedAt = now().toISOString();
	const finishedRollbackRun = await updateRunRecord(repository, rollbackRunId, (current) => ({
		...current,
		status:
			failed && rolloutItems.length > 0 && rolloutItems.every((item) => item.status === "failed")
				? "failed"
				: "succeeded",
		finishedAt,
		summary: {
			deleted: rolloutItems.filter((item) => item.status === "deleted").length,
			skipped: rolloutItems.filter((item) => item.status === "skipped").length,
			modified: rolloutItems.filter((item) => item.status === "skipped_modified").length,
			failed: rolloutItems.filter((item) => item.status === "failed").length,
		},
	}));
	const updatedTarget = await updateRunRecord(repository, target.runId, (current) => ({
		...current,
		status: modified ? "rollback_partial" : "rolled_back",
		rolledBackAt: finishedAt,
		rolledBackBy: context.actor.id,
	}));
	return {
		rollbackRun: finishedRollbackRun,
		targetRun: updatedTarget,
		items: rolloutItems,
	};
}
