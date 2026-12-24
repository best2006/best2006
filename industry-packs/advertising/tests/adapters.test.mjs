import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { PROJECT_ROOT } from "./helpers.mjs";

const emdashLib = await import("../../../src/lib/emdash/index.ts");
const contentLib = await import("../../../src/lib/content/index.ts");
const mediaLib = await import("../../../src/lib/emdash/media-delivery.ts");
const queryLib = await import("../../../src/lib/emdash/query.ts");

const {
	PUBLIC_COLLECTIONS,
	CLAIM_GATED_COLLECTIONS,
	LOCALES,
	DEFAULT_LOCALE,
	LOCALE_DEFINITIONS,
	describeTranslationFallback,
	isLocale,
	isRtlLocale,
	localizedPath,
	localeFromPathname,
} = emdashLib;

test("public query contracts exclude internal projects at runtime and in source contracts", () => {
	assert.deepEqual(PUBLIC_COLLECTIONS, ["products", "cases", "solutions", "services", "knowledge", "posts", "pages"]);
	assert.equal(PUBLIC_COLLECTIONS.includes("projects"), false);
	assert.deepEqual(CLAIM_GATED_COLLECTIONS, ["products", "cases", "solutions", "services", "knowledge"]);
	assert.equal(queryLib.isPublicCollection("projects"), false);
	assert.throws(
		() => queryLib.assertPublicCollection("projects"),
		(error) => error instanceof queryLib.PublicQueryError && error.code === "COLLECTION_NOT_PUBLIC",
	);
	assert.throws(
		() => queryLib.buildPublicCollectionFilter({ collection: "projects", locale: "zh-cn", status: "published", limit: 12 }),
		(error) => error.code === "COLLECTION_NOT_PUBLIC",
	);

	// TypeScript contracts must not declare a public query type for Project.
	const contracts = readFileSync(resolve(PROJECT_ROOT, "src/lib/content/contracts.ts"), "utf8");
	const contentIndex = readFileSync(resolve(PROJECT_ROOT, "src/lib/content/index.ts"), "utf8");
	const publicCenterType = contracts.slice(contracts.indexOf("export type PublicCenterCollection"), contracts.indexOf("export interface ContentCenterTaxonomyRoute"));
	assert.equal(publicCenterType.includes("projects"), false);
	assert.equal(contentIndex.includes("internal-project"), false);
	assert.equal(contentIndex.includes("InternalProjectRecord"), false);

	// S-02: internal relation metadata IS intentionally exported from the content barrel
	// (minimal contract: metadata only, publicResolution "never"), but it is never publicly
	// resolvable, and the internal Project record module itself is never exported.
	assert.ok(contentIndex.includes("PROJECT_CASES_RELATION"));
	assert.ok(contentIndex.includes("ALL_RELATIONS"));
	assert.equal(contentLib.PROJECT_CASES_RELATION.slug, "project_cases");
	assert.equal(contentLib.PROJECT_CASES_RELATION.parentCollection, "projects");
	assert.equal(contentLib.PROJECT_CASES_RELATION.public, false);
	assert.equal(contentLib.PROJECT_CASES_RELATION.publicResolution, "never");
	assert.equal(contentLib.ALL_RELATIONS.find((relation) => relation.slug === "project_cases").public, false);
	assert.equal(contentLib.isPublicRelation("project_cases"), false);
	assert.throws(() => contentLib.assertPublicRelation("project_cases"), RangeError);
	const internalSource = readFileSync(resolve(PROJECT_ROOT, "src/lib/content/internal-project.ts"), "utf8");
	assert.ok(internalSource.includes("INTERNAL ONLY"));
	assert.ok(internalSource.includes("export interface InternalProjectRecord"));
	assert.ok(internalSource.includes("hiddenIsNotPermission: true"));
	assert.ok(internalSource.includes("previewTokenSufficient: false"));
});

