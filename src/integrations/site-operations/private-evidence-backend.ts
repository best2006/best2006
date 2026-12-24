import { PluginStorageRepository } from "emdash";
import { getDb } from "emdash/runtime";

import {
	ADVERTISING_GOVERNANCE_PLUGIN_ID,
	privateEvidenceStorageKey,
	type PrivateEvidenceBackend,
	type PrivateEvidenceReference,
} from "../../plugins/advertising-governance/index.ts";
import {
	PRIVATE_EVIDENCE_CHUNK_BYTES,
	PRIVATE_EVIDENCE_COLLECTION,
	PRIVATE_EVIDENCE_MAX_BYTES,
	PRIVATE_EVIDENCE_STORAGE_PREFIX,
} from "../../plugins/site-operations/constants.ts";
import { SiteOperationsError } from "../../plugins/site-operations/types.ts";
import type {
	PrivateEvidencePutInput,
	PrivateEvidencePutResult,
} from "../../plugins/site-operations/types.ts";

type HostDb = Awaited<ReturnType<typeof getDb>>;
type GetHostDb = () => Promise<HostDb> | HostDb;

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;
const CONTENT_TYPE_PATTERN =
	/^(?:image\/jpeg|image\/png|image\/webp|image\/gif|application\/pdf|application\/octet-stream|text\/plain)$/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const PRIVATE_EVIDENCE_INDEX_COLLECTION = "private_evidence_index";
const PRIVATE_EVIDENCE_INDEX_INDEXES = ["projectId", "mediaId"];

export interface PrivateEvidenceBlobChunk {
	readonly index: number;
	readonly base64: string;
	readonly byteLength: number;
	readonly sha256: string;
}

export interface PrivateEvidenceIndexRecord {
	readonly mediaId: string;
	readonly projectId: string;
	readonly storageKey: string;
	readonly contentType: string;
	readonly filename: string;
	readonly size: number;
	readonly sha256: string;
	readonly chunkCount: number;
	readonly createdAt: string;
}

function invalid(message: string): SiteOperationsError {
	return new SiteOperationsError("INVALID_REQUEST", 400, message);
}

function corrupt(): SiteOperationsError {
	return new SiteOperationsError(
		"PRIVATE_EVIDENCE_CORRUPT",
		503,
		"Private evidence could not be read safely",
	);
}

function repositories(db: HostDb) {
	return {
		blobs: new PluginStorageRepository<PrivateEvidenceBlobChunk>(
			db,
			ADVERTISING_GOVERNANCE_PLUGIN_ID,
			PRIVATE_EVIDENCE_COLLECTION,
			[],
		),
		index: new PluginStorageRepository<PrivateEvidenceIndexRecord>(
			db,
			ADVERTISING_GOVERNANCE_PLUGIN_ID,
			PRIVATE_EVIDENCE_INDEX_COLLECTION,
			[...PRIVATE_EVIDENCE_INDEX_INDEXES],
		),
	};
}

export function blobStorageKey(mediaId: string, index: number): string {
	return `blob:${encodeURIComponent(mediaId)}:${String(index).padStart(4, "0")}`;
}

function expectedStorageKey(projectId: string, mediaId: string): string {
	return `${PRIVATE_EVIDENCE_STORAGE_PREFIX}${projectId}/${mediaId}`;
}

function sanitizeFilename(candidate: string, mediaId: string): string {
	const base = candidate.trim().split(/[\\/]/).pop() ?? "";
	let cleaned = "";
	for (const character of base) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 32 || code === 127 || character === '"' || character === ";") continue;
		cleaned += character;
	}
	cleaned = cleaned.replace(/[^\w.\- ()]/g, "_").trim().slice(0, 160);
	return cleaned || `evidence-${mediaId}`;
}

function decodeBase64(value: string): Uint8Array {
	if (
		typeof value !== "string" ||
		value.length === 0 ||
		value.length % 4 !== 0 ||
		!BASE64_PATTERN.test(value)
	) {
		throw corrupt();
	}
	let binary: string;
	try {
		binary = atob(value);
	} catch {
		throw corrupt();
	}
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
	let binary = "";
	const step = 0x8000;
	for (let offset = 0; offset < bytes.length; offset += step) {
		binary += String.fromCharCode(
			...Array.from(bytes.subarray(offset, Math.min(bytes.length, offset + step))),
		);
	}
	return btoa(binary);
}

