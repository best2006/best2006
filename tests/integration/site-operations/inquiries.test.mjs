import assert from "node:assert/strict";
import test from "node:test";

import {
	DurableInquiryRateLimiter,
	DurableInquiryStore,
	InternalInquiryNotifier,
	createDurableInquiryDependencies,
	resolveAcceptedConsentVersions,
} from "../../../src/integrations/site-operations/inquiry-runtime.ts";
import {
	createInquiryService,
	toInquiryHttpResponse,
} from "../../../src/lib/content/inquiry/index.ts";
import {
	getInquiryDetail,
	listInquiries,
	parseListInquiriesInput,
	saveInquiryWithAudit,
	updateInquiryStatus,
} from "../../../src/plugins/site-operations/inquiries.ts";
import { SITE_CONFIG_KEY } from "../../../src/plugins/site-operations/constants.ts";
import {
	adminUser,
	createTestDatabase,
	fixedClock,
	inquiryPayload,
	inquiryRequest,
	publicSubjectDirectory,
	sequentialIds,
} from "./helpers.mjs";

async function createHarness(repository, options = {}) {
	const clock = options.clock ?? fixedClock();
	const subjectDirectory = publicSubjectDirectory(options.subject);
	const dependencies = await createDurableInquiryDependencies({
		repository,
		subjectDirectory,
		now: clock.now,
		createId: sequentialIds(options.idPrefix ?? "inq-test"),
		randomId: sequentialIds(options.auditPrefix ?? "aud-test"),
		...(options.rateLimitPolicy ? { rateLimitPolicy: options.rateLimitPolicy } : {}),
	});
	const service = createInquiryService(dependencies);
	return { clock, subjectDirectory, dependencies, service };
}

function collectionWrapper(collection, overrides = {}) {
	return {
		get: (...args) => collection.get(...args),
		getVersioned: (...args) => collection.getVersioned(...args),
		put: (...args) => collection.put(...args),
		delete: (...args) => collection.delete(...args),
		compareAndSet: (...args) => collection.compareAndSet(...args),
		compareAndDelete: (...args) => collection.compareAndDelete(...args),
		query: (...args) => collection.query(...args),
		count: (...args) => collection.count(...args),
		...overrides,
	};
}

function repositoryWith(repository, overrides = {}) {
	return { ...repository, ...overrides };
}

test("durable inquiry loop persists submission, audit, internal notification, and detail view", async () => {
	const database = await createTestDatabase();
	try {
		const harness = await createHarness(database.repository);
		const result = await harness.service.handle(inquiryRequest(), {
			clientId: "203.0.113.10",
		});
		assert.equal(result.status, 201);
		assert.equal(result.body.ok, true);
		const id = result.body.submissionId;
		assert.match(id, /^inq-test-\d+$/);

		const stored = await database.repository.inquiries.get(id);
		assert.ok(stored);
		assert.equal(stored.schemaVersion, 1);
		assert.equal(stored.status, "new");
		assert.equal(stored.revision, 2);
		assert.equal(stored.notificationStatus, "sent");
		assert.equal(stored.updatedAt, "2026-12-21T09:00:00.000Z");
		assert.equal(stored.consent.serverTimestamp, "2026-12-21T09:00:00.000Z");
		assert.equal(stored.subjectCollection, undefined);

		const detail = await getInquiryDetail(database.repository, id);
		assert.equal(detail.inquiry.id, id);
		assert.deepEqual(
			detail.audit.map((entry) => entry.action),
			["submitted", "notification_recorded"],
		);
		assert.equal(detail.audit[0].actorId, "public");
		assert.equal(detail.audit[0].toStatus, "new");
		assert.equal(detail.audit[1].auditId, `aud_ntf_${id}`);
		assert.equal(detail.notifications.length, 1);
		assert.equal(detail.notifications[0].notificationId, `ntf_${id}`);
		assert.equal(detail.notifications[0].channel, "internal");
		assert.equal(detail.notifications[0].target, "internal:admin-inbox");
		assert.equal(detail.notifications[0].status, "sent");
		assert.equal(detail.notifications[0].providerReference, `internal:${id}`);

		// No public response leaks delivery details or record contents.
		const serialized = JSON.stringify(result.body);
		assert.equal(serialized.includes("notification"), false);
		assert.equal(serialized.includes("Example Buyer"), false);
	} finally {
		await database.close();
	}
});

