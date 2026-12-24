import {
	INQUIRY_TYPES,
	type InquiryNotificationStatus,
	type InquirySubmissionRecord,
	type InquiryType,
} from "../../lib/content/inquiry/contracts.ts";
import {
	INQUIRY_STATUSES,
	SiteOperationsError,
	type InquiryAuditRecord,
	type InquiryDetailResult,
	type InquiryListResult,
	type InquiryNotificationRecord,
	type InquiryStatus,
	type InquirySummary,
	type InquiryUpdateStatusInput,
	type InquiryUpdateStatusResult,
	type SiteOperationsRepository,
	type StoredInquiry,
} from "./types.ts";
import {
	SAFE_RESOURCE_ID_PATTERN,
	assertAllowedKeys,
	defaultRandomId,
	isRecord,
	isSafeResourceId,
	isSafeText,
} from "./shared.ts";

export const DEFAULT_INQUIRY_LIST_LIMIT = 25;
export const MAX_INQUIRY_LIST_LIMIT = 100;

export function isInquiryStatus(value: unknown): value is InquiryStatus {
	return typeof value === "string" && (INQUIRY_STATUSES as readonly string[]).includes(value);
}

export function isInquiryType(value: unknown): value is InquiryType {
	return typeof value === "string" && (INQUIRY_TYPES as readonly string[]).includes(value);
}

function isExpectedRevision(value: unknown): value is number | undefined {
	return (
		value === undefined ||
		(typeof value === "number" && Number.isSafeInteger(value) && value >= 1)
	);
}

export function buildStoredInquiry(
	record: InquirySubmissionRecord,
	options: { readonly now?: () => Date } = {},
): StoredInquiry {
	const createdAt = typeof record.createdAt === "string" ? record.createdAt : "";
	return {
		...record,
		schemaVersion: 1,
		status: "new",
		// Keep any extra lifecycle fields owned by the store separate from the
		// immutable public submission snapshot.
		updatedAt: createdAt || (options.now?.() ?? new Date()).toISOString(),
		revision: 1,
		...(record.subjectRef ? { subjectCollection: record.subjectRef.collection } : {}),
	};
}

export function createSubmittedAuditRecord(
	inquiry: StoredInquiry,
	options: { readonly randomId?: () => string; readonly now?: () => Date } = {},
): InquiryAuditRecord {
	const auditId =
		options.randomId?.() ?? defaultRandomId("aud");
	return {
		auditId,
		inquiryId: inquiry.id,
		action: "submitted",
		actorId: "public",
		toStatus: "new",
		createdAt: inquiry.createdAt || (options.now?.() ?? new Date()).toISOString(),
	};
}

export function summarizeInquiry(inquiry: StoredInquiry): InquirySummary {
	return {
		id: inquiry.id,
		status: inquiry.status,
		createdAt: inquiry.createdAt,
		updatedAt: inquiry.updatedAt,
		name: inquiry.name,
		contact: inquiry.contact,
		...(inquiry.company ? { company: inquiry.company } : {}),
		inquiryType: inquiry.inquiryType,
		...(inquiry.subjectRef ? { subjectRef: inquiry.subjectRef } : {}),
		notificationStatus: inquiry.notificationStatus,
		revision: inquiry.revision,
	};
}

async function appendAudit(
	repository: SiteOperationsRepository,
	record: InquiryAuditRecord,
): Promise<void> {
	if (!SAFE_RESOURCE_ID_PATTERN.test(record.auditId)) {
		throw new SiteOperationsError("INQUIRY_AUDIT_UNAVAILABLE", 503, "Inquiry audit is unavailable");
	}
	await repository.inquiryAudit.put(record.auditId, record);
}

export async function saveInquiryWithAudit(
	repository: SiteOperationsRepository,
	record: InquirySubmissionRecord,
	options: { readonly randomId?: () => string; readonly now?: () => Date } = {},
): Promise<StoredInquiry> {
	const now = options.now ?? (() => new Date());
	const stored = buildStoredInquiry(record, { now });
	const created = await repository.inquiries.compareAndSet(stored.id, null, stored);
	if (!created.applied) {
		throw new SiteOperationsError("INQUIRY_DUPLICATE_ID", 409, "Inquiry could not be stored");
	}
	const audit = createSubmittedAuditRecord(stored, {
		randomId: options.randomId,
		now,
	});
	try {
		await appendAudit(repository, audit);
	} catch {
		// Compensate: an inquiry without its submission audit must not remain.
		try {
			const current = await repository.inquiries.getVersioned(stored.id);
			if (current && current.revision === created.revision) {
				await repository.inquiries.compareAndDelete(stored.id, created.revision);
			}
		} catch {
			// Best-effort compensation; the original failure is still reported.
		}
		throw new SiteOperationsError(
			"INQUIRY_AUDIT_UNAVAILABLE",
			503,
			"Inquiry could not be stored",
		);
	}
	return stored;
}