test("buildPublicCollectionFilter forces published status and public claim approval with validated filters", () => {
	const filter = queryLib.buildPublicCollectionFilter({
		collection: "products",
		locale: "zh-cn",
		status: "published",
		limit: 12,
		where: { material: "aluminum", product_category: "letters", power_watt: { gte: "10", lte: "100" } },
		orderBy: { published_at: "desc" },
	});
	assert.equal(filter.type, "products");
	assert.equal(filter.status, "published");
	assert.equal(filter.limit, 12);
	assert.equal(filter.offset, undefined);
	assert.equal(filter.cursor, undefined);
	assert.equal(filter.locale, "zh-cn");
	assert.equal(filter.where.public_claim_status, "public_approved");
	assert.equal(filter.where.material, "aluminum");
	assert.equal(filter.where.product_category, "letters");
	assert.deepEqual(filter.where.power_watt, { gte: "10", lte: "100" });
	assert.deepEqual(filter.orderBy, { published_at: "desc" });

	// Caller cannot override the claim gate.
	const overridden = queryLib.buildPublicCollectionFilter({
		collection: "products",
		locale: "zh-cn",
		status: "published",
		limit: 12,
		where: { public_claim_status: "pending_verification" },
	});
	assert.equal(overridden.where.public_claim_status, "public_approved");

	// Non-claim-gated collections (pages/posts) do not gain the gate.
	const pagesFilter = queryLib.buildPublicCollectionFilter({
		collection: "pages",
		locale: "zh-cn",
		status: "published",
		limit: 5,
	});
	assert.equal(pagesFilter.where, undefined);

	// Limit is clamped to the public maximum.
	const clamped = queryLib.buildPublicCollectionFilter({ collection: "cases", locale: "en", status: "published", limit: 999 });
	assert.equal(clamped.limit, 48);

	// Cursor XOR offset pagination.
	const cursorFilter = queryLib.buildPublicCollectionFilter({
		collection: "knowledge",
		locale: "en",
		status: "published",
		limit: 10,
		cursor: "next-cursor",
	});
	assert.equal(cursorFilter.cursor, "next-cursor");
	assert.equal("offset" in cursorFilter, false);
	const offsetFilter = queryLib.buildPublicCollectionFilter({
		collection: "knowledge",
		locale: "en",
		status: "published",
		limit: 10,
		offset: 20,
	});
	assert.equal(offsetFilter.offset, 20);
	assert.equal("cursor" in offsetFilter, false);
	const expectCode = (fn, code) => assert.throws(fn, (error) => error instanceof queryLib.PublicQueryError && error.code === code);
	expectCode(
		() => queryLib.buildPublicCollectionFilter({ collection: "knowledge", locale: "en", status: "published", limit: 10, cursor: "a", offset: 5 }),
		"INVALID_PAGINATION",
	);
	expectCode(
		() => queryLib.buildPublicCollectionFilter({ collection: "knowledge", locale: "en", status: "published", limit: 10, offset: -1 }),
		"INVALID_PAGINATION",
	);
	expectCode(
		() => queryLib.buildPublicCollectionFilter({ collection: "products", locale: "zh-cn", status: "draft", limit: 10 }),
		"STATUS_NOT_PUBLIC",
	);
	expectCode(
		() => queryLib.buildPublicCollectionFilter({ collection: "products", locale: "zh-cn", status: "published", limit: 0 }),
		"INVALID_LIMIT",
	);
	expectCode(
		() => queryLib.buildPublicCollectionFilter({ collection: "products", locale: "de", status: "published", limit: 10 }),
		"LOCALE_NOT_SUPPORTED",
	);
	expectCode(
		() => queryLib.buildPublicCollectionFilter({ collection: "products", locale: "zh-cn", status: "published", limit: 10, where: { finish_options: "brushed" } }),
		"WHERE_KEY_NOT_PUBLIC",
	);
	expectCode(
		() => queryLib.buildPublicCollectionFilter({ collection: "products", locale: "zh-cn", status: "published", limit: 10, where: { certifications: "ce" } }),
		"WHERE_KEY_NOT_PUBLIC",
	);
	expectCode(
		() => queryLib.buildPublicCollectionFilter({ collection: "cases", locale: "zh-cn", status: "published", limit: 10, where: { project: "proj-1" } }),
		"WHERE_KEY_NOT_PUBLIC",
	);
	expectCode(
		() => queryLib.buildPublicCollectionFilter({ collection: "products", locale: "zh-cn", status: "published", limit: 10, where: { material: 3 } }),
		"INVALID_FILTER_VALUE",
	);
	expectCode(
		() => queryLib.buildPublicCollectionFilter({ collection: "products", locale: "zh-cn", status: "published", limit: 10, where: { power_watt: { gte: 10 } } }),
		"INVALID_FILTER_VALUE",
	);
	expectCode(
		() => queryLib.buildPublicCollectionFilter({ collection: "products", locale: "zh-cn", status: "published", limit: 10, orderBy: { internal_notes: "asc" } }),
		"ORDER_KEY_NOT_PUBLIC",
	);

	// Tag filters accept scalar arrays on public taxonomy keys.
	const tagFilter = queryLib.buildPublicCollectionFilter({
		collection: "cases",
		locale: "zh-cn",
		status: "published",
		limit: 12,
		where: { tag: ["outdoor", "custom"] },
	});
	assert.deepEqual(tagFilter.where.tag, ["outdoor", "custom"]);
});

test("B-02 range filters are allowed only on ordered numeric fields and fail closed before loader calls", async () => {
	// Positive: every declared numeric range field accepts string bounds unchanged.
	for (const rangeField of queryLib.PUBLIC_RANGE_WHERE_KEYS.products) {
		const filter = queryLib.buildPublicCollectionFilter({
			collection: "products",
			locale: "zh-cn",
			status: "published",
			limit: 12,
			where: { [rangeField]: { gte: "10", lt: "100" } },
		});
		assert.deepEqual(filter.where[rangeField], { gte: "10", lt: "100" });
		assert.equal(filter.where.public_claim_status, "public_approved");
	}

	// Negative: taxonomy, boolean, select/enum and non-numeric keys must throw, never reach the loader.
	const invalidRangeFilters = [
		{ label: "taxonomy tag", collection: "products", where: { tag: { gt: "a" } } },
		{ label: "taxonomy product_category", collection: "products", where: { product_category: { gte: "a" } } },
		{ label: "boolean customizable", collection: "products", where: { customizable: { gt: "true" } } },
		{ label: "select primary_module", collection: "products", where: { primary_module: { lt: "storefront" } } },
		{ label: "select material", collection: "products", where: { material: { gte: "a" } } },
		{ label: "select ip_rating", collection: "products", where: { ip_rating: { lte: "IP65" } } },
		{ label: "taxonomy case_category", collection: "cases", where: { case_category: { gt: "a" } } },
		{ label: "taxonomy knowledge_category", collection: "knowledge", where: { knowledge_category: { gte: "a" } } },
		{ label: "select article_type", collection: "knowledge", where: { article_type: { gt: "a" } } },
	];
	for (const { label, collection, where } of invalidRangeFilters) {
		const query = { collection, locale: "zh-cn", status: "published", limit: 12, where };
		assert.throws(
			() => queryLib.buildPublicCollectionFilter(query),
			(error) => error instanceof queryLib.PublicQueryError && error.code === "INVALID_FILTER_VALUE",
			`${label}: buildPublicCollectionFilter must throw INVALID_FILTER_VALUE`,
		);

		let loaderCalls = 0;
		const spyLoader = async () => {
			loaderCalls += 1;
			return { entries: [], cacheHint: { tags: [] } };
		};
		await assert.rejects(
			() => queryLib.executePublicQuery(query, spyLoader),
			(error) => error instanceof queryLib.PublicQueryError && error.code === "INVALID_FILTER_VALUE",
			`${label}: executePublicQuery must reject INVALID_FILTER_VALUE`,
		);
		assert.equal(loaderCalls, 0, `${label}: underlying loader must not be called for an invalid range filter`);
	}

	// Non-indexed/audit datetime fields are not public filter keys and cannot use ranges either.
	await assert.rejects(
		() =>
			queryLib.executePublicQuery(
				{ collection: "cases", locale: "zh-cn", status: "published", limit: 12, where: { verified_at: { gte: "2026-01-01" } } },
				async () => {
					throw new Error("loader must not be called");
				},
			),
		(error) => error instanceof queryLib.PublicQueryError && error.code === "WHERE_KEY_NOT_PUBLIC",
	);

	// Existing range bound/value validation is unchanged (string bounds only, non-empty, gt/gte/lt/lte only).
	const badRangeBounds = [{}, { gte: 10 }, { gte: "" }, { between: "1" }, { gte: "1", nope: "2" }];
	for (const badRange of badRangeBounds) {
		assert.throws(
			() =>
				queryLib.buildPublicCollectionFilter({
					collection: "products",
					locale: "zh-cn",
					status: "published",
					limit: 12,
					where: { power_watt: badRange },
				}),
			(error) => error instanceof queryLib.PublicQueryError && error.code === "INVALID_FILTER_VALUE",
			`bad range ${JSON.stringify(badRange)} must be rejected`,
		);
	}

	// Positive end-to-end through executePublicQuery with a spy loader: valid numeric range is passed through.
	let receivedFilter = null;
	const captureLoader = async (_type, filter) => {
		receivedFilter = filter;
		return { entries: [], cacheHint: { tags: [] }, hasMore: false };
	};
	await queryLib.executePublicQuery(
		{
			collection: "products",
			locale: "zh-cn",
			status: "published",
			limit: 12,
			where: { power_watt: { gte: "10", lte: "100" } },
		},
		captureLoader,
	);
	assert.deepEqual(receivedFilter.where.power_watt, { gte: "10", lte: "100" });
	assert.equal(receivedFilter.where.public_claim_status, "public_approved");
	assert.equal(receivedFilter.status, "published");
});