test("admin list supports status/type filters and deterministic cursor pagination", async () => {
	const database = await createTestDatabase();
	try {
		const harness = await createHarness(database.repository);
		const clients = ["203.0.113.21", "203.0.113.22", "203.0.113.23", "203.0.113.24"];
		const types = ["contact", "product", "contact", "service-invalid"]; // last replaced below
		types[3] = "project";
		for (let index = 0; index < 4; index += 1) {
			harness.clock.advance(1000);
			const payload =
				types[index] === "contact"
					? inquiryPayload({ message: `Contact message number ${index} for the team.` })
					: inquiryPayload({
							inquiryType: types[index],
							message: `Project or product message number ${index} for the team.`,
						});
			const request = new Request("https://example.test/api/inquiry", {
				method: "POST",
				headers: {
					Origin: "https://example.test",
					"Content-Type": "application/json",
					"Sec-Fetch-Site": "same-origin",
				},
				body: JSON.stringify(payload),
			});
			const result = await harness.service.handle(request, { clientId: clients[index] });
			assert.equal(result.status, 201, JSON.stringify(result.body));
		}

		const firstPage = await listInquiries(database.repository, { limit: 2 });
		assert.equal(firstPage.items.length, 2);
		assert.equal(firstPage.hasMore, true);
		assert.ok(firstPage.cursor);
		assert.equal(firstPage.items[0].createdAt > firstPage.items[1].createdAt, true);

		const secondPage = await listInquiries(database.repository, {
			limit: 2,
			cursor: firstPage.cursor,
		});
		assert.equal(secondPage.items.length, 2);
		assert.equal(secondPage.hasMore, false);
		const ids = new Set([...firstPage.items, ...secondPage.items].map((item) => item.id));
		assert.equal(ids.size, 4);

		const filtered = await listInquiries(database.repository, { inquiryType: "product" });
		assert.equal(filtered.items.length, 1);
		assert.equal(filtered.items[0].inquiryType, "product");

		const none = await listInquiries(database.repository, { status: "spam" });
		assert.equal(none.items.length, 0);

		assert.throws(() => parseListInquiriesInput({ limit: 0 }), (error) => error.code === "INVALID_REQUEST");
		assert.throws(
			() => parseListInquiriesInput({ status: "unknown" }),
			(error) => error.code === "INVALID_REQUEST" && error.status === 400,
		);
		assert.throws(
			() => parseListInquiriesInput({ extra: true }),
			(error) => error.code === "INVALID_REQUEST",
		);
	} finally {
		await database.close();
	}
});