async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
	const copy = new Uint8Array(bytes.byteLength);
	copy.set(bytes);
	const digest = await crypto.subtle.digest("SHA-256", copy);
	let hex = "";
	for (const byte of new Uint8Array(digest)) {
		hex += byte.toString(16).padStart(2, "0");
	}
	return hex;
}

export interface PutPrivateEvidenceOptions {
	readonly now?: () => Date;
}

/**
 * Store private evidence bytes as chunked records in plugin storage under the
 * advertising-governance plugin id, then publish the existing
 * `private_evidence_index` reference last. Index writes are conditional so an
 * existing mediaId is never overwritten.
 */
export async function putPrivateEvidence(
	db: HostDb,
	input: PrivateEvidencePutInput,
	options: PutPrivateEvidenceOptions = {},
): Promise<PrivateEvidencePutResult> {
	if (!SAFE_ID_PATTERN.test(input.projectId)) {
		throw invalid("Invalid private evidence project id");
	}
	if (!SAFE_ID_PATTERN.test(input.mediaId)) {
		throw invalid("Invalid private evidence media id");
	}
	const contentType = input.contentType.trim().toLowerCase();
	if (!CONTENT_TYPE_PATTERN.test(contentType)) {
		throw invalid("Invalid private evidence content type");
	}
	const bytes = decodeBase64(input.bytesBase64);
	if (bytes.byteLength < 1) {
		throw invalid("Private evidence must not be empty");
	}
	if (bytes.byteLength > PRIVATE_EVIDENCE_MAX_BYTES) {
		throw new SiteOperationsError(
			"PRIVATE_EVIDENCE_TOO_LARGE",
			413,
			"Private evidence exceeds the 5 MiB limit",
		);
	}

	const { blobs, index } = repositories(db);
	const indexKey = privateEvidenceStorageKey(input.mediaId);
	const existing = await index.get(indexKey);
	if (existing) {
		throw new SiteOperationsError(
			"PRIVATE_EVIDENCE_CONFLICT",
			409,
			"Private evidence with this media id already exists",
		);
	}

	const storageKey = expectedStorageKey(input.projectId, input.mediaId);
	const sha256 = await sha256HexBytes(bytes);
	const chunkCount = Math.ceil(bytes.byteLength / PRIVATE_EVIDENCE_CHUNK_BYTES);
	const createdAt = (options.now?.() ?? new Date()).toISOString();
	const writtenKeys: string[] = [];

	try {
		for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
			const start = chunkIndex * PRIVATE_EVIDENCE_CHUNK_BYTES;
			const end = Math.min(bytes.byteLength, start + PRIVATE_EVIDENCE_CHUNK_BYTES);
			const chunkBytes = bytes.slice(start, end);
			const key = blobStorageKey(input.mediaId, chunkIndex);
			await blobs.put(key, {
				index: chunkIndex,
				base64: encodeBase64(chunkBytes),
				byteLength: chunkBytes.byteLength,
				sha256: await sha256HexBytes(chunkBytes),
			});
			writtenKeys.push(key);
		}

		const record: PrivateEvidenceIndexRecord = {
			mediaId: input.mediaId,
			projectId: input.projectId,
			storageKey,
			contentType,
			filename: sanitizeFilename(input.filename, input.mediaId),
			size: bytes.byteLength,
			sha256,
			chunkCount,
			createdAt,
		};
		const created = await index.compareAndSet(indexKey, null, record);
		if (!created.applied) {
			throw new SiteOperationsError(
				"PRIVATE_EVIDENCE_CONFLICT",
				409,
				"Private evidence with this media id already exists",
			);
		}
	} catch (error) {
		let indexExists = false;
		try {
			indexExists = Boolean(await index.get(indexKey));
		} catch {
			// If index state is unknown, keep chunks rather than risk deleting a
			// committed record's data.
			indexExists = true;
		}
		if (!indexExists) {
			for (const key of writtenKeys) {
				try {
					await blobs.delete(key);
				} catch {
					// Best-effort cleanup; the index was never published.
				}
			}
		}
		if (error instanceof SiteOperationsError) throw error;
		throw new SiteOperationsError(
			"PRIVATE_EVIDENCE_UNAVAILABLE",
			503,
			"Private evidence could not be stored",
		);
	}

	return {
		projectId: input.projectId,
		mediaId: input.mediaId,
		storageKey,
		size: bytes.byteLength,
		sha256,
		chunkCount,
	};
}

