import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
	ALLOWED_IMPORT_ORIGINS,
	COLLECTION_ORDER,
	GOVERNED_PUBLIC_COLLECTIONS,
	IMPORT_LOCALE,
	OWNERSHIP_SCOPE_PREFIX,
	PILOT_SELECTION,
} from "./constants.mjs";
import { normalizePortableTextForCompare } from "./markdown.mjs";
import { validateDataset } from "./validate.mjs";

export const CONFLICT_NOT_OWNED = "CONFLICT_NOT_OWNED";

export const REFERENCE_FIELD_TARGET = Object.freeze({
	related_products: "products",
	related_cases: "cases",
	related_services: "services",
});

function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEmptyValue(value) {
	if (value === undefined || value === null) return true;
	if (typeof value === "string") return value.trim() === "";
	if (Array.isArray(value)) return value.length === 0;
	return false;
}

function collectMediaKeys(value, out) {
	if (Array.isArray(value)) {
		for (const item of value) collectMediaKeys(item, out);
		return;
	}
	if (!isRecord(value)) return;
	if (typeof value.$media === "string") {
		if (!out.includes(value.$media)) out.push(value.$media);
		return;
	}
	for (const child of Object.values(value)) collectMediaKeys(child, out);
}

/**
 * Select drafts (full set or the 1+1+1+1+1 pilot) and the media records they
 * reference. Selection is deterministic and purely local.
 */
export function selectDrafts(dataset, { pilot = false } = {}) {
	const drafts = {};
	const mediaKeys = [];
	const selectedKeySet = new Set();

	for (const collection of COLLECTION_ORDER) {
		const all = (dataset.drafts?.[collection] ?? []).filter((draft) => {
			if (!pilot) return true;
			const selection = PILOT_SELECTION[collection] ?? [];
			return selection.includes(draft.sourceId) || selection.includes(draft.slug);
		});
		drafts[collection] = all;
		for (const draft of all) {
			selectedKeySet.add(`${collection}:${draft.slug}`);
			collectMediaKeys(draft.data, mediaKeys);
		}
	}
	const media = dataset.media.filter((mediaRecord) => mediaKeys.includes(mediaRecord.key));
	return { pilot: Boolean(pilot), drafts, media, selectedKeySet };
}

/**
 * Ownership rule for an existing stable-key entry. Only untouched tool-owned
 * demo/AI drafts may be updated; everything else is CONFLICT_NOT_OWNED.
 */
export function evaluateOwnership(existing) {
	const reasons = [];
	if (!isRecord(existing)) {
		return { owned: false, conflictCode: CONFLICT_NOT_OWNED, reasons: ["missing-entry"] };
	}
	const data = isRecord(existing.data) ? existing.data : {};
	const status = existing.status;
	const liveRevisionId = existing.liveRevisionId ?? existing.live_revision_id ?? null;
	const publishedAt = existing.publishedAt ?? existing.published_at ?? null;
	const scheduledAt = existing.scheduledAt ?? existing.scheduled_at ?? null;
	const deletedAt = existing.deletedAt ?? existing.deleted_at ?? null;

	if (deletedAt || status === "trashed" || status === "deleted") reasons.push("trashed-or-deleted");
	if (status !== "draft") reasons.push(`status-${String(status)}`);
	if (liveRevisionId) reasons.push("live-revision-present");
	if (publishedAt) reasons.push("published-at-present");
	if (scheduledAt) reasons.push("scheduled-at-present");
	if (typeof data.content_origin !== "string" || !ALLOWED_IMPORT_ORIGINS.has(data.content_origin)) {
		reasons.push("origin-not-demo-or-ai");
	}
	if (data.public_claim_status !== "pending_verification") reasons.push("claim-status-not-pending");
	if (
		typeof data.authorization_scope !== "string" ||
		!data.authorization_scope.startsWith(OWNERSHIP_SCOPE_PREFIX)
	) {
		reasons.push("ownership-marker-missing");
	}
	if (!Array.isArray(data.evidence_refs) || data.evidence_refs.length !== 0) {
		reasons.push("evidence-refs-not-empty");
	}
	for (const field of ["source_owner", "reviewer", "verified_at", "expires_at"]) {
		if (!isEmptyValue(data[field])) reasons.push(`${field}-not-empty`);
	}
	return {
		owned: reasons.length === 0,
		...(reasons.length > 0 ? { conflictCode: CONFLICT_NOT_OWNED, reasons } : { reasons }),
	};
}