test("admin status updates use optimistic revisions, audit transitions, and idempotent same-status no-ops", async () => {
	const database = await createTestDatabase();
	try {
		const harness = await createHarness(database.repository);
		const result = await harness.service.handle(inquiryRequest(), { clientId: "203.0.113.30" });
		const id = result.body.submissionId;
		const clock = fixedClock("2026-12-21T10:00:00.000Z");

		const updated = await updateInquiryStatus(
			database.repository,
			{
				inquiryId: id,
				status: "in_review",
				note: "Assigned to sales engineer",
				expectedRevision: 2,
				actor: adminUser(),
			},
			{ now: clock.now, randomId: sequentialIds("aud-status") },
		);
		assert.equal(updated.changed, true);
		assert.equal(updated.inquiry.status, "in_review");
		assert.equal(updated.inquiry.revision, 3);
		assert.equal(updated.inquiry.statusUpdatedBy, "admin-1");
		assert.equal(updated.inquiry.statusUpdatedAt, "2026-12-21T10:00:00.000Z");
		assert.equal(updated.audit.action, "status_changed");
		assert.equal(updated.audit.fromStatus, "new");
		assert.equal(updated.audit.toStatus, "in_review");
		assert.equal(updated.audit.note, "Assigned to sales engineer");
		assert.equal(updated.audit.actorRole, 50);

		await assert.rejects(
			() =>
				updateInquiryStatus(database.repository, {
					inquiryId: id,
					status: "closed",
					expectedRevision: 2,
					actor: adminUser(),
				}),
			(error) => error.code === "INQUIRY_CONFLICT" && error.status === 409,
		);

		const noop = await updateInquiryStatus(database.repository, {
			inquiryId: id,
			status: "in_review",
			expectedRevision: 3,
			actor: adminUser(),
			note: "ignored no-op note",
		});
		assert.equal(noop.changed, false);
		assert.equal(noop.audit, undefined);
		assert.equal(noop.inquiry.revision, 3);

		const detail = await getInquiryDetail(database.repository, id);
		assert.equal(
			detail.audit.filter((entry) => entry.action === "status_changed").length,
			1,
		);

		await assert.rejects(
			() =>
				updateInquiryStatus(database.repository, {
					inquiryId: id,
					status: "contacted",
					actor: { id: "", role: 50 },
				}),
			(error) => error.code === "FORBIDDEN" && error.status === 403,
		);
		await assert.rejects(
			() =>
				updateInquiryStatus(database.repository, {
					inquiryId: "inq-missing",
					status: "contacted",
					actor: adminUser(),
				}),
			(error) => error.code === "INQUIRY_NOT_FOUND" && error.status === 404,
		);
		await assert.rejects(
			() => getInquiryDetail(database.repository, "inq-missing"),
			(error) => error.code === "INQUIRY_NOT_FOUND" && error.status === 404,
		);
	} finally {
		await database.close();
	}
});

test("status audit failure rolls back the inquiry change, and rollback failure is reported explicitly", async () => {
	const database = await createTestDatabase();
	try {
		const harness = await createHarness(database.repository);
		const result = await harness.service.handle(inquiryRequest(), { clientId: "203.0.113.31" });
		const id = result.body.submissionId;

		const auditDown = repositoryWith(database.repository, {
			inquiryAudit: collectionWrapper(database.repository.inquiryAudit, {
				put: async () => {
					throw new Error("AUDIT_STORAGE_DOWN");
				},
			}),
		});
		await assert.rejects(
			() =>
				updateInquiryStatus(auditDown, {
					inquiryId: id,
					status: "contacted",
					expectedRevision: 2,
					actor: adminUser(),
				}),
			(error) =>
				error.code === "INQUIRY_AUDIT_UNAVAILABLE" &&
				error.status === 503 &&
				error.details?.rolledBack === true,
		);
		const afterRollback = await database.repository.inquiries.get(id);
		assert.equal(afterRollback.status, "new");
		assert.equal(afterRollback.revision, 2);

		let compareAttempts = 0;
		const auditDownAndRollbackFails = repositoryWith(database.repository, {
			inquiryAudit: collectionWrapper(database.repository.inquiryAudit, {
				put: async () => {
					throw new Error("AUDIT_STORAGE_DOWN");
				},
			}),
			inquiries: collectionWrapper(database.repository.inquiries, {
				compareAndSet: async (...args) => {
					compareAttempts += 1;
					if (compareAttempts >= 2) {
						throw new Error("INQUIRY_STORAGE_DOWN");
					}
					return database.repository.inquiries.compareAndSet(...args);
				},
			}),
		});
		await assert.rejects(
			() =>
				updateInquiryStatus(auditDownAndRollbackFails, {
					inquiryId: id,
					status: "contacted",
					expectedRevision: 2,
					actor: adminUser(),
				}),
			(error) =>
				error.code === "INQUIRY_ROLLBACK_FAILED" &&
				error.status === 503 &&
				error.details?.rolledBack === false,
		);
		assert.equal(compareAttempts, 2);
	} finally {
		await database.close();
	}
});