export async function markInquiryNotificationStatus(
	repository: SiteOperationsRepository,
	inquiryId: string,
	status: Exclude<InquiryNotificationStatus, "pending">,
	now: () => Date = () => new Date(),
): Promise<void> {
	for (let attempt = 0; attempt < 5; attempt += 1) {
		const current = await repository.inquiries.getVersioned(inquiryId);
		if (!current) return;
		if (current.value.notificationStatus === status) return;
		const updated: StoredInquiry = {
			...current.value,
			notificationStatus: status,
			updatedAt: now().toISOString(),
			revision: current.value.revision + 1,
		};
		const result = await repository.inquiries.compareAndSet(
			inquiryId,
			current.revision,
			updated,
		);
		if (result.applied) return;
	}
	throw new SiteOperationsError(
		"INQUIRY_NOTIFICATION_UPDATE_FAILED",
		503,
		"Inquiry notification state could not be updated",
	);
}

export interface ListInquiriesInput {
	readonly status?: InquiryStatus;
	readonly inquiryType?: InquiryType;
	readonly limit?: number;
	readonly cursor?: string;
}

export function parseListInquiriesInput(value: unknown): ListInquiriesInput {
	const input = assertAllowedKeys(value, ["status", "inquiryType", "limit", "cursor"]);
	const result: {
		status?: InquiryStatus;
		inquiryType?: InquiryType;
		limit?: number;
		cursor?: string;
	} = {};
	if (input.status !== undefined) {
		if (!isInquiryStatus(input.status)) {
			throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid inquiry status filter");
		}
		result.status = input.status;
	}
	if (input.inquiryType !== undefined) {
		if (!isInquiryType(input.inquiryType)) {
			throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid inquiry type filter");
		}
		result.inquiryType = input.inquiryType;
	}
	if (input.limit !== undefined) {
		if (
			typeof input.limit !== "number" ||
			!Number.isSafeInteger(input.limit) ||
			input.limit < 1 ||
			input.limit > MAX_INQUIRY_LIST_LIMIT
		) {
			throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid inquiry page size");
		}
		result.limit = input.limit;
	}
	if (input.cursor !== undefined) {
		if (typeof input.cursor !== "string" || input.cursor.length === 0 || input.cursor.length > 512) {
			throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid inquiry cursor");
		}
		result.cursor = input.cursor;
	}
	return result;
}

export async function listInquiries(
	repository: SiteOperationsRepository,
	input: ListInquiriesInput = {},
): Promise<InquiryListResult> {
	const where: Record<string, string> = {};
	if (input.status) where.status = input.status;
	if (input.inquiryType) where.inquiryType = input.inquiryType;
	const page = await repository.inquiries.query({
		...(Object.keys(where).length > 0 ? { where } : {}),
		orderBy: { createdAt: "desc" },
		limit: input.limit ?? DEFAULT_INQUIRY_LIST_LIMIT,
		...(input.cursor ? { cursor: input.cursor } : {}),
	});
	return {
		items: page.items.map((item) => summarizeInquiry(item.data)),
		...(page.cursor ? { cursor: page.cursor } : {}),
		hasMore: page.hasMore,
	};
}

export function parseInquiryIdInput(value: unknown): { readonly inquiryId: string } {
	const input = assertAllowedKeys(value, ["inquiryId"]);
	if (!isSafeResourceId(input.inquiryId)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid inquiry id");
	}
	return { inquiryId: input.inquiryId };
}

export async function getInquiryDetail(
	repository: SiteOperationsRepository,
	inquiryId: string,
): Promise<InquiryDetailResult> {
	if (!isSafeResourceId(inquiryId)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid inquiry id");
	}
	const inquiry = await repository.inquiries.get(inquiryId);
	if (!inquiry) {
		throw new SiteOperationsError("INQUIRY_NOT_FOUND", 404, "Inquiry not found");
	}
	const [auditPage, notificationPage] = await Promise.all([
		repository.inquiryAudit.query({
			where: { inquiryId },
			orderBy: { createdAt: "asc" },
			limit: 100,
		}),
		repository.inquiryNotifications.query({
			where: { inquiryId },
			orderBy: { createdAt: "desc" },
			limit: 50,
		}),
	]);
	return {
		inquiry,
		audit: auditPage.items.map((entry) => entry.data),
		notifications: notificationPage.items.map((entry) => entry.data),
	};
}

