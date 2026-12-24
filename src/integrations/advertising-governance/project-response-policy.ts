import {
	PROJECT_RESTRICTED_FIELDS,
	type ProjectAccessGrant,
	type ProjectRestrictedField,
} from "../../plugins/advertising-governance/project-access.ts";

const RESTRICTED_FIELD_SET: ReadonlySet<string> = new Set(PROJECT_RESTRICTED_FIELDS);
const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const CASE_PROJECT_REFERENCE_KEYS = new Set(["project", "project_cases"]);
const PROJECT_COLLECTION = "projects";

export type ProjectFilteredViewSurface =
	| "dashboard"
	| "calendar"
	| "search"
	| "search-suggest";

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface RedactionState {
	changed: boolean;
}

function redactRestrictedValue(
	value: unknown,
	allowed: ReadonlySet<string>,
	state: RedactionState,
): unknown {
	if (Array.isArray(value)) {
		const next = value.map((entry) => redactRestrictedValue(entry, allowed, state));
		return next.some((entry, index) => entry !== value[index]) ? next : value;
	}
	if (!isPlainRecord(value)) return value;

	const output: Record<string, unknown> = {};
	let localChanged = false;
	for (const [key, entry] of Object.entries(value)) {
		if (UNSAFE_OBJECT_KEYS.has(key)) {
			localChanged = true;
			state.changed = true;
			continue;
		}
		if (RESTRICTED_FIELD_SET.has(key) && !allowed.has(key)) {
			localChanged = true;
			state.changed = true;
			continue;
		}
		const next = redactRestrictedValue(entry, allowed, state);
		if (next !== entry) localChanged = true;
		output[key] = next;
	}
	return localChanged ? output : value;
}

/**
 * Remove restricted Project fields from every nested data location (item,
 * liveData, compare snapshots, revision payloads) unless the grant allows them.
 */
export function redactProjectRestrictedFields(
	payload: unknown,
	allowedFields: readonly ProjectRestrictedField[],
): unknown {
	const state: RedactionState = { changed: false };
	const allowed = new Set<string>(allowedFields);
	const result = redactRestrictedValue(payload, allowed, state);
	return state.changed ? result : payload;
}

function redactProjectReferences(
	value: unknown,
	state: RedactionState,
): unknown {
	if (Array.isArray(value)) {
		const next: unknown[] = [];
		let localChanged = false;
		for (const entry of value) {
			if (
				isPlainRecord(entry) &&
				(isProjectCollection(entry.collection) ||
					isProjectCollection(entry.type))
			) {
				state.changed = true;
				localChanged = true;
				continue;
			}
			const redacted = redactProjectReferences(entry, state);
			if (redacted !== entry) localChanged = true;
			next.push(redacted);
		}
		return localChanged ? next : value;
	}
	if (!isPlainRecord(value)) return value;

	const output: Record<string, unknown> = {};
	let localChanged = false;
	for (const [key, entry] of Object.entries(value)) {
		if (UNSAFE_OBJECT_KEYS.has(key)) {
			localChanged = true;
			state.changed = true;
			continue;
		}
		if (CASE_PROJECT_REFERENCE_KEYS.has(key)) {
			localChanged = true;
			state.changed = true;
			continue;
		}
		const next = redactProjectReferences(entry, state);
		if (next !== entry) localChanged = true;
		output[key] = next;
	}
	return localChanged ? output : value;
}

/**
 * Native Case responses (detail, compare, revision and reference endpoints)
 * can expose linked Project ids/titles. Non-admin native responses must not
 * disclose those references; Admin retains the native relation picker.
 */
export function redactCaseProjectReferences(payload: unknown): unknown {
	const state: RedactionState = { changed: false };
	const result = redactProjectReferences(payload, state);
	return state.changed ? result : payload;
}

/**
 * Filter a native Project list response to Projects covered by explicit grants
 * and apply each grant's restricted-field allowlist independently.
 */