test("B-02-R1 public_claim_status range is rejected before loader and non-claim collections reject the key", async () => {
	const claimGated = ["products", "cases", "solutions", "services", "knowledge"];
	const nonClaim = ["pages", "posts"];

	// Range object on the claim key: claim-gated collections must throw
	// INVALID_FILTER_VALUE before any loader call.
	for (const collection of claimGated) {
		const query = { collection, locale: "zh-cn", status: "published", limit: 12, where: { public_claim_status: { gt: "a" } } };
		assert.throws(
			() => queryLib.buildPublicCollectionFilter(query),
			(error) => error instanceof queryLib.PublicQueryError && error.code === "INVALID_FILTER_VALUE",
			`${collection}: public_claim_status range must throw INVALID_FILTER_VALUE`,
		);
		let loaderCalls = 0;
		await assert.rejects(
			() => queryLib.executePublicQuery(query, async () => {
				loaderCalls += 1;
				return { entries: [], cacheHint: { tags: [] } };
			}),
			(error) => error instanceof queryLib.PublicQueryError && error.code === "INVALID_FILTER_VALUE",
			`${collection}: executePublicQuery must reject public_claim_status range`,
		);
		assert.equal(loaderCalls, 0, `${collection}: loader must not be called for public_claim_status range`);
	}

	// Non-claim-gated collections do not expose the key at all: reject as
	// WHERE_KEY_NOT_PUBLIC before any loader call.
	for (const collection of nonClaim) {
		const query = { collection, locale: "zh-cn", status: "published", limit: 12, where: { public_claim_status: { gt: "a" } } };
		assert.throws(
			() => queryLib.buildPublicCollectionFilter(query),
			(error) => error instanceof queryLib.PublicQueryError && error.code === "WHERE_KEY_NOT_PUBLIC",
			`${collection}: public_claim_status must be a non-public key`,
		);
		let loaderCalls = 0;
		await assert.rejects(
			() => queryLib.executePublicQuery(query, async () => {
				loaderCalls += 1;
				return { entries: [], cacheHint: { tags: [] } };
			}),
			(error) => error instanceof queryLib.PublicQueryError && error.code === "WHERE_KEY_NOT_PUBLIC",
			`${collection}: executePublicQuery must reject public_claim_status`,
		);
		assert.equal(loaderCalls, 0, `${collection}: loader must not be called for public_claim_status`);
	}

	// Other malformed claim-key values still fail closed.
	for (const collection of claimGated) {
		for (const badValue of [42, true, { foo: "bar" }, []]) {
			assert.throws(
				() => queryLib.buildPublicCollectionFilter({
					collection,
					locale: "zh-cn",
					status: "published",
					limit: 12,
					where: { public_claim_status: badValue },
				}),
				(error) => error instanceof queryLib.PublicQueryError && error.code === "INVALID_FILTER_VALUE",
				`${collection}: public_claim_status ${JSON.stringify(badValue)} must be rejected`,
			);
		}
	}

	// Legal scalar/array input is still accepted but forced to public_approved;
	// the caller cannot widen the gate to pending_verification/prohibited.
	for (const collection of claimGated) {
		for (const requested of ["prohibited", "pending_verification", ["pending_verification"], ["prohibited", "public_approved"]]) {
			const filter = queryLib.buildPublicCollectionFilter({
				collection,
				locale: "zh-cn",
				status: "published",
				limit: 12,
				where: { public_claim_status: requested },
			});
			assert.equal(filter.where.public_claim_status, "public_approved", `${collection}: claim key must be forced to public_approved`);
			let receivedFilter = null;
			await queryLib.executePublicQuery(
				{ collection, locale: "zh-cn", status: "published", limit: 12, where: { public_claim_status: requested } },
				async (_type, loaderFilter) => {
					receivedFilter = loaderFilter;
					return { entries: [], cacheHint: { tags: [] } };
				},
			);
			assert.equal(receivedFilter.where.public_claim_status, "public_approved");
		}
	}
	// pages/posts never accept the claim key even as a legal scalar/array value.
	for (const collection of nonClaim) {
		for (const value of ["public_approved", ["public_approved"]]) {
			assert.throws(
				() => queryLib.buildPublicCollectionFilter({
					collection,
					locale: "zh-cn",
					status: "published",
					limit: 12,
					where: { public_claim_status: value },
				}),
				(error) => error instanceof queryLib.PublicQueryError && error.code === "WHERE_KEY_NOT_PUBLIC",
			);
		}
	}
});