function sortMediaMatches(items) {
	return [...items].sort((left, right) => {
		const leftKey = `${left.id ?? ""}`;
		const rightKey = `${right.id ?? ""}`;
		return leftKey.localeCompare(rightKey);
	});
}

/** Plan media reuse/upload by content hash. Reuse never edits metadata. */
export function planMedia(mediaRecords, existingMediaItems) {
	const cmsChecked = Array.isArray(existingMediaItems);
	const byHash = new Map();
	for (const item of existingMediaItems ?? []) {
		if (!isRecord(item) || typeof item.contentHash !== "string" || !item.contentHash) continue;
		if (!byHash.has(item.contentHash)) byHash.set(item.contentHash, []);
		byHash.get(item.contentHash).push(item);
	}
	const actions = [];
	const stateByKey = new Map();
	for (const media of mediaRecords) {
		const matches = sortMediaMatches(byHash.get(media.contentHash) ?? []);
		if (matches.length > 0) {
			const existing = matches[0];
			const warnings = [];
			const metadataDiffers =
				(existing.alt ?? "") !== media.alt || (existing.caption ?? "") !== media.caption;
			if (metadataDiffers) {
				warnings.push({
					code: "MEDIA_METADATA_DIFFERS_NOT_MODIFIED",
					message: "existing media with the same hash is reused; its alt/caption is not modified",
				});
			}
			if (matches.length > 1) {
				warnings.push({
					code: "MEDIA_HASH_MULTIPLE_EXISTING",
					message: `${matches.length} existing media items share this hash; the first by id is reused`,
				});
			}
			actions.push({
				key: media.key,
				collection: media.collection,
				ownerSlug: media.ownerSlug,
				role: media.role,
				sourcePath: media.sourcePath,
				filename: media.filename,
				bytes: media.bytes,
				sha256: media.sha256,
				contentHash: media.contentHash,
				alt: media.alt,
				caption: media.caption,
				action: "reuse",
				cmsChecked,
				status: "planned",
				mediaId: existing.id,
				existingMediaId: existing.id,
				metadataDiffers,
				warnings,
			});
			stateByKey.set(media.key, {
				id: existing.id,
				url: existing.url ?? existing.src ?? null,
				width: existing.width ?? null,
				height: existing.height ?? null,
				filename: existing.filename ?? media.filename,
				mimeType: existing.mimeType ?? media.mimeType,
				alt: existing.alt ?? media.alt,
				caption: existing.caption ?? media.caption,
				reused: true,
			});
		} else {
			actions.push({
				key: media.key,
				collection: media.collection,
				ownerSlug: media.ownerSlug,
				role: media.role,
				sourcePath: media.sourcePath,
				filename: media.filename,
				bytes: media.bytes,
				sha256: media.sha256,
				contentHash: media.contentHash,
				alt: media.alt,
				caption: media.caption,
				action: "upload",
				cmsChecked,
				status: "planned",
				mediaId: null,
				existingMediaId: null,
				metadataDiffers: false,
				warnings: [],
			});
		}
	}
	return { actions, stateByKey };
}

function isSubsetEquivalent(desired, existing) {
	if (desired === undefined) return true;
	if (desired === null) return existing === null || existing === undefined || existing === "";
	if (typeof desired === "boolean") {
		// EmDash/SQLite may return boolean columns as 0/1.
		if (existing === desired) return true;
		if (desired === false && (existing === 0 || existing === "0")) return true;
		if (desired === true && (existing === 1 || existing === "1")) return true;
		return false;
	}
	if (typeof desired === "string") {
		if (desired === "") return existing === "" || existing === null || existing === undefined;
		return desired === existing;
	}
	if (typeof desired !== "object") return desired === existing;
	if (Array.isArray(desired)) {
		if (!Array.isArray(existing) || existing.length !== desired.length) return false;
		return desired.every((item, index) => isSubsetEquivalent(item, existing[index]));
	}
	if (!isRecord(existing)) return false;
	for (const key of Object.keys(desired)) {
		if (!isSubsetEquivalent(desired[key], existing[key])) return false;
	}
	return true;
}