test("duplicate inquiry ids are rejected without overwriting the original record", async () => {
	const database = await createTestDatabase();
	try {
		const harness = await createHarness(database.repository, {
			idPrefix: "inq-dup",
		});
		const first = await harness.service.handle(inquiryRequest(), { clientId: "203.0.113.40" });
		assert.equal(first.status, 201);
		// Restart the id sequence so the next generated id collides with the stored one.
		const collidingHarness = await createHarness(database.repository, {
			idPrefix: "inq-dup",
		});
		const second = await collidingHarness.service.handle(
			inquiryRequest({ message: "A completely different second message payload for duplicate id." }),
			{ clientId: "203.0.113.41" },
		);
		assert.equal(second.status, 503);
		assert.deepEqual(second.body, { ok: false, error: { code: "SUBMISSION_FAILED" } });

		const stored = await database.repository.inquiries.get(first.body.submissionId);
		assert.equal(stored.message, inquiryPayload().message);
		const list = await listInquiries(database.repository);
		assert.equal(list.items.length, 1);

		const store = new DurableInquiryStore(database.repository);
		const createdAt = "2026-12-21T09:00:00.000Z";
		const record = {
			id: "inq-direct-1",
			createdAt,
			name: "Direct User",
			contact: "direct@example.test",
			inquiryType: "contact",
			message: "Direct save record for duplicate id verification.",
			consent: {
				policyVersion: "placeholder-policy-v1",
				accepted: true,
				clientTimestamp: createdAt,
				serverTimestamp: createdAt,
			},
			abusePrevention: { clientKeyHash: "hash", fingerprint: "fp" },
			notificationStatus: "pending",
		};
		await store.save(record);
		await assert.rejects(
			() => saveInquiryWithAudit(database.repository, record),
			(error) => error.code === "INQUIRY_DUPLICATE_ID" && error.status === 409,
		);
	} finally {
		await database.close();
	}
});

test("existing inquiry security guards remain intact: origin/CSRF, honeypot, field whitelist, consent version, subject verification", async () => {
	const database = await createTestDatabase();
	try {
		const harness = await createHarness(database.repository);
		const countInquiries = async () =>
			(await database.repository.inquiries.query({ limit: 100 })).items.length;

		const noOrigin = new Request("https://example.test/api/inquiry", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(inquiryPayload()),
		});
		const noOriginResult = await harness.service.handle(noOrigin, { clientId: "203.0.113.50" });
		assert.equal(noOriginResult.status, 403);
		assert.equal(noOriginResult.body.error.code, "CONSENT_OR_ORIGIN_REQUIRED");

		const badOrigin = await harness.service.handle(
			inquiryRequest({}, { Origin: "https://evil.example" }),
			{ clientId: "203.0.113.51" },
		);
		assert.equal(badOrigin.status, 403);

		const crossSite = await harness.service.handle(
			inquiryRequest({}, { "Sec-Fetch-Site": "cross-site" }),
			{ clientId: "203.0.113.52" },
		);
		assert.equal(crossSite.status, 403);

		const plainText = await harness.service.handle(
			inquiryRequest({}, { "Content-Type": "text/plain" }),
			{ clientId: "203.0.113.53" },
		);
		assert.equal(plainText.status, 403);

		const honeypot = await harness.service.handle(
			inquiryRequest({ website: "https://spam.example" }),
			{ clientId: "203.0.113.54" },
		);
		assert.equal(honeypot.status, 201);
		assert.equal(honeypot.body.ok, true);
		assert.equal(await countInquiries(), 0);

		const unknownField = await harness.service.handle(
			inquiryRequest({ unexpected: "value" }),
			{ clientId: "203.0.113.55" },
		);
		assert.equal(unknownField.status, 400);
		assert.deepEqual(unknownField.body.error.fields, { form: "invalid_payload" });

		const badConsent = await harness.service.handle(
			inquiryRequest({
				consent: {
					policyVersion: "unapproved-policy-v9",
					accepted: true,
					timestamp: "2026-12-21T08:00:00.000Z",
				},
			}),
			{ clientId: "203.0.113.56" },
		);
		assert.equal(badConsent.status, 400);
		assert.equal(badConsent.body.error.fields.consent, "policy_version");

		const consentMissing = await harness.service.handle(
			inquiryRequest({
				consent: {
					policyVersion: "placeholder-policy-v1",
					accepted: false,
					timestamp: "2026-12-21T08:00:00.000Z",
				},
			}),
			{ clientId: "203.0.113.57" },
		);
		assert.equal(consentMissing.status, 403);

		const productRequest = (subjectId, client) =>
			inquiryRequest(
				{
					inquiryType: "product",
					subjectRef: { collection: "products", id: subjectId },
				},
				{},
			);
		const missingSubject = await createHarness(database.repository, {
			subject: { status: "not_found" },
		});
		const notFound = await missingSubject.service.handle(
			productRequest("missing-product", "203.0.113.60"),
			{ clientId: "203.0.113.60" },
		);
		assert.equal(notFound.status, 400);
		assert.equal(notFound.body.error.fields.subjectRef, "invalid");

		const errorSubject = await createHarness(database.repository, {
			subject: { status: "error" },
		});
		const unavailable = await errorSubject.service.handle(
			productRequest("some-product", "203.0.113.61"),
			{ clientId: "203.0.113.61" },
		);
		assert.equal(unavailable.status, 503);
		assert.equal(unavailable.body.error.code, "SUBMISSION_FAILED");

		const publicSubject = await createHarness(database.repository, {
			subject: { status: "public" },
		});
		const accepted = await publicSubject.service.handle(
			productRequest("demo-product", "203.0.113.62"),
			{ clientId: "203.0.113.62" },
		);
		assert.equal(accepted.status, 201);
		assert.equal(publicSubject.subjectDirectory.calls.length, 1);
		assert.deepEqual(publicSubject.subjectDirectory.calls[0], {
			collection: "products",
			slug: "demo-product",
		});
		const stored = await database.repository.inquiries.get(accepted.body.submissionId);
		assert.deepEqual(stored.subjectRef, { collection: "products", id: "demo-product" });
		assert.equal(stored.subjectCollection, "products");
	} finally {
		await database.close();
	}
});