test("B-02 PUBLIC_RANGE_WHERE_KEYS is derived from indexed numeric/date fields in the actual schema", () => {
	const fragment = JSON.parse(readFileSync(resolve(PROJECT_ROOT, "industry-packs/advertising/seed.fragment.json"), "utf8"));
	const rangeTypes = new Set(["number", "integer", "datetime"]);
	const rangeEligibleByCollection = new Map(
		fragment.collections.map((collection) => [
			collection.slug,
			collection.fields
				.filter((field) => field.indexed === true && rangeTypes.has(field.type))
				.map((field) => field.slug),
		]),
	);
	for (const collection of Object.keys(queryLib.PUBLIC_RANGE_WHERE_KEYS)) {
		const expected = rangeEligibleByCollection.get(collection) ?? [];
		assert.deepEqual(
			[...queryLib.PUBLIC_RANGE_WHERE_KEYS[collection]],
			expected,
			`range keys for ${collection} must match indexed number/integer/datetime fields in the schema`,
		);
		for (const rangeKey of queryLib.PUBLIC_RANGE_WHERE_KEYS[collection]) {
			assert.ok(queryLib.publicWhereKeys(collection).includes(rangeKey), `${collection}.${rangeKey} must be a public where key`);
			assert.equal(queryLib.PUBLIC_TAXONOMY_WHERE_KEYS[collection].includes(rangeKey), false);
			assert.equal(queryLib.isPublicRangeKey(collection, rangeKey), true);
		}
	}
	assert.deepEqual(queryLib.PUBLIC_RANGE_WHERE_KEYS.products, [
		"power_watt",
		"width_min_mm",
		"width_max_mm",
		"height_min_mm",
		"height_max_mm",
		"thickness_mm",
		"warranty_months",
	]);
	// No taxonomy/boolean/select field is ever range-eligible.
	for (const collection of ["products", "cases", "solutions", "services", "knowledge", "posts", "pages"]) {
		for (const key of ["tag", "product_category", "case_category", "primary_module", "customizable", "material", "article_type"]) {
			assert.equal(queryLib.isPublicRangeKey(collection, key), false, `${collection}.${key} must not be range-eligible`);
		}
	}
});

test("S-01 executePublicQuery re-filters entries by explicit published status and claim approval", async () => {
	const visible = (id, data) => ({ id, data });

	// Claim-gated collection: only explicit published + public_approved survives.
	const productLoader = async () => ({
		entries: [
			visible("p-ok", { status: "published", public_claim_status: "public_approved" }),
			visible("p-pending", { status: "published", public_claim_status: "pending_verification" }),
			visible("p-prohibited", { status: "published", public_claim_status: "prohibited" }),
			visible("p-no-claim", { status: "published" }),
			visible("p-draft", { status: "draft", public_claim_status: "public_approved" }),
			visible("p-archived", { status: "archived", public_claim_status: "public_approved" }),
			visible("p-missing-status", { public_claim_status: "public_approved" }),
			visible("p-null-status", { status: null, public_claim_status: "public_approved" }),
		],
		cacheHint: { tags: ["products"] },
		nextCursor: "cursor-p",
		hasMore: true,
	});
	const productResult = await queryLib.executePublicQuery(
		{ collection: "products", locale: "zh-cn", status: "published", limit: 12 },
		productLoader,
	);
	assert.deepEqual(productResult.entries.map((entry) => entry.id), ["p-ok"]);
	assert.equal(productResult.nextCursor, "cursor-p");
	assert.equal(productResult.hasMore, true);

	// Non-claim-gated collection: status must still be explicitly "published".
	const pageLoader = async () => ({
		entries: [
			visible("page-ok", { status: "published" }),
			visible("page-draft", { status: "draft" }),
			visible("page-archived", { status: "archived" }),
			visible("page-missing-status", { title: "no status" }),
			visible("page-null-status", { status: null }),
		],
		cacheHint: { tags: ["pages"] },
	});
	const pageResult = await queryLib.executePublicQuery(
		{ collection: "pages", locale: "zh-cn", status: "published", limit: 12 },
		pageLoader,
	);
	assert.deepEqual(pageResult.entries.map((entry) => entry.id), ["page-ok"]);

	// Direct guard assertions: missing/draft/archived status is rejected for all public collections.
	for (const collection of PUBLIC_COLLECTIONS) {
		const claim = CLAIM_GATED_COLLECTIONS.includes(collection) ? { public_claim_status: "public_approved" } : {};
		assert.equal(queryLib.isPubliclyVisibleData(collection, { ...claim, status: "published" }), true, `${collection} published`);
		assert.equal(queryLib.isPubliclyVisibleData(collection, { ...claim }), false, `${collection} missing status`);
		assert.equal(queryLib.isPubliclyVisibleData(collection, { ...claim, status: undefined }), false, `${collection} undefined status`);
		assert.equal(queryLib.isPubliclyVisibleData(collection, { ...claim, status: null }), false, `${collection} null status`);
		assert.equal(queryLib.isPubliclyVisibleData(collection, { ...claim, status: "draft" }), false, `${collection} draft`);
		assert.equal(queryLib.isPubliclyVisibleData(collection, { ...claim, status: "archived" }), false, `${collection} archived`);
		assert.equal(queryLib.isPubliclyVisibleData(collection, { ...claim, status: "scheduled" }), false, `${collection} scheduled`);
		assert.equal(queryLib.isPubliclyVisibleData(collection, { ...claim, status: "review" }), false, `${collection} review`);
	}
});