export function filterProjectListPayload(
	payload: unknown,
	grantsById: ReadonlyMap<string, ProjectAccessGrant>,
): unknown | null {
	if (
		!isPlainRecord(payload) ||
		payload.success !== true ||
		!isPlainRecord(payload.data) ||
		!Array.isArray(payload.data.items)
	) {
		return null;
	}

	const filteredItems: unknown[] = [];
	for (const item of payload.data.items) {
		if (!isPlainRecord(item) || typeof item.id !== "string") return null;
		const grant = grantsById.get(item.id);
		if (!grant) continue;
		filteredItems.push(
			redactProjectRestrictedFields(item, grant.restrictedFields),
		);
	}

	const data: Record<string, unknown> = {
		...payload.data,
		items: filteredItems,
	};
	if ("total" in data) data.total = filteredItems.length;
	// The native cursor reflects the unfiltered collection. Keeping it would
	// disclose that ungranted Projects exist beyond this page.
	delete data.nextCursor;
	return {
		...payload,
		data,
	};
}

function isProjectCollection(value: unknown): boolean {
	return (
		typeof value === "string" &&
		value.toLowerCase() === PROJECT_COLLECTION
	);
}

function filterCollectionRecords(
	items: readonly unknown[],
	field: "collection" | "slug",
): { items: unknown[]; removed: boolean } {
	const filtered: unknown[] = [];
	let removed = false;
	for (const item of items) {
		if (isPlainRecord(item) && isProjectCollection(item[field])) {
			removed = true;
			continue;
		}
		filtered.push(item);
	}
	return { items: filtered, removed };
}

/**
 * Non-admin dashboard, calendar and search views aggregate content across
 * collections. Native handlers do not apply Project grants there, so remove
 * Project rows and Project counts before any response leaves the host.
 */
export function filterProjectAggregatePayload(
	payload: unknown,
	surface: ProjectFilteredViewSurface,
): unknown | null {
	if (
		!isPlainRecord(payload) ||
		payload.success !== true ||
		!isPlainRecord(payload.data)
	) {
		return null;
	}
	const data = payload.data;

	if (surface === "dashboard") {
		const collections = Array.isArray(data.collections)
			? data.collections
			: null;
		const recentItems = Array.isArray(data.recentItems)
			? data.recentItems
			: null;
		if (!collections && !recentItems) return null;
		if (data.collections !== undefined && !collections) return null;
		if (data.recentItems !== undefined && !recentItems) return null;
		if (
			data.policyRejections !== undefined &&
			!Array.isArray(data.policyRejections)
		) {
			return null;
		}

		let changed = false;
		const nextData: Record<string, unknown> = { ...data };
		if (collections) {
			const filtered = filterCollectionRecords(collections, "slug");
			if (filtered.removed) {
				nextData.collections = filtered.items;
				changed = true;
			}
		}
		if (recentItems) {
			const filtered = filterCollectionRecords(recentItems, "collection");
			if (filtered.removed) {
				nextData.recentItems = filtered.items;
				changed = true;
			}
		}
		if (Array.isArray(data.policyRejections)) {
			const filtered = filterCollectionRecords(
				data.policyRejections,
				"collection",
			);
			const reportedCount =
				typeof data.policyRejectedScheduled === "number"
					? data.policyRejectedScheduled
					: undefined;
			if (
				filtered.removed ||
				(reportedCount !== undefined &&
					reportedCount !== filtered.items.length)
			) {
				nextData.policyRejections = filtered.items;
				if (reportedCount !== undefined) {
					nextData.policyRejectedScheduled = filtered.items.length;
				}
				changed = true;
			}
		} else if (
			typeof data.policyRejectedScheduled === "number" &&
			data.policyRejectedScheduled !== 0
		) {
			nextData.policyRejectedScheduled = 0;
			changed = true;
		}
		return changed ? { ...payload, data: nextData } : payload;
	}

	if (!Array.isArray(data.items)) return null;
	const filtered = filterCollectionRecords(data.items, "collection");
	if (!filtered.removed) return payload;
	const nextData: Record<string, unknown> = {
		...data,
		items: filtered.items,
	};
	// A cursor computed before filtering could reveal that hidden Project rows
	// existed beyond this page. Stop pagination rather than leak that count.
	delete nextData.nextCursor;
	return { ...payload, data: nextData };
}