test("durable fixed-window rate limiter enforces per-client and global limits and survives restart", async () => {
	const database = await createTestDatabase();
	try {
		const clock = fixedClock("2026-12-21T12:00:00.000Z");
		const policy = { windowMs: 60_000, maxPerClient: 5, maxGlobal: 100 };
		const harness = await createHarness(database.repository, { clock, rateLimitPolicy: policy });
		for (let index = 0; index < 5; index += 1) {
			clock.advance(1000);
			const allowed = await harness.service.handle(
				inquiryRequest({ message: `Rate limit test message number ${index} for client.` }),
				{ clientId: "198.51.100.7" },
			);
			assert.equal(allowed.status, 201, JSON.stringify(allowed.body));
		}
		clock.advance(1000);
		const limited = await harness.service.handle(inquiryRequest(), {
			clientId: "198.51.100.7",
		});
		assert.equal(limited.status, 429);
		assert.equal(limited.body.error.code, "RATE_LIMITED");
		// Window started at 12:00:00, now is 12:00:06 → 54s remain.
		assert.equal(limited.headers["Retry-After"], "54");

		const otherClient = await harness.service.handle(inquiryRequest(), {
			clientId: "198.51.100.8",
		});
		assert.equal(otherClient.status, 201);

		// Restart: reopen the same SQLite file and confirm the bucket persists.
		await database.reopen();
		const afterRestart = await createHarness(database.repository, {
			clock,
			rateLimitPolicy: policy,
			idPrefix: "inq-test-restart",
		});
		const stillLimited = await afterRestart.service.handle(inquiryRequest(), {
			clientId: "198.51.100.7",
		});
		assert.equal(stillLimited.status, 429);
		const persisted = await database.repository.inquiries.query({ limit: 100 });
		assert.equal(persisted.items.length, 6);

		// Next fixed window allows the same client again and prunes expired keys.
		clock.advance(60_000);
		const nextWindow = await afterRestart.service.handle(inquiryRequest(), {
			clientId: "198.51.100.7",
		});
		assert.equal(nextWindow.status, 201);
		const buckets = await database.repository.rateLimits.query({ limit: 100 });
		const expired = buckets.items.filter(
			(entry) => entry.data.expiresAt <= Date.parse("2026-12-21T12:01:00.000Z"),
		);
		assert.equal(expired.length, 0);

		// Global limit across distinct clients.
		const globalClock = fixedClock("2026-12-21T13:00:00.000Z");
		const globalDatabase = await createTestDatabase();
		try {
			const globalHarness = await createHarness(globalDatabase.repository, {
				clock: globalClock,
				rateLimitPolicy: { windowMs: 60_000, maxPerClient: 5, maxGlobal: 2 },
			});
			const first = await globalHarness.service.handle(inquiryRequest(), {
				clientId: "198.51.100.21",
			});
			const second = await globalHarness.service.handle(inquiryRequest(), {
				clientId: "198.51.100.22",
			});
			const third = await globalHarness.service.handle(inquiryRequest(), {
				clientId: "198.51.100.23",
			});
			assert.equal(first.status, 201);
			assert.equal(second.status, 201);
			assert.equal(third.status, 429);
		} finally {
			await globalDatabase.close();
		}
	} finally {
		await database.close();
	}
});

