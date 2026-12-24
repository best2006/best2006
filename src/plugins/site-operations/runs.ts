import {
	OPERATION_KINDS,
	SiteOperationsError,
	type OperationItemRecord,
	type OperationKind,
	type OperationRunRecord,
	type OperationRunStatus,
	type SiteOperationsRepository,
} from "./types.ts";
import {
	SAFE_RUN_ID_PATTERN,
	assertAllowedKeys,
	isRecord,
	isSafeResourceId,
	isSafeText,
} from "./shared.ts";

export const OPERATION_RUN_STATUSES = [
	"in_progress",
	"succeeded",
	"failed",
	"rolled_back",
	"rollback_partial",
] as const;

export const DEFAULT_OPERATION_RUN_LIST_LIMIT = 25;
export const MAX_OPERATION_RUN_LIST_LIMIT = 100;
export const MAX_OPERATION_ITEMS_PER_RUN = 100;

export function isOperationKind(value: unknown): value is OperationKind {
	return typeof value === "string" && (OPERATION_KINDS as readonly string[]).includes(value);
}

export function isOperationRunStatus(value: unknown): value is OperationRunStatus {
	return (
		typeof value === "string" &&
		(OPERATION_RUN_STATUSES as readonly string[]).includes(value)
	);
}

export interface ListOperationRunsInput {
	readonly kind?: OperationKind;
	readonly status?: OperationRunStatus;
	readonly initiativeKey?: string;
	readonly limit?: number;
	readonly cursor?: string;
}

export function parseListOperationRunsInput(value: unknown): ListOperationRunsInput {
	const input = assertAllowedKeys(value ?? {}, [
		"kind",
		"status",
		"initiativeKey",
		"limit",
		"cursor",
	]);
	const result: {
		kind?: OperationKind;
		status?: OperationRunStatus;
		initiativeKey?: string;
		limit?: number;
		cursor?: string;
	} = {};
	if (input.kind !== undefined) {
		if (!isOperationKind(input.kind)) {
			throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid operation kind filter");
		}
		result.kind = input.kind;
	}
	if (input.status !== undefined) {
		if (!isOperationRunStatus(input.status)) {
			throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid operation status filter");
		}
		result.status = input.status;
	}
	if (input.initiativeKey !== undefined) {
		if (!isSafeText(input.initiativeKey, 200)) {
			throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid initiative key filter");
		}
		result.initiativeKey = input.initiativeKey;
	}
	if (input.limit !== undefined) {
		if (
			typeof input.limit !== "number" ||
			!Number.isSafeInteger(input.limit) ||
			input.limit < 1 ||
			input.limit > MAX_OPERATION_RUN_LIST_LIMIT
		) {
			throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid operation page size");
		}
		result.limit = input.limit;
	}
	if (input.cursor !== undefined) {
		if (typeof input.cursor !== "string" || input.cursor.length === 0 || input.cursor.length > 512) {
			throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid operation cursor");
		}
		result.cursor = input.cursor;
	}
	return result;
}

export interface OperationRunListResult {
	readonly items: readonly OperationRunRecord[];
	readonly cursor?: string;
	readonly hasMore: boolean;
}

export async function listOperationRuns(
	repository: SiteOperationsRepository,
	input: ListOperationRunsInput = {},
): Promise<OperationRunListResult> {
	const where: Record<string, string> = {};
	if (input.kind) where.kind = input.kind;
	if (input.status) where.status = input.status;
	if (input.initiativeKey) where.initiativeKey = input.initiativeKey;
	const page = await repository.operationRuns.query({
		...(Object.keys(where).length > 0 ? { where } : {}),
		orderBy: { startedAt: "desc" },
		limit: input.limit ?? DEFAULT_OPERATION_RUN_LIST_LIMIT,
		...(input.cursor ? { cursor: input.cursor } : {}),
	});
	return {
		items: page.items.map((entry) => entry.data),
		...(page.cursor ? { cursor: page.cursor } : {}),
		hasMore: page.hasMore,
	};
}

export function parseOperationRunIdInput(value: unknown): { readonly runId: string } {
	const input = assertAllowedKeys(value ?? {}, ["runId"]);
	if (!isSafeResourceId(input.runId) || !SAFE_RUN_ID_PATTERN.test(input.runId)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid operation run id");
	}
	return { runId: input.runId };
}

export interface OperationRunDetailResult {
	readonly run: OperationRunRecord;
	readonly items: readonly OperationItemRecord[];
}

function itemSequence(item: OperationItemRecord): number {
	return isRecord(item.details) && typeof item.details.sequence === "number"
		? item.details.sequence
		: 0;
}

export async function getOperationRunDetail(
	repository: SiteOperationsRepository,
	runId: string,
): Promise<OperationRunDetailResult> {
	if (!isSafeResourceId(runId) || !SAFE_RUN_ID_PATTERN.test(runId)) {
		throw new SiteOperationsError("INVALID_REQUEST", 400, "Invalid operation run id");
	}
	const run = await repository.operationRuns.get(runId);
	if (!run) {
		throw new SiteOperationsError("OPERATION_RUN_NOT_FOUND", 404, "Operation run not found");
	}
	const page = await repository.operationItems.query({
		where: { runId },
		orderBy: { createdAt: "asc" },
		limit: MAX_OPERATION_ITEMS_PER_RUN,
	});
	const items = [...page.items.map((entry) => entry.data)].sort((a, b) => {
		if (a.createdAt < b.createdAt) return -1;
		if (a.createdAt > b.createdAt) return 1;
		return itemSequence(a) - itemSequence(b);
	});
	return { run, items };
}