test("public visibility guard and public relation allow-list reject drafts, unapproved claims and project_cases", async () => {
	assert.equal(queryLib.isPubliclyVisibleData("products", { status: "published", public_claim_status: "public_approved" }), true);
	assert.equal(queryLib.isPubliclyVisibleData("products", { status: "published", public_claim_status: "pending_verification" }), false);
	assert.equal(queryLib.isPubliclyVisibleData("products", { status: "published", public_claim_status: "prohibited" }), false);
	assert.equal(queryLib.isPubliclyVisibleData("products", { status: "draft", public_claim_status: "public_approved" }), false);
	assert.equal(queryLib.isPubliclyVisibleData("products", { public_claim_status: "public_approved" }), false);
	assert.equal(queryLib.isPubliclyVisibleData("products", { status: "archived", public_claim_status: "public_approved" }), false);
	assert.equal(queryLib.isPubliclyVisibleData("pages", { status: "published" }), true);
	assert.equal(queryLib.isPubliclyVisibleData("pages", {}), false);
	assert.equal(queryLib.isPubliclyVisibleData("posts", { status: "archived" }), false);

	await assert.rejects(
		() => queryLib.getPublicReferences("cases", "case-1", "project", "zh-cn"),
		(error) => error.code === "FIELD_NOT_PUBLIC",
	);
	await assert.rejects(
		() => queryLib.getPublicReferences("projects", "proj-1", "cases", "zh-cn"),
		(error) => error.code === "COLLECTION_NOT_PUBLIC",
	);
	await assert.rejects(
		() => queryLib.getPublicEntry("projects", "proj-1", "zh-cn"),
		(error) => error.code === "COLLECTION_NOT_PUBLIC",
	);
	assert.equal(queryLib.PUBLIC_RELATION_TARGETS.cases.project, undefined);
	assert.equal(queryLib.PUBLIC_RELATION_TARGETS.products.related_products, "products");
	assert.deepEqual(queryLib.PUBLIC_RELATION_TARGETS.solutions, {
		related_products: "products",
		related_cases: "cases",
		related_services: "services",
	});
});

test("MediaDelivery contract separates public CDN delivery from private evidence", () => {
	const publicInput = { media: { id: "med_public_1" }, visibility: "public", delivery: "global" };
	const config = { globalBaseUrl: "https://media.example.com/", chinaBaseUrl: "https://cn.example.com" };

	const approved = mediaLib.resolveMediaDelivery(publicInput, { publicApproved: true }, config);
	assert.equal(approved.deliverable, true);
	assert.equal(approved.audience, "public-cdn");
	assert.equal(approved.channel, "global");
	assert.equal(approved.cacheControl, "public");
	assert.equal(approved.usePublicCdn, true);
	assert.equal(approved.publicUrl, "https://media.example.com/med_public_1");
	assert.equal(approved.denyReason, null);

	const china = mediaLib.resolveMediaDelivery({ ...publicInput, delivery: "china" }, { publicApproved: true }, config);
	assert.equal(china.publicUrl, "https://cn.example.com/med_public_1");
	assert.equal(china.channel, "china");

	const unapproved = mediaLib.resolveMediaDelivery(publicInput, {}, config);
	assert.equal(unapproved.deliverable, false);
	assert.equal(unapproved.denyReason, "public-media-not-approved");
	assert.equal(unapproved.publicUrl, null);
	assert.equal(unapproved.usePublicCdn, false);

	const unconfigured = mediaLib.resolveMediaDelivery(publicInput, { publicApproved: true }, {});
	assert.equal(unconfigured.deliverable, false);
	assert.equal(unconfigured.denyReason, "public-cdn-not-configured");

	const privateInput = { media: { id: "evidence_contract_1" }, visibility: "private", delivery: "china" };
	const anonymous = mediaLib.resolveMediaDelivery(privateInput, {}, config);
	assert.equal(anonymous.deliverable, false);
	assert.equal(anonymous.audience, "denied");
	assert.equal(anonymous.usePublicCdn, false);
	assert.equal(anonymous.cacheControl, "no-store");
	assert.equal(anonymous.requiresServerAuthorization, true);
	assert.equal(anonymous.auditRequired, true);
	assert.equal(anonymous.publicUrl, null);
	assert.equal(anonymous.denyReason, "private-evidence-requires-server-auth");

	const authorizedButNoAudit = mediaLib.resolveMediaDelivery(privateInput, { serverAuthorized: true, publicApproved: true }, config);
	assert.equal(authorizedButNoAudit.deliverable, false);
	assert.equal(authorizedButNoAudit.publicUrl, null);

	const authorized = mediaLib.resolveMediaDelivery(privateInput, { serverAuthorized: true, auditRecorded: true, publicApproved: true }, config);
	assert.equal(authorized.deliverable, true);
	assert.equal(authorized.audience, "server-authorized-private");
	assert.equal(authorized.channel, null);
	assert.equal(authorized.usePublicCdn, false);
	assert.equal(authorized.cacheControl, "no-store");
	assert.equal(authorized.publicUrl, null);

	assert.throws(() => mediaLib.resolveMediaDelivery({ media: { id: "" }, visibility: "public", delivery: "global" }), TypeError);
});