test("rate limiter repository failure fails closed with 503 instead of allowing the submission", async () => {
	const database = await createTestDatabase();
	try {
		const failingRepository = repositoryWith(database.repository, {
			rateLimits: collectionWrapper(database.repository.rateLimits, {
				getVersioned: async () => {
					throw new Error("RATE_LIMIT_STORAGE_DOWN");
				},
			}),
		});
		const harness = await createHarness(failingRepository);
		const result = await harness.service.handle(inquiryRequest(), {
			clientId: "203.0.113.70",
		});
		assert.equal(result.status, 503);
		assert.deepEqual(result.body, { ok: false, error: { code: "SUBMISSION_FAILED" } });
		const stored = await database.repository.inquiries.query({ limit: 10 });
		assert.equal(stored.items.length, 0);

		const limiter = new DurableInquiryRateLimiter(failingRepository);
		await assert.rejects(() =>
			limiter.consume({ clientKeyHash: "hash", fingerprint: "fp", now: Date.now() }),
		);
	} finally {
		await database.close();
	}
});

test("submission storage or audit failure returns 503 and leaves no orphan inquiry", async () => {
	const database = await createTestDatabase();
	try {
		const auditDown = repositoryWith(database.repository, {
			inquiryAudit: collectionWrapper(database.repository.inquiryAudit, {
				put: async () => {
					throw new Error("AUDIT_DOWN");
				},
			}),
		});
		const harness = await createHarness(auditDown, { idPrefix: "inq-orphan" });
		const result = await harness.service.handle(inquiryRequest(), {
			clientId: "203.0.113.71",
		});
		assert.equal(result.status, 503);
		assert.equal(result.body.error.code, "SUBMISSION_FAILED");
		assert.equal(await database.repository.inquiries.get("inq-orphan-0001"), null);
	} finally {
		await database.close();
	}
});

