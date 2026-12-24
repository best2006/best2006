import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applySeed } from "emdash";
import { createDialect } from "emdash/db/sqlite";
import {
	createDirectMigrationExecutor,
	getCoreMigrationIdentity,
} from "emdash/migrations";
import { Kysely } from "kysely";

import { createSiteOperationsRepository } from "../../../src/integrations/site-operations/repository.ts";

export const PROJECT_ROOT = new URL("../../../", import.meta.url);

export const SEED = JSON.parse(
	readFileSync(new URL("../../../seed/seed.json", import.meta.url), "utf8"),
);

async function runMigrations(dbPath) {
	const identity = await getCoreMigrationIdentity();
	const executor = createDirectMigrationExecutor({
		target: {
			kind: "sqlite",
			label: "site-operations-test",
			fingerprint: identity.fingerprint,
		},
		createDialect: () => createDialect({ url: `file:${dbPath}` }),
	});
	const report = await executor.execute({
		action: "apply",
		i18n: null,
		artifact: {
			emdashVersion: identity.emdashVersion,
			migrationSetFingerprint: identity.fingerprint,
		},
	});
	if (report.pending.length > 0 || report.unknownApplied.length > 0) {
		throw new Error("Test database migrations did not fully apply");
	}
	await executor.dispose?.();
}

/**
 * Real file-backed SQLite database with the full EmDash core migration set and
 * the project seed schema applied. Tests reopen the same file to prove durable
 * persistence rather than in-memory state.
 */
export async function createTestDatabase() {
	const dir = mkdtempSync(join(tmpdir(), "site-ops-"));
	const dbPath = join(dir, "operations.sqlite");
	await runMigrations(dbPath);

	let db = new Kysely({ dialect: createDialect({ url: `file:${dbPath}` }) });
	await applySeed(db, SEED, { includeContent: false });
	let repository = createSiteOperationsRepository(db);
	let closed = false;

	return {
		dir,
		dbPath,
		get db() {
			return db;
		},
		get repository() {
			return repository;
		},
		async reopen() {
			if (!closed) {
				await db.destroy();
				closed = true;
			}
			db = new Kysely({ dialect: createDialect({ url: `file:${dbPath}` }) });
			repository = createSiteOperationsRepository(db);
			closed = false;
			return repository;
		},
		async close() {
			if (!closed) {
				try {
					await db.destroy();
				} catch {
					// Ignore close errors during cleanup.
				}
				closed = true;
			}
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

export function routeCtx({ input = {}, user, storage } = {}) {
	return {
		...(user !== undefined ? { user } : {}),
		input,
		storage: storage ?? {},
		request: new Request("http://localhost/_emdash/api/plugins/site-operations/test", {
			method: "POST",
		}),
		requestMeta: { ip: null, userAgent: null, referer: null, geo: null },
	};
}

export function adminUser() {
	return { id: "admin-1", role: 50 };
}

export function inquiryPayload(overrides = {}) {
	return {
		name: "Test User",
		contact: "test.user@example.test",
		company: "Example Buyer Co",
		inquiryType: "contact",
		message: "We would like to discuss a new enterprise website project next month.",
		consent: {
			policyVersion: "placeholder-policy-v1",
			accepted: true,
			timestamp: "2026-12-21T08:00:00.000Z",
		},
		...overrides,
	};
}

export function inquiryRequest(overrides = {}, headers = {}, url = "https://example.test/api/inquiry") {
	const init = {
		method: "POST",
		headers: {
			Origin: "https://example.test",
			"Content-Type": "application/json",
			"Sec-Fetch-Site": "same-origin",
			...headers,
		},
		body: JSON.stringify(inquiryPayload(overrides)),
	};
	return new Request(url, init);
}

export function publicSubjectDirectory(result = { status: "public" }) {
	return {
		calls: [],
		async verify(collection, slug) {
			this.calls.push({ collection, slug });
			return typeof result === "function" ? result(collection, slug) : result;
		},
	};
}

export function fixedClock(start = "2026-12-21T09:00:00.000Z") {
	let current = Date.parse(start);
	return {
		now: () => new Date(current),
		advance(ms) {
			current += ms;
		},
		set(iso) {
			current = Date.parse(iso);
		},
	};
}

export function sequentialIds(prefix = "req") {
	let index = 0;
	return () => {
		index += 1;
		return `${prefix}-${String(index).padStart(4, "0")}`;
	};
}

export function newRunId(prefix = "run") {
	return `${prefix}_${randomUUID().replace(/-/g, "")}`;
}