function compareImagePlaceholder(desired, existing, mediaState) {
	const media = mediaState.get(desired.$media);
	if (!media || !media.id) return false;
	if (!isRecord(existing)) return false;
	if (existing.id !== media.id) return false;
	const desiredAlt = desired.alt ?? media.alt ?? "";
	const desiredCaption = desired.caption ?? media.caption ?? "";
	return (existing.alt ?? "") === desiredAlt && (existing.caption ?? "") === desiredCaption;
}

function compareRepeaterRows(desiredRows, existingRows, mediaState) {
	if (!Array.isArray(desiredRows)) return true;
	if (!Array.isArray(existingRows) || existingRows.length !== desiredRows.length) return false;
	for (let index = 0; index < desiredRows.length; index += 1) {
		const desired = desiredRows[index];
		const existing = existingRows[index];
		if (!isRecord(desired) || !isRecord(desired.image) || typeof desired.image.$media !== "string") {
			return isSubsetEquivalent(desired, existing);
		}
		const media = mediaState.get(desired.image.$media);
		if (!media || !media.id) return false;
		if (!isRecord(existing) || !isRecord(existing.image)) return false;
		if (existing.image.id !== media.id) return false;
		if ((existing.alt ?? "") !== (desired.alt ?? "")) return false;
		if ((existing.caption ?? "") !== (desired.caption ?? "")) return false;
	}
	return true;
}

/** Compare managed data fields only; returns list of changed field names. */
export function diffDraftData(draft, existingData, mediaState) {
	const changed = [];
	const data = isRecord(draft.data) ? draft.data : {};
	const existing = isRecord(existingData) ? existingData : {};
	for (const key of Object.keys(data)) {
		const desired = data[key];
		if (key === "body") {
			if (
				!isDeepStrictEqual(
					normalizePortableTextForCompare(desired),
					normalizePortableTextForCompare(existing[key]),
				)
			) {
				changed.push(key);
			}
			continue;
		}
		if (isRecord(desired) && typeof desired.$media === "string") {
			if (!compareImagePlaceholder(desired, existing[key], mediaState)) changed.push(key);
			continue;
		}
		if (key === "main_images" || key === "detail_images") {
			if (!compareRepeaterRows(desired, existing[key], mediaState)) changed.push(key);
			continue;
		}
		if (!isSubsetEquivalent(desired, existing[key])) changed.push(key);
	}
	return changed;
}

function uniqueSorted(list) {
	return [...new Set(list)].sort();
}

export function diffTaxonomies(draft, existingTaxonomiesByTaxonomy) {
	const changed = {};
	const desired = isRecord(draft.taxonomies) ? draft.taxonomies : {};
	for (const [taxonomy, slugs] of Object.entries(desired)) {
		const wanted = uniqueSorted(Array.isArray(slugs) ? slugs : []);
		const current = uniqueSorted(existingTaxonomiesByTaxonomy?.[taxonomy] ?? []);
		if (!isDeepStrictEqual(wanted, current)) changed[taxonomy] = wanted;
	}
	return changed;
}

export function buildReferencePlan(draft, selectedKeySet) {
	const desired = {};
	const omitted = [];
	const raw = isRecord(draft.references) ? draft.references : {};
	for (const [field, slugs] of Object.entries(raw)) {
		const targetCollection = REFERENCE_FIELD_TARGET[field];
		if (!targetCollection) continue;
		const keys = [];
		for (const slug of Array.isArray(slugs) ? slugs : []) {
			const key = `${targetCollection}:${slug}`;
			if (selectedKeySet.has(key)) {
				if (!keys.includes(key)) keys.push(key);
			} else {
				omitted.push({ field, target: key });
			}
		}
		desired[field] = keys;
	}
	return { desired, omitted };
}

function existingReferenceKeys(item, field, targetCollection) {
	const children = item?.references?.[field]?.children;
	if (!Array.isArray(children)) return [];
	return children.map((child) => {
		const collection = typeof child?.collection === "string" ? child.collection : targetCollection;
		return `${collection}:${child?.slug ?? ""}`;
	});
}