test("notification failure is recorded as failed without leaking a sent claim", async () => {
	const database = await createTestDatabase();
	try {
		const notificationDown = repositoryWith(database.repository, {
			inquiryNotifications: collectionWrapper(database.repository.inquiryNotifications, {
				get: async () => {
					throw new Error("NOTIFICATION_STORAGE_DOWN");
				},
				put: async () => {
					throw new Error("NOTIFICATION_STORAGE_DOWN");
				},
			}),
		});
		const harness = await createHarness(notificationDown);
		const result = await harness.service.handle(inquiryRequest(), {
			clientId: "203.0.113.72",
		});
		assert.equal(result.status, 201);
		const stored = await database.repository.inquiries.get(result.body.submissionId);
		assert.equal(stored.notificationStatus, "failed");
		const due = await database.repository.inquiryNotifications.query({ limit: 10 });
		assert.equal(due.items.length, 0);

		const notifier = new InternalInquiryNotifier(database.repository);
		const delivered = await notifier.deliver({
			id: "inq-notifier-direct",
			createdAt: "2026-12-21T09:00:00.000Z",
			name: "Direct",
			contact: "direct@example.test",
			inquiryType: "contact",
			message: "direct notifier message",
			consent: {
				policyVersion: "placeholder-policy-v1",
				accepted: true,
				clientTimestamp: "2026-12-21T09:00:00.000Z",
				serverTimestamp: "2026-12-21T09:00:00.000Z",
			},
			abusePrevention: { clientKeyHash: "hash", fingerprint: "fp" },
			notificationStatus: "pending",
		});
		assert.equal(delivered.status, "sent");
		assert.equal(delivered.providerReference, "internal:inq-notifier-direct");
		const again = await notifier.deliver({
			id: "inq-notifier-direct",
			createdAt: "2026-12-21T09:00:00.000Z",
			name: "Direct",
			contact: "direct@example.test",
			inquiryType: "contact",
			message: "direct notifier message",
			consent: {
				policyVersion: "placeholder-policy-v1",
				accepted: true,
				clientTimestamp: "2026-12-21T09:00:00.000Z",
				serverTimestamp: "2026-12-21T09:00:00.000Z",
			},
			abusePrevention: { clientKeyHash: "hash", fingerprint: "fp" },
			notificationStatus: "pending",
		});
		assert.equal(again.status, "sent");
		const notifications = await database.repository.inquiryNotifications.query({ limit: 10 });
		assert.equal(notifications.items.length, 1);
	} finally {
		await database.close();
	}
});

test("accepted consent versions include brand policy plus verified site-config policy only", async () => {
	const database = await createTestDatabase();
	try {
		const initial = await resolveAcceptedConsentVersions(database.repository);
		assert.deepEqual(initial, ["placeholder-policy-v1"]);

		await database.repository.siteConfig.put(SITE_CONFIG_KEY, {
			schemaVersion: 1,
			status: "placeholder",
			source: {},
			brand: { status: "placeholder", name: "Commercial Theme" },
			modules: {},
			privacyPolicyVersion: "placeholder-config-v1",
			updatedAt: "2026-12-21T09:00:00.000Z",
			runId: "run-placeholder",
		});
		assert.deepEqual(await resolveAcceptedConsentVersions(database.repository), [
			"placeholder-policy-v1",
		]);

		await database.repository.siteConfig.put(SITE_CONFIG_KEY, {
			schemaVersion: 1,
			status: "verified",
			source: { brandStatus: "placeholder", enterpriseVerified: true },
			brand: { status: "verified", name: "Verified Enterprise" },
			modules: {},
			privacyPolicyVersion: "enterprise-policy-2026-12",
			verified: { at: "2026-12-21T09:00:00.000Z", by: "admin-1" },
			updatedAt: "2026-12-21T09:00:00.000Z",
			runId: "run-verified",
		});
		assert.deepEqual(await resolveAcceptedConsentVersions(database.repository), [
			"placeholder-policy-v1",
			"enterprise-policy-2026-12",
		]);

		const harness = await createHarness(database.repository);
		const accepted = await harness.service.handle(
			inquiryRequest({
				consent: {
					policyVersion: "enterprise-policy-2026-12",
					accepted: true,
					timestamp: "2026-12-21T08:00:00.000Z",
				},
			}),
			{ clientId: "203.0.113.80" },
		);
		assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
	} finally {
		await database.close();
	}
});

test("http response conversion preserves no-store security headers", async () => {
	const response = toInquiryHttpResponse({
		status: 503,
		body: { ok: false, error: { code: "SUBMISSION_FAILED" } },
	});
	assert.equal(response.status, 503);
	assert.match(response.headers.get("cache-control"), /no-store/);
	assert.equal(response.headers.get("x-content-type-options"), "nosniff");
});