test("locale helpers reflect five-locale input, unprefixed default and missing-translation annotations", () => {
	assert.deepEqual(LOCALES, ["zh-cn", "en", "es", "ru", "ar"]);
	assert.equal(DEFAULT_LOCALE, "zh-cn");
	assert.equal(isLocale("zh-cn"), true);
	assert.equal(isLocale("de"), false);
	assert.equal(isRtlLocale("ar"), true);
	assert.equal(isRtlLocale("zh-cn"), false);
	assert.equal(LOCALE_DEFINITIONS.length, 5);
	assert.equal(LOCALE_DEFINITIONS.find((item) => item.code === "zh-cn").routePrefix, "");
	assert.equal(localizedPath("zh-cn", "/products/"), "/products/");
	assert.equal(localizedPath("en", "/products/"), "/en/products/");
	assert.equal(localizedPath("ar", "/"), "/ar");
	assert.equal(localizedPath("zh-cn", "/"), "/");
	assert.deepEqual(localeFromPathname("/products/x"), { locale: "zh-cn", prefixLength: 0 });
	assert.deepEqual(localeFromPathname("/en/products/x"), { locale: "en", prefixLength: 3 });
	assert.deepEqual(localeFromPathname("/ar"), { locale: "ar", prefixLength: 3 });
	assert.deepEqual(localeFromPathname("/english"), { locale: "zh-cn", prefixLength: 0 });
	assert.deepEqual(describeTranslationFallback("en", undefined), { requested: "en", renderedLocale: "en", isFallback: false, translated: true });
	assert.deepEqual(describeTranslationFallback("en", "en"), { requested: "en", renderedLocale: "en", isFallback: false, translated: true });
	assert.deepEqual(describeTranslationFallback("ar", "zh-cn"), { requested: "ar", renderedLocale: "zh-cn", isFallback: true, translated: false });
});

test("content library normalizes legacy module keys, handles module states and evidence gates", () => {
	assert.deepEqual(contentLib.FORMAL_MODULE_IDS, [
		"storefront",
		"letters",
		"lightbox",
		"wayfinding",
		"facility",
		"printing",
		"landscape",
		"metal",
		"display",
		"site-pack",
	]);
	for (const legacy of ["outdoor-facility", "metal-facade", "digital-display"]) {
		assert.equal(contentLib.isFormalModuleId(legacy), false);
		assert.equal(contentLib.isLegacyModuleKey(legacy), true);
		assert.equal(contentLib.isFormalModuleId(contentLib.normalizeModuleKey(legacy)), true);
		assert.notEqual(contentLib.normalizeModuleKey(legacy), legacy);
		assert.equal(contentLib.resolveLegacyModuleKey(legacy).wasAlias, true);
	}
	assert.equal(contentLib.normalizeModuleKey("outdoor-facility"), "facility");
	assert.equal(contentLib.normalizeModuleKey("metal-facade"), "metal");
	assert.equal(contentLib.normalizeModuleKey("digital-display"), "display");
	assert.equal(contentLib.normalizeModuleKey("unknown-module"), null);
	assert.equal(contentLib.resolveLegacyModuleKey("unknown-module").ok, false);
	assert.equal(contentLib.resolveLegacyModuleKey("storefront").wasAlias, false);

	const coreModule = { type: "core", offBehavior: "hide-entry-preserve-data" };
	const conditionalModule = { type: "conditional", offBehavior: "hide-entry-preserve-data" };
	const enabledNotVerified = { supported: true, enabled: true, capabilityVerified: false, publicClaimAllowed: false };
	assert.equal(contentLib.isContentCenterVisible(coreModule, enabledNotVerified), true);
	assert.equal(contentLib.isContentCenterVisible(conditionalModule, enabledNotVerified), false);
	assert.equal(contentLib.isPublicClaimAllowed(coreModule, enabledNotVerified), false);
	const conditionalVisible = { supported: true, enabled: true, capabilityVerified: true, publicClaimAllowed: false };
	assert.equal(contentLib.isContentCenterVisible(conditionalModule, conditionalVisible), true);
	assert.equal(contentLib.isPublicClaimAllowed(conditionalModule, conditionalVisible), false);
	assert.equal(contentLib.isPublicClaimAllowed(conditionalModule, { ...conditionalVisible, publicClaimAllowed: true }), true);
	assert.equal(contentLib.isContentCenterVisible(coreModule, { supported: true, enabled: false, capabilityVerified: true, publicClaimAllowed: true }), false);

	// Relations: internal project_cases is never public.
	assert.equal(contentLib.isPublicRelation("project_cases"), false);
	assert.equal(contentLib.isPublicRelation("related_products"), true);
	assert.equal(contentLib.ALL_RELATIONS.length, 8);
	assert.equal(contentLib.PROJECT_CASES_RELATION.publicResolution, "never");
	assert.throws(() => contentLib.assertPublicRelation("project_cases"), RangeError);
	assert.doesNotThrow(() => contentLib.assertPublicRelation("solution_products"));

	// Evidence: only public_approved and complete records are publish-ready.
	const complete = {
		public_claim_status: "public_approved",
		evidence_refs: ["ev-1"],
		authorization_scope: "public web zh-cn/en",
		source_owner: "owner",
		reviewer: "reviewer",
		verified_at: "2026-01-01T00:00:00Z",
		expires_at: "2030-01-01T00:00:00Z",
		content_origin: "enterprise_authored",
	};
	const now = new Date("2026-06-01T00:00:00Z");
	assert.deepEqual(contentLib.evaluateCommonPublishReadiness(complete, now), []);
	const pending = contentLib.evaluateCommonPublishReadiness({ ...complete, public_claim_status: "pending_verification" }, now);
	assert.ok(pending.some((issue) => issue.ruleId === "common.public_claim_status"));
	const expired = contentLib.evaluateCommonPublishReadiness({ ...complete, expires_at: "2026-01-01T00:00:00Z" }, now);
	assert.ok(expired.some((issue) => issue.ruleId === "common.evidence_expiry"));
	const draftOrigin = contentLib.evaluateCommonPublishReadiness({ ...complete, content_origin: "ai_assisted_draft" }, now);
	assert.ok(draftOrigin.some((issue) => issue.ruleId === "common.origin"));
	assert.deepEqual(
		contentLib.evaluateCommonPublishReadiness({ ...complete, content_origin: "ai_assisted_draft", reviewerApprovalRecorded: true }, now),
		[],
	);
	assert.equal(contentLib.requiresHumanReviewBeforePublish("template_draft"), true);
	assert.equal(contentLib.requiresHumanReviewBeforePublish("demo_draft"), true);
	assert.equal(contentLib.requiresHumanReviewBeforePublish("enterprise_authored"), false);

	// Product image publish-time policy.
	assert.ok(contentLib.evaluateProductImagePublishPolicy({ mainImages: 0, detailImages: 1 }).some((issue) => issue.ruleId === "products.main_images"));
	assert.deepEqual(contentLib.evaluateProductImagePublishPolicy({ mainImages: 1, detailImages: 1 }), []);
	assert.deepEqual(contentLib.evaluateProductImagePublishPolicy({ mainImages: 4, detailImages: 10 }), []);
	assert.ok(contentLib.evaluateProductImagePublishPolicy({ mainImages: 5, detailImages: 1 }).length > 0);
	assert.ok(contentLib.evaluateProductImagePublishPolicy({ mainImages: 1, detailImages: 11 }).length > 0);
	assert.ok(contentLib.evaluateProductImagePublishPolicy({ mainImages: 1, detailImages: 0 }).some((issue) => issue.ruleId === "products.detail_images"));
	assert.deepEqual(contentLib.evaluateProductImagePublishPolicy({ mainImages: 1, detailImages: 0, detailExceptionApproved: true }), []);

	// Case source XOR.
	const independent = {
		linkedProjectCount: 0,
		linkedProjectValid: false,
		independentSourceApproved: true,
		independentSourcePolicyRef: "policy-1",
		independentSourceEvidenceRefs: ["ev-1"],
	};
	assert.deepEqual(contentLib.evaluateCaseSourceReadiness(independent), []);
	assert.ok(contentLib.evaluateCaseSourceReadiness({ ...independent, independentSourceEvidenceRefs: [] }).length > 0);
	assert.deepEqual(
		contentLib.evaluateCaseSourceReadiness({ linkedProjectCount: 1, linkedProjectValid: true, independentSourceApproved: false }),
		[],
	);
	assert.ok(
		contentLib.evaluateCaseSourceReadiness({ linkedProjectCount: 1, linkedProjectValid: false, independentSourceApproved: false }).length > 0,
	);
	assert.ok(
		contentLib.evaluateCaseSourceReadiness({ linkedProjectCount: 2, linkedProjectValid: true, independentSourceApproved: false }).length > 0,
	);
	assert.ok(
		contentLib.evaluateCaseSourceReadiness({ linkedProjectCount: 0, linkedProjectValid: false, independentSourceApproved: false }).length > 0,
	);
});