function existingReferenceIds(item, field) {
	const children = item?.references?.[field]?.children;
	if (!Array.isArray(children)) return [];
	return children.map((child) => child?.id).filter((id) => typeof id === "string");
}

export function diffReferences(draft, referencePlan, existingItem) {
	const changed = {};
	for (const [field, desiredKeys] of Object.entries(referencePlan.desired)) {
		if (desiredKeys.length === 0) continue;
		const targetCollection = REFERENCE_FIELD_TARGET[field];
		const existingKeys = existingReferenceKeys(existingItem, field, targetCollection);
		const wanted = uniqueSorted(desiredKeys);
		const current = uniqueSorted(existingKeys.filter(Boolean));
		if (!isDeepStrictEqual(wanted, current)) changed[field] = desiredKeys;
	}
	return changed;
}

export function resolveValue(value, mediaState) {
	if (Array.isArray(value)) return value.map((item) => resolveValue(item, mediaState));
	if (!isRecord(value)) return value;
	if (typeof value.$media === "string") {
		const media = mediaState.get(value.$media);
		if (!media || !media.id) {
			throw new Error(`Media reference '${value.$media}' has not been uploaded or resolved`);
		}
		return {
			id: media.id,
			...(media.url ? { src: media.url } : {}),
			alt: value.alt ?? media.alt ?? "",
			caption: value.caption ?? media.caption ?? "",
			...(media.width ? { width: media.width } : {}),
			...(media.height ? { height: media.height } : {}),
			...(media.filename ? { filename: media.filename } : {}),
			...(media.mimeType ? { mimeType: media.mimeType } : {}),
		};
	}
	const result = {};
	for (const [key, child] of Object.entries(value)) {
		const resolved = resolveValue(child, mediaState);
		if (resolved !== undefined) result[key] = resolved;
	}
	return result;
}

export function resolveDraftPayload(draft, mediaState) {
	return {
		collection: draft.collection,
		slug: draft.slug,
		locale: draft.locale,
		status: "draft",
		data: resolveValue(draft.data, mediaState),
		taxonomies: isRecord(draft.taxonomies) ? draft.taxonomies : {},
	};
}

function sanitizeActionForInternal(action) {
	return action;
}

function indexCollectionBySlug(items) {
	const map = new Map();
	for (const item of items ?? []) {
		if (!isRecord(item)) continue;
		if (typeof item.slug === "string" && !map.has(item.slug)) map.set(item.slug, item);
	}
	return map;
}

async function readSnapshot(adapter, selection) {
	const collections = {};
	for (const collection of COLLECTION_ORDER) {
		if ((selection.drafts[collection] ?? []).length === 0) {
			collections[collection] = [];
			continue;
		}
		collections[collection] = await adapter.listCollection(collection, {
			locale: IMPORT_LOCALE,
			status: "all",
		});
	}
	const media = await adapter.listMedia();
	return { collections, media };
}

/**
 * Execute a dry-run (read-only) or apply (draft create/update + media upload)
 * against an adapter. When adapter is null, only local planning is produced.
 */