/**
 * Read private evidence for a validated reference. `null` means "not ours /
 * not found"; any missing or tampered blob data throws (fail closed).
 */
export async function readPrivateEvidence(
	db: HostDb,
	reference: PrivateEvidenceReference,
): Promise<{
	readonly bytes: Uint8Array;
	readonly contentType: string;
	readonly filename: string;
} | null> {
	if (!reference || typeof reference !== "object") return null;
	if (!SAFE_ID_PATTERN.test(reference.mediaId) || !SAFE_ID_PATTERN.test(reference.projectId)) {
		return null;
	}
	if (reference.storageKey !== expectedStorageKey(reference.projectId, reference.mediaId)) {
		return null;
	}
	const { blobs, index } = repositories(db);
	const record = await index.get(privateEvidenceStorageKey(reference.mediaId));
	if (!record) return null;
	if (
		record.mediaId !== reference.mediaId ||
		record.projectId !== reference.projectId ||
		record.storageKey !== reference.storageKey
	) {
		return null;
	}
	if (
		typeof record.size !== "number" ||
		!Number.isSafeInteger(record.size) ||
		record.size < 1 ||
		record.size > PRIVATE_EVIDENCE_MAX_BYTES ||
		typeof record.sha256 !== "string" ||
		!SHA256_HEX_PATTERN.test(record.sha256) ||
		typeof record.chunkCount !== "number" ||
		!Number.isSafeInteger(record.chunkCount) ||
		record.chunkCount !== Math.ceil(record.size / PRIVATE_EVIDENCE_CHUNK_BYTES) ||
		typeof record.contentType !== "string" ||
		!CONTENT_TYPE_PATTERN.test(record.contentType) ||
		typeof record.filename !== "string"
	) {
		throw corrupt();
	}

	const bytes = new Uint8Array(record.size);
	let offset = 0;
	for (let chunkIndex = 0; chunkIndex < record.chunkCount; chunkIndex += 1) {
		const chunk = await blobs.get(blobStorageKey(reference.mediaId, chunkIndex));
		if (
			!chunk ||
			chunk.index !== chunkIndex ||
			typeof chunk.base64 !== "string" ||
			typeof chunk.byteLength !== "number" ||
			typeof chunk.sha256 !== "string" ||
			!SHA256_HEX_PATTERN.test(chunk.sha256)
		) {
			throw corrupt();
		}
		const chunkBytes = decodeBase64(chunk.base64);
		const expectedLength = Math.min(
			PRIVATE_EVIDENCE_CHUNK_BYTES,
			record.size - chunkIndex * PRIVATE_EVIDENCE_CHUNK_BYTES,
		);
		if (chunkBytes.byteLength !== chunk.byteLength || chunkBytes.byteLength !== expectedLength) {
			throw corrupt();
		}
		if ((await sha256HexBytes(chunkBytes)) !== chunk.sha256) {
			throw corrupt();
		}
		bytes.set(chunkBytes, offset);
		offset += chunkBytes.byteLength;
	}
	if (offset !== record.size) throw corrupt();
	if ((await sha256HexBytes(bytes)) !== record.sha256) throw corrupt();

	return {
		bytes,
		contentType: record.contentType,
		filename: sanitizeFilename(record.filename, reference.mediaId),
	};
}

export interface D1PrivateEvidenceBackendDependencies {
	readonly getDb?: GetHostDb;
}

export function createD1PrivateEvidenceBackend(
	dependencies: D1PrivateEvidenceBackendDependencies = {},
): PrivateEvidenceBackend {
	const resolveDb: GetHostDb = dependencies.getDb ?? getDb;
	return {
		async read(reference) {
			const db = await resolveDb();
			return readPrivateEvidence(db, reference);
		},
	};
}