test("B-01 case source readiness enforces strict XOR and rejects invalid linkedProjectCount", () => {
	const evaluate = contentLib.evaluateCaseSourceReadiness;
	const hasSourceXor = (issues) => issues.some((issue) => issue.ruleId === "cases.source_xor");

	const independentFull = {
		linkedProjectCount: 0,
		linkedProjectValid: false,
		independentSourceApproved: true,
		independentSourcePolicyRef: "policy-1",
		independentSourceEvidenceRefs: ["ev-1"],
	};

	// Positive: independent source only with zero Project links.
	assert.deepEqual(evaluate(independentFull), []);
	// Positive: exactly one valid linked Project, with no independent-source fields.
	assert.deepEqual(
		evaluate({
			linkedProjectCount: 1,
			linkedProjectValid: true,
			independentSourceApproved: false,
			independentSourcePolicyRef: null,
			independentSourceEvidenceRefs: [],
		}),
		[],
	);
	assert.deepEqual(evaluate({ linkedProjectCount: 1, linkedProjectValid: true, independentSourceApproved: false }), []);

	// Negative: one valid Project + complete independent source must fail (strict XOR).
	const dualSource = evaluate({ ...independentFull, linkedProjectCount: 1, linkedProjectValid: true });
	assert.ok(dualSource.length > 0, "dual source must return issues");
	assert.equal(hasSourceXor(dualSource), true, "dual source must report cases.source_xor");
	assert.ok(dualSource.every((issue) => issue.message.length > 0));

	// Negative: one valid Project + ANY single independent-source field must also fail.
	const singleIndependentMarkers = [
		{ label: "approval only", override: { independentSourceApproved: true, independentSourcePolicyRef: null, independentSourceEvidenceRefs: [] } },
		{ label: "policy ref only", override: { independentSourceApproved: false, independentSourcePolicyRef: "policy-1", independentSourceEvidenceRefs: [] } },
		{ label: "evidence only", override: { independentSourceApproved: false, independentSourcePolicyRef: null, independentSourceEvidenceRefs: ["ev-1"] } },
		{ label: "approval + policy", override: { independentSourceApproved: true, independentSourcePolicyRef: "policy-1", independentSourceEvidenceRefs: [] } },
		{ label: "approval + evidence", override: { independentSourceApproved: true, independentSourcePolicyRef: null, independentSourceEvidenceRefs: ["ev-1"] } },
		{ label: "policy + evidence", override: { independentSourceApproved: false, independentSourcePolicyRef: "policy-1", independentSourceEvidenceRefs: ["ev-1"] } },
	];
	for (const { label, override } of singleIndependentMarkers) {
		const issues = evaluate({ linkedProjectCount: 1, linkedProjectValid: true, independentSourceApproved: false, ...override });
		assert.equal(hasSourceXor(issues), true, `1 valid Project + ${label} must report cases.source_xor`);
	}

	// Negative: invalid linkedProjectCount values fail closed even with a complete independent source.
	for (const badCount of [Number.NaN, -1, -0.5, 1.5, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
		const issues = evaluate({ ...independentFull, linkedProjectCount: badCount });
		assert.ok(issues.length > 0, `linkedProjectCount ${String(badCount)} must fail`);
		assert.equal(hasSourceXor(issues), true, `linkedProjectCount ${String(badCount)} must report cases.source_xor`);
		assert.ok(
			issues.some((issue) => issue.message.includes("linkedProjectCount")),
			`linkedProjectCount ${String(badCount)} error must name linkedProjectCount`,
		);
		assert.ok(issues.some((issue) => issue.message.includes("non-negative integer")));
	}

	// Retained checks: >1 project links, invalid linked Project, and no source.
	const tooMany = evaluate({ linkedProjectCount: 2, linkedProjectValid: true, independentSourceApproved: false });
	assert.equal(hasSourceXor(tooMany), true);
	assert.ok(tooMany.some((issue) => issue.message.includes("at most one Project")));
	const invalidProject = evaluate({ linkedProjectCount: 1, linkedProjectValid: false, independentSourceApproved: false });
	assert.ok(invalidProject.some((issue) => issue.ruleId === "cases.linked_project"));
	assert.equal(hasSourceXor(invalidProject), false);
	const noSource = evaluate({ linkedProjectCount: 0, linkedProjectValid: false, independentSourceApproved: false });
	assert.equal(hasSourceXor(noSource), true);
	const incompleteIndependent = evaluate({ ...independentFull, independentSourceEvidenceRefs: [] });
	assert.equal(hasSourceXor(incompleteIndependent), true);
	// Zero Project links + partial independent source must not pass.
	assert.equal(hasSourceXor(evaluate({ ...independentFull, independentSourcePolicyRef: "  " })), true);
	// Invalid count also fails when a linked Project claims to be valid.
	assert.equal(hasSourceXor(evaluate({ linkedProjectCount: Number.NaN, linkedProjectValid: true, independentSourceApproved: false })), true);

	// B-01-R1: only literal `linkedProjectValid === true` may pass. Any non-true
	// runtime value (including truthy strings/numbers/objects) must report
	// cases.linked_project and must never return [].
	const invalidLinkedProjectValid = ["false", "true", 1, {}, [], 0, null, undefined, "yes", Number.NaN];
	for (const invalidValid of invalidLinkedProjectValid) {
		const issues = evaluate({
			linkedProjectCount: 1,
			linkedProjectValid: invalidValid,
			independentSourceApproved: false,
			independentSourcePolicyRef: null,
			independentSourceEvidenceRefs: [],
		});
		assert.ok(issues.length > 0, `linkedProjectValid ${JSON.stringify(invalidValid)} must not pass`);
		assert.ok(
			issues.some((issue) => issue.ruleId === "cases.linked_project"),
			`linkedProjectValid ${JSON.stringify(invalidValid)} must report cases.linked_project`,
		);
	}

	// B-01-R1: with a linked Project, malformed independent-source values are
	// treated as a declared claim and must report cases.source_xor, not be ignored.
	const baseLinkedProject = {
		linkedProjectCount: 1,
		linkedProjectValid: true,
		independentSourceApproved: false,
		independentSourcePolicyRef: null,
		independentSourceEvidenceRefs: [],
	};
	const malformedApproved = ["true", "false", 1, 0, "", {}, [], "yes", Number.NaN];
	for (const approved of malformedApproved) {
		const issues = evaluate({ ...baseLinkedProject, independentSourceApproved: approved });
		assert.equal(hasSourceXor(issues), true, `linked Project + approved ${JSON.stringify(approved)} must report cases.source_xor`);
	}
	const malformedPolicyRef = [42, 0, {}, [], true, false, " ", "policy-1"];
	for (const policyRef of malformedPolicyRef) {
		const issues = evaluate({ ...baseLinkedProject, independentSourcePolicyRef: policyRef });
		assert.equal(hasSourceXor(issues), true, `linked Project + policyRef ${JSON.stringify(policyRef)} must report cases.source_xor`);
	}
	const malformedEvidenceRefs = ["ev-1", {}, 42, true, [null], ["ev-1"]];
	for (const evidenceRefs of malformedEvidenceRefs) {
		const issues = evaluate({ ...baseLinkedProject, independentSourceEvidenceRefs: evidenceRefs });
		assert.equal(hasSourceXor(issues), true, `linked Project + evidenceRefs ${JSON.stringify(evidenceRefs)} must report cases.source_xor`);
	}
	// Approved false/null/undefined, policyRef null/undefined/"", evidenceRefs
	// null/undefined/[] remain "not provided" and the legal Project branch passes.
	for (const approved of [false, null, undefined]) {
		for (const policyRef of [null, undefined, ""]) {
			for (const evidenceRefs of [null, undefined, []]) {
				assert.deepEqual(
					evaluate({
						linkedProjectCount: 1,
						linkedProjectValid: true,
						independentSourceApproved: approved,
						independentSourcePolicyRef: policyRef,
						independentSourceEvidenceRefs: evidenceRefs,
					}),
					[],
					`not-provided independent fields approved=${String(approved)} policyRef=${String(policyRef)} evidence=${JSON.stringify(evidenceRefs)} must pass`,
				);
			}
		}
	}
	// Independent-source legal branch still requires well-typed, complete input:
	// malformed values never qualify even when count is 0.
	const malformedIndependent = [
		{ ...independentFull, independentSourceApproved: "true" },
		{ ...independentFull, independentSourceApproved: 1 },
		{ ...independentFull, independentSourcePolicyRef: 42 },
		{ ...independentFull, independentSourcePolicyRef: {} },
		{ ...independentFull, independentSourceEvidenceRefs: "ev-1" },
		{ ...independentFull, independentSourceEvidenceRefs: {} },
	];
	for (const input of malformedIndependent) {
		assert.equal(hasSourceXor(evaluate(input)), true, `malformed independent source must fail: ${JSON.stringify(input)}`);
	}
});