export async function executeImport({ dataset, pilot = false, adapter = null, mode = "dry-run" }) {
	const validation = validateDataset(dataset);
	const selected = selectDrafts(dataset, { pilot });
	const result = {
		mode,
		validation,
		selection: {
			pilot: selected.pilot,
			selectedKeys: [...selected.selectedKeySet],
			counts: Object.fromEntries(
				COLLECTION_ORDER.map((collection) => [collection, selected.drafts[collection].length]),
			),
			mediaCount: selected.media.length,
		},
		mediaActions: [],
		contentActions: [],
		referenceActions: [],
		applySummary: {
			applied: false,
			aborted: false,
			abortReason: null,
			created: 0,
			updated: 0,
			skipped: 0,
			conflicts: 0,
			errors: 0,
			mediaUploaded: 0,
			mediaReused: 0,
			referencesUpdated: 0,
		},
		cmsChecked: Boolean(adapter),
	};

	if (!validation.ok) {
		result.aborted = true;
		result.applySummary.aborted = true;
		result.applySummary.abortReason = "VALIDATION_ERROR";
		return { ...result, internal: { mediaState: new Map(), targetState: new Map(), existingItems: new Map() } };
	}

	let snapshot = null;
	if (adapter) snapshot = await readSnapshot(adapter, selected);

	const mediaPlan = planMedia(selected.media, snapshot?.media);
	result.mediaActions = mediaPlan.actions;
	const mediaState = mediaPlan.stateByKey;

	// Content plan (read-only reads only in dry-run; in apply this runs before
	// any write so a conflict aborts the whole run without partial writes).
	const existingByCollection = {};
	for (const collection of COLLECTION_ORDER) {
		existingByCollection[collection] = snapshot
			? indexCollectionBySlug(snapshot.collections[collection])
			: new Map();
	}

	const contentActions = [];
	const targetState = new Map();
	const existingFullByKey = new Map();
	const referencePlans = new Map();
	const skippedPilotReferences = [];

	for (const collection of COLLECTION_ORDER) {
		for (const draft of selected.drafts[collection]) {
			const stableKey = `${collection}:${draft.slug}`;
			const action = {
				collection,
				slug: draft.slug,
				locale: draft.locale,
				sourceId: draft.sourceId,
				title: draft.title,
				action: "create",
				cmsChecked: Boolean(adapter),
				conflictCode: null,
				conflictReasons: [],
				existingId: null,
				existingRev: null,
				changes: { data: [], taxonomies: [], references: [] },
				warnings: [],
			};
			if (collection === "solutions") {
				const referencePlan = buildReferencePlan(draft, selected.selectedKeySet);
				referencePlans.set(stableKey, referencePlan);
				for (const omitted of referencePlan.omitted) {
					action.warnings.push({
						code: "REFERENCE_TARGET_NOT_IN_SELECTION",
						message: `reference ${omitted.field} -> ${omitted.target} is outside this selection and was not written`,
					});
				}
			}

			if (!adapter) {
				contentActions.push(action);
				continue;
			}

			const existingSummary = existingByCollection[collection].get(draft.slug) ?? null;
			if (!existingSummary) {
				contentActions.push(action);
				continue;
			}
			action.existingId = existingSummary.id ?? null;
			const ownership = evaluateOwnership(existingSummary);
			if (!ownership.owned) {
				action.action = "conflict";
				action.conflictCode = ownership.conflictCode ?? CONFLICT_NOT_OWNED;
				action.conflictReasons = ownership.reasons ?? [];
				contentActions.push(action);
				continue;
			}

			const full = await adapter.getEntry(collection, existingSummary.id);
			const item = full?.item ?? existingSummary;
			const rev = full?.rev ?? item._rev ?? null;
			action.existingRev = rev;
			existingFullByKey.set(stableKey, { item, rev });
			targetState.set(stableKey, { id: item.id ?? existingSummary.id, rev });

			const changedData = diffDraftData(draft, item.data, mediaState);
			const taxonomiesByTaxonomy = {};
			for (const taxonomy of Object.keys(draft.taxonomies ?? {})) {
				taxonomiesByTaxonomy[taxonomy] = await adapter.getEntryTaxonomies(
					collection,
					item.id ?? existingSummary.id,
					taxonomy,
				);
			}
			const changedTaxonomies = diffTaxonomies(draft, taxonomiesByTaxonomy);

			let changedReferences = {};
			if (collection === "solutions" && !selected.pilot) {
				const referencePlan = referencePlans.get(stableKey);
				changedReferences = diffReferences(draft, referencePlan, item);
			}

			action.changes = {
				data: changedData,
				taxonomies: Object.keys(changedTaxonomies),
				references: Object.keys(changedReferences),
			};
			action.changedTaxonomyValues = changedTaxonomies;
			action.changedReferences = changedReferences;
			action.action =
				changedData.length > 0 ||
				Object.keys(changedTaxonomies).length > 0 ||
				Object.keys(changedReferences).length > 0
					? "update"
					: "skip";
			contentActions.push(action);
		}
	}

	result.contentActions = contentActions;
	const conflictActions = contentActions.filter((action) => action.action === "conflict");
	const wouldChangeCount = contentActions.filter((action) => action.action !== "skip").length;

	if (mode !== "apply") {
		result.applySummary = {
			...result.applySummary,
			skipped: contentActions.filter((action) => action.action === "skip").length,
			conflicts: conflictActions.length,
			mediaReused: result.mediaActions.filter((action) => action.action === "reuse").length,
		};
		return {
			...result,
			internal: {
				mediaState,
				targetState,
				existingItems: existingFullByKey,
				wouldChangeCount,
			},
		};
	}

	if (!adapter) {
		result.applySummary = {
			...result.applySummary,
			aborted: true,
			abortReason: "ADAPTER_REQUIRED",
		};
		return { ...result, internal: { mediaState, targetState, existingItems: existingFullByKey } };
	}

	if (conflictActions.length > 0) {
		result.applySummary = {
			...result.applySummary,
			aborted: true,
			abortReason: "CONFLICT_NOT_OWNED",
			conflicts: conflictActions.length,
			skipped: contentActions.filter((action) => action.action === "skip").length,
			mediaReused: result.mediaActions.filter((action) => action.action === "reuse").length,
		};
		return { ...result, internal: { mediaState, targetState, existingItems: existingFullByKey } };
	}

	// --- Apply writes start here -------------------------------------------
	result.applySummary.applied = true;

	// 1) Media uploads (reuse by hash; no metadata mutation of existing media).
	const uploadedByHash = new Map();
	for (const action of result.mediaActions) {
		if (action.action === "reuse") {
			result.applySummary.mediaReused += 1;
			action.status = "reused";
			continue;
		}
		const alreadyUploaded = uploadedByHash.get(action.contentHash);
		if (alreadyUploaded) {
			action.action = "reuse";
			action.mediaId = alreadyUploaded.id;
			action.status = "reused";
			action.warnings.push({
				code: "MEDIA_REUSED_WITHIN_BATCH",
				message: "same content hash was uploaded earlier in this batch; the new media item is reused",
			});
			mediaState.set(action.key, { ...alreadyUploaded, reused: true });
			result.applySummary.mediaReused += 1;
			continue;
		}
		const mediaRecord = selected.media.find((item) => item.key === action.key);
		if (!mediaRecord) {
			result.applySummary.errors += 1;
			action.status = "error";
			continue;
		}
		const absPath = path.join(dataset.sourceRoot, mediaRecord.sourcePath);
		const bytes = fs.readFileSync(absPath);
		const uploaded = await adapter.uploadMedia(mediaRecord, bytes);
		const state = {
			id: uploaded.id,
			url: uploaded.url ?? uploaded.src ?? null,
			width: uploaded.width ?? null,
			height: uploaded.height ?? null,
			filename: uploaded.filename ?? mediaRecord.filename,
			mimeType: uploaded.mimeType ?? mediaRecord.mimeType,
			alt: uploaded.alt ?? mediaRecord.alt,
			caption: uploaded.caption ?? mediaRecord.caption,
			reused: false,
		};
		mediaState.set(action.key, state);
		uploadedByHash.set(action.contentHash, state);
		action.mediaId = uploaded.id;
		action.status = "uploaded";
		result.applySummary.mediaUploaded += 1;
	}

	// 2) Content create/update in stable order.
	for (const action of contentActions) {
		const collection = action.collection;
		const draft = selected.drafts[collection].find((item) => item.slug === action.slug);
		const stableKey = `${collection}:${action.slug}`;
		if (action.action === "skip") {
			result.applySummary.skipped += 1;
			continue;
		}
		if (action.action === "conflict") continue;
		if (!draft) continue;
		const payload = resolveDraftPayload(draft, mediaState);
		if (action.action === "create") {
			const created = await adapter.createDraft({
				collection,
				slug: draft.slug,
				locale: draft.locale,
				data: payload.data,
				taxonomies: payload.taxonomies,
			});
			const rev = created.rev ?? null;
			targetState.set(stableKey, { id: created.id, rev });
			action.resultId = created.id;
			result.applySummary.created += 1;
			continue;
		}
		if (action.action === "update") {
			let rev = action.existingRev;
			const existingId = action.existingId;
			if ((action.changes.data ?? []).length > 0) {
				const updated = await adapter.updateDraft({
					collection,
					id: existingId,
					slug: draft.slug,
					locale: draft.locale,
					data: payload.data,
					rev,
					status: "draft",
				});
				if (updated?.rev) rev = updated.rev;
			}
			if ((action.changes.taxonomies ?? []).length > 0) {
				const taxonomiesToWrite = {};
				for (const taxonomy of action.changes.taxonomies) {
					taxonomiesToWrite[taxonomy] = payload.taxonomies[taxonomy];
				}
				const taxResult = await adapter.putTaxonomies({
					collection,
					id: existingId,
					taxonomies: taxonomiesToWrite,
					rev,
				});
				if (taxResult?.rev) rev = taxResult.rev;
			}
			targetState.set(stableKey, { id: existingId, rev });
			action.resultRev = rev;
			result.applySummary.updated += 1;
		}
	}

	// 3) References pass for solutions (existing relation fields only).
	for (const action of contentActions) {
		if (action.collection !== "solutions" || action.action === "conflict") continue;
		const draft = selected.drafts.solutions.find((item) => item.slug === action.slug);
		const stableKey = `solutions:${action.slug}`;
		const referencePlan = referencePlans.get(stableKey);
		if (!draft || !referencePlan) continue;
		const target = targetState.get(stableKey);
		if (!target?.id) continue;
		const existingFull = existingFullByKey.get(stableKey);
		const isNew = action.action === "create";
		if (!isNew && selected.pilot) {
			if (Object.keys(referencePlan.desired).some((field) => referencePlan.desired[field].length > 0)) {
				skippedPilotReferences.push(stableKey);
				action.warnings.push({
					code: "PILOT_REFERENCE_WRITE_SKIPPED",
					message: "pilot mode does not replace references on an existing solution entry",
				});
			}
			continue;
		}
		const referencesToWrite = {};
		for (const [field, targetKeys] of Object.entries(referencePlan.desired)) {
			const desiredIds = [];
			for (const key of targetKeys) {
				const resolved = targetState.get(key);
				if (resolved?.id) desiredIds.push(resolved.id);
			}
			if (desiredIds.length === 0) continue;
			const existingIds = isNew ? [] : existingReferenceIds(existingFull?.item, field);
			const wanted = uniqueSorted(desiredIds);
			const current = uniqueSorted(existingIds);
			if (!isDeepStrictEqual(wanted, current)) {
				referencesToWrite[field] = desiredIds;
			}
		}
		if (Object.keys(referencesToWrite).length === 0) continue;
		const refResult = await adapter.putReferences({
			collection: "solutions",
			id: target.id,
			references: referencesToWrite,
			rev: target.rev,
		});
		if (refResult?.rev) targetState.set(stableKey, { ...target, rev: refResult.rev });
		result.referenceActions.push({
			collection: "solutions",
			slug: action.slug,
			fields: Object.keys(referencesToWrite),
			counts: Object.fromEntries(
				Object.entries(referencesToWrite).map(([field, ids]) => [field, ids.length]),
			),
			status: "updated",
		});
		result.applySummary.referencesUpdated += 1;
	}
	if (skippedPilotReferences.length > 0) {
		result.referenceActions.push({
			collection: "solutions",
			status: "skipped_existing_in_pilot",
			slugs: skippedPilotReferences,
		});
	}

	return {
		...result,
		internal: {
			mediaState,
			targetState,
			existingItems: existingFullByKey,
			wouldChangeCount,
		},
	};
}

/** Strip internal, non-serializable state from an execution result. */
export function toReportableExecution(execution) {
	const stripAction = (action) => {
		const { changedTaxonomyValues, changedReferences, existingRev, ...rest } = action;
		return rest;
	};
	return {
		mode: execution.mode,
		cmsChecked: execution.cmsChecked,
		selection: execution.selection,
		mediaActions: execution.mediaActions,
		contentActions: execution.contentActions.map(stripAction),
		referenceActions: execution.referenceActions,
		applySummary: execution.applySummary,
	};
}

export { sanitizeActionForInternal };