export function parseUpdateStatusInput(value: unknown): Omit<InquiryUpdateStatusInput, "actor"> {
	const input = assertAllowedKeys(value, ["inquiryId", "status", "note", "expectedRevision"]);
	if (!isSafeResourceId(input.inquiryId)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid inquiry id");
	}
	if (!isInquiryStatus(input.status)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid inquiry status");
	}
	if (!isExpectedRevision(input.expectedRevision)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid expected revision");
	}
	if (input.note !== undefined && !isSafeText(input.note, 1000)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid status note");
	}
	return {
		inquiryId: input.inquiryId,
		status: input.status,
		...(input.note !== undefined ? { note: input.note } : {}),
		...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
	};
}

export async function updateInquiryStatus(
	repository: SiteOperationsRepository,
	input: InquiryUpdateStatusInput,
	options: { readonly now?: () => Date; readonly randomId?: () => string } = {},
): Promise<InquiryUpdateStatusResult> {
	const now = options.now ?? (() => new Date());
	if (!isSafeResourceId(input.actor.id) || !Number.isSafeInteger(input.actor.role)) {
		throw new SiteOperationsError("FORBIDDEN", 403, "Inquiry status update requires an authenticated actor");
	}
	const current = await repository.inquiries.getVersioned(input.inquiryId);
	if (!current) {
		throw new SiteOperationsError("INQUIRY_NOT_FOUND", 404, "Inquiry not found");
	}
	if (
		input.expectedRevision !== undefined &&
		current.value.revision !== input.expectedRevision
	) {
		throw new SiteOperationsError(
			"INQUIRY_CONFLICT",
			409,
			"Inquiry was modified by another request",
		);
	}
	if (current.value.status === input.status) {
		return { inquiry: current.value, changed: false };
	}
	const timestamp = now().toISOString();
	const updated: StoredInquiry = {
		...current.value,
		status: input.status,
		updatedAt: timestamp,
		statusUpdatedAt: timestamp,
		statusUpdatedBy: input.actor.id,
		revision: current.value.revision + 1,
	};
	const write = await repository.inquiries.compareAndSet(
		input.inquiryId,
		current.revision,
		updated,
	);
	if (!write.applied) {
		throw new SiteOperationsError(
			"INQUIRY_CONFLICT",
			409,
			"Inquiry was modified by another request",
		);
	}
	const audit: InquiryAuditRecord = {
		auditId: options.randomId?.() ?? defaultRandomId("aud"),
		inquiryId: input.inquiryId,
		action: "status_changed",
		actorId: input.actor.id,
		actorRole: input.actor.role,
		fromStatus: current.value.status,
		toStatus: input.status,
		...(input.note !== undefined ? { note: input.note } : {}),
		createdAt: timestamp,
	};
	try {
		await appendAudit(repository, audit);
	} catch {
		// Compensation: restore the previous inquiry state when the audit append
		// fails so an unaudited status change is never left behind.
		let rolledBack = false;
		try {
			const latest = await repository.inquiries.getVersioned(input.inquiryId);
			if (latest && latest.revision === write.revision) {
				const rollback = await repository.inquiries.compareAndSet(
					input.inquiryId,
					latest.revision,
					current.value,
				);
				rolledBack = rollback.applied;
			}
		} catch {
			rolledBack = false;
		}
		throw new SiteOperationsError(
			rolledBack ? "INQUIRY_AUDIT_UNAVAILABLE" : "INQUIRY_ROLLBACK_FAILED",
			503,
			rolledBack
				? "Inquiry status could not be audited and was rolled back"
				: "Inquiry status could not be audited and rollback failed",
			{ rolledBack },
		);
	}
	return { inquiry: updated, audit, changed: true };
}

export async function getInquiryNotificationHistory(
	repository: SiteOperationsRepository,
	inquiryId: string,
	limit = 50,
): Promise<InquiryNotificationRecord[]> {
	const page = await repository.inquiryNotifications.query({
		where: { inquiryId },
		orderBy: { createdAt: "desc" },
		limit: Math.max(1, Math.min(limit, 100)),
	});
	return page.items.map((item) => item.data);
}

// Re-exported for tests that build minimal inquiry fixtures.
export type { InquiryNotificationStatus, StoredInquiry };
export { isRecord };
