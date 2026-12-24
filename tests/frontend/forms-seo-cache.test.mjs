import assert from "node:assert/strict";
import test from "node:test";
import { fileExists, readJson, readText } from "./helpers.mjs";
import {
	INQUIRY_ENDPOINT,
	PUBLIC_SUBJECT_COLLECTIONS,
	buildInquiryPayload,
	getClientFormMessages,
	mapInquiryResponse,
	mapNetworkFailure,
	sanitizeSubjectRef,
} from "../../src/components/forms/inquiry.ts";
import {
	SITE_SEO,
	getSafeDefaultRobots,
	getRobotsDirective,
	isAuditedCategory,
	isSitemapEligible,
} from "../../src/components/seo/seo-policy.ts";
import {
	absolutizeStructuredData,
	buildBreadcrumbJsonLd,
	buildStructuredData,
	serializeJsonLd,
} from "../../src/components/seo/structured-data.ts";
import { normalizePublicSubjectSlug } from "../../src/lib/content/inquiry/validation.ts";

test("inquiry contract uses only /api/inquiry, public slugs, consent snapshot, and documented response mapping", () => {
	const now = new Date("2026-12-18T10:00:00.000Z");
	const payload = buildInquiryPayload(
		{
			name: "  Ada  ",
			contact: "  ada@example.test  ",
			company: "   ",
			inquiryType: "product",
			subjectRef: { collection: "products", id: "door-sign" },
			message: "  Need dimensions  ",
			consentAccepted: true,
			policyVersion: "policy-test-v1",
			website: "",
		},
		now,
	);
	assert.deepEqual(payload, {
		name: "Ada",
		contact: "ada@example.test",
		inquiryType: "product",
		subjectRef: { collection: "products", id: "door-sign" },
		message: "Need dimensions",
		consent: {
			policyVersion: "policy-test-v1",
			accepted: true,
			timestamp: "2026-12-18T10:00:00.000Z",
		},
	});
	assert.equal(INQUIRY_ENDPOINT, "/api/inquiry");
	assert.deepEqual(
		sanitizeSubjectRef({ collection: "products", id: "snake_case_product" }),
		{ collection: "products", id: "snake_case_product" },
	);
	assert.equal(normalizePublicSubjectSlug("snake_case_product"), "snake_case_product");
	assert.equal(normalizePublicSubjectSlug("bad%2Fslug"), null);
	assert.equal(normalizePublicSubjectSlug("01ARZ3NDEKTSV4RRFFQ69G5FAV"), null);
	assert.deepEqual(PUBLIC_SUBJECT_COLLECTIONS, ["products", "cases", "solutions", "services"]);
	assert.equal(PUBLIC_SUBJECT_COLLECTIONS.includes("projects"), false);
	assert.equal(PUBLIC_SUBJECT_COLLECTIONS.includes("knowledge"), false);

	const withOptional = buildInquiryPayload(
		{
			name: "B",
			contact: "b@example.test",
			company: "Example",
			inquiryType: "contact",
			message: "Hello",
			consentAccepted: false,
			website: "filled-by-bot",
		},
		now,
	);
	assert.equal(withOptional.company, "Example");
	assert.equal(withOptional.website, "filled-by-bot");
	assert.equal(withOptional.consent.accepted, false);
	assert.equal(withOptional.consent.policyVersion.length > 0, true);
	assert.equal("subjectRef" in withOptional, false);

	for (const invalid of [
		{ collection: "projects", id: "project-1" },
		{ collection: "knowledge", id: "article-1" },
		{ collection: "products", id: "01UPPERCASEDATABASEULID" },
		{ collection: "products", id: "bad/slug" },
		{ collection: "products", id: "bad%2Fslug" },
		{ collection: "products", id: "bad slug" },
		{ collection: "products", id: "" },
	]) {
		assert.equal(sanitizeSubjectRef(invalid), null);
		assert.throws(
			() =>
				buildInquiryPayload({
					name: "A",
					contact: "a@example.test",
					inquiryType: "product",
					subjectRef: invalid,
					message: "Hi",
					consentAccepted: true,
				}),
			RangeError,
		);
	}

	const success = mapInquiryResponse(201, { ok: true, submissionId: "01SUBMISSION" });
	assert.deepEqual(success, { kind: "success", submissionId: "01SUBMISSION" });

	const validation = mapInquiryResponse(400, {
		ok: false,
		error: {
			code: "VALIDATION_ERROR",
			message: "secret-stack-token",
			fields: {
				name: "secret message",
				contact: "required",
				"subjectRef.id": "secret reference",
				"consent.accepted": "required",
				unexpected: "secret-field",
			},
		},
	});
	assert.equal(validation.kind, "error");
	assert.equal(validation.code, "VALIDATION_ERROR");
	assert.equal(validation.formErrorKey, "form.error.validation");
	assert.equal(validation.fieldErrors.name, "form.fieldError.name");
	assert.equal(validation.fieldErrors.contact, "form.fieldError.contact");
	assert.equal(validation.fieldErrors.subjectRef, "form.fieldError.subject");
	assert.equal(validation.fieldErrors.consent, "form.fieldError.consent");
	assert.equal("unexpected" in validation.fieldErrors, false);
	const validationJson = JSON.stringify(validation);
	assert.equal(validationJson.includes("secret"), false);

	assert.deepEqual(mapInquiryResponse(403, { ok: false, error: { code: "CONSENT_OR_ORIGIN_REQUIRED" } }), {
		kind: "error",
		code: "CONSENT_OR_ORIGIN_REQUIRED",
		formErrorKey: "form.error.consent",
		fieldErrors: { consent: "form.fieldError.consent" },
	});
	assert.deepEqual(mapInquiryResponse(429, { ok: false, error: { code: "RATE_LIMITED" } }), {
		kind: "error",
		code: "RATE_LIMITED",
		formErrorKey: "form.error.rate",
		fieldErrors: {},
	});
	const serverFailure = mapInquiryResponse(500, {
		ok: false,
		error: { code: "SUBMISSION_FAILED", message: "internal stack and secret" },
	});
	assert.equal(serverFailure.kind, "error");
	assert.equal(serverFailure.code, "SUBMISSION_FAILED");
	assert.equal(serverFailure.formErrorKey, "form.error.submission");
	assert.equal(JSON.stringify(serverFailure).includes("secret"), false);
	assert.equal(mapInquiryResponse(201, { ok: true }).kind, "error");
	assert.equal(mapInquiryResponse(500, null).code, "SUBMISSION_FAILED");
	assert.deepEqual(mapNetworkFailure(), {
		kind: "error",
		code: "NETWORK_ERROR",
		formErrorKey: "form.error.network",
		fieldErrors: {},
	});

	for (const locale of ["zh-cn", "en", "es", "ru", "ar"]) {
		const messages = getClientFormMessages(locale);
		assert.ok(messages.submitting.length > 0);
		assert.ok(messages.successTitle.length > 0);
		assert.ok(messages.successBody.includes("{submissionId}"));
		assert.ok(messages.errorTitle.length > 0);
		assert.ok(messages.fieldErrors.name.length > 0);
		assert.ok(messages.fieldErrors.subjectRef.length > 0);
	}
	assert.match(getClientFormMessages("en").successBody, /does not claim/i);
	assert.match(getClientFormMessages("zh-cn").successBody, /不会声称/);

	const formSource = readText("src/components/forms/InquiryForm.astro");
	assert.ok(formSource.includes("action={INQUIRY_ENDPOINT}"));
	assert.ok(formSource.includes("fetch(INQUIRY_ENDPOINT"));
	assert.equal(formSource.includes('"/api/'), false);
	assert.ok(formSource.includes('name="name"'));
	assert.ok(formSource.includes('name="contact"'));
	assert.ok(formSource.includes('name="company"'));
	assert.ok(formSource.includes('name="message"'));
	assert.ok(formSource.includes('name="consent"'));
	assert.ok(formSource.includes('name="website"'));
	assert.ok(formSource.includes('required'));
	assert.ok(formSource.includes('aria-required="true"'));
	assert.ok(formSource.includes('aria-live="polite"'));
	assert.ok(formSource.includes("data-error-for"));
	assert.ok(formSource.includes("data-form-status"));
	const inquirySource = readText("src/components/forms/inquiry.ts");
	assert.equal((inquirySource.match(/\/api\/[a-z-]+/g) ?? []).join(","), "/api/inquiry");
});

test("SEO policy sets search/tag/filter noindex, category noindex by default, and never fabricates rich-result claims", () => {
	assert.equal(isAuditedCategory("products", "signage"), false);
	assert.match(getRobotsDirective({ kind: "search" }), /^noindex/);
	assert.match(getRobotsDirective({ kind: "tag" }), /^noindex/);
	assert.match(getRobotsDirective({ kind: "filtered" }), /^noindex/);
	assert.match(getRobotsDirective({ kind: "notFound" }), /^noindex, nofollow/);
	assert.match(getRobotsDirective({ kind: "error" }), /^noindex, nofollow/);
	assert.match(getRobotsDirective({ kind: "category", centerId: "products", slug: "signage" }), /^noindex/);
	assert.match(getRobotsDirective({ kind: "list" }), /^index/);
	assert.match(getRobotsDirective({ kind: "detail" }), /^index/);

	const auditedConfig = {
		...SITE_SEO,
		indexing: {
			...SITE_SEO.indexing,
			auditedIndexableCategories: ["products:signage"],
		},
	};
	assert.equal(isAuditedCategory("products", "signage", auditedConfig), true);
	assert.match(
		getRobotsDirective({
			kind: "category",
			centerId: "products",
			slug: "signage",
			config: auditedConfig,
		}),
		/^index/,
	);
	// Tag and search stay noindex even if the site config tries to allow them.
	const permissiveTags = {
		...SITE_SEO,
		indexing: { ...SITE_SEO.indexing, tagArchivesIndexable: true, searchIndexable: true },
	};
	assert.match(getRobotsDirective({ kind: "tag", config: permissiveTags }), /^noindex/);
	assert.match(getRobotsDirective({ kind: "search", config: permissiveTags }), /^noindex/);

	const product = buildStructuredData({
		type: "product",
		url: "/products/demo/",
		name: "Demo",
		description: "Public description",
		image: "https://example.test/media/demo.jpg",
		category: "Signs",
		attributes: [{ label: "Material", value: "Aluminum" }],
	});
	assert.equal(product["@type"], "Product");
	assert.equal(product.offers, undefined);
	assert.equal(product.aggregateRating, undefined);
	assert.equal(product.review, undefined);
	assert.equal(product.price, undefined);
	assert.equal(JSON.stringify(product).includes("LocalBusiness"), false);
	assert.equal(Array.isArray(product.additionalProperty), true);

	const caseStudy = buildStructuredData({
		type: "case",
		url: "/cases/demo/",
		name: "Case",
		publishedAt: "2026-01-01T00:00:00.000Z",
	});
	assert.equal(caseStudy["@type"], "CreativeWork");
	assert.notEqual(caseStudy["@type"], "Product");
	assert.equal(caseStudy.offers, undefined);

	const solution = buildStructuredData({
		type: "solution",
		url: "/solutions/demo/",
		name: "Solution",
		problem: "Public problem",
	});
	assert.equal(solution["@type"], "CreativeWork");
	const service = buildStructuredData({
		type: "service",
		url: "/services/demo/",
		name: "Service",
		category: "Installation",
	});
	assert.equal(service["@type"], "Service");
	assert.equal(service.offers, undefined);
	const article = buildStructuredData({
		type: "knowledge",
		url: "/knowledge/demo/",
		name: "Article",
		authorName: "Real Author",
		publishedAt: "2026-01-01T00:00:00.000Z",
	});
	assert.equal(article["@type"], "Article");
	assert.equal(article.author.name, "Real Author");
	const anonymousArticle = buildStructuredData({
		type: "knowledge",
		url: "/knowledge/demo/",
		name: "Article",
	});
	assert.equal(anonymousArticle.author, undefined);

	for (const item of [product, caseStudy, solution, service, article]) {
		const json = JSON.stringify(item);
		assert.equal(json.includes("LocalBusiness"), false);
		assert.equal(json.includes("aggregateRating"), false);
		assert.equal(json.includes("offers"), false);
		assert.equal(json.includes("review"), false);
		assert.equal(json.includes("price"), false);
	}

	const collection = buildStructuredData({
		type: "collection",
		url: "/products/",
		name: "Products",
		items: [{ name: "One", url: "/products/one/" }],
	});
	assert.equal(collection["@type"], "CollectionPage");
	assert.equal(collection.mainEntity["@type"], "ItemList");
	assert.equal(buildStructuredData({ type: "contact", url: "/contact/", name: "Contact" })["@type"], "ContactPage");
	assert.equal(buildStructuredData({ type: "privacy", url: "/privacy/", name: "Privacy" })["@type"], "WebPage");

	const breadcrumb = buildBreadcrumbJsonLd([
		{ name: "Home", url: "https://example.test/" },
		{ name: "Products", url: "https://example.test/products/" },
	]);
	assert.equal(breadcrumb["@type"], "BreadcrumbList");
	assert.equal(breadcrumb.itemListElement.length, 2);
	assert.equal(
		serializeJsonLd({ name: "</script><script>alert(1)</script>" }).includes("</script>"),
		false,
	);

	const seoConfig = readJson("site-config/seo.json");
	assert.equal(seoConfig.sitemap.provider, "public-query-adapter");
	assert.ok(seoConfig.sitemap.excludedCollections.includes("projects"));
	assert.equal(seoConfig.structuredData.localBusiness, false);
	assert.equal(seoConfig.structuredData.offers, false);
	assert.equal(seoConfig.structuredData.ratings, false);
	assert.equal(seoConfig.structuredData.reviews, false);
	assert.equal(fileExists("src/pages/sitemap.xml.ts"), true);
	assert.equal(fileExists("src/pages/sitemap-[collection].xml.ts"), true);
	assert.match(readText("src/pages/sitemap.xml.ts"), /createSitemapIndexEndpoint/);
	assert.match(
		readText("src/pages/sitemap-[collection].xml.ts"),
		/createSitemapCollectionEndpoint/,
	);
});

test("B-03 Starter tag/category final page wiring outputs noindex while content-center/search policies stay noindex", () => {
	assert.match(getSafeDefaultRobots("/tag/launch"), /^noindex/);
	assert.match(getSafeDefaultRobots("/en/tag/launch"), /^noindex/);
	assert.match(getSafeDefaultRobots("/ar/category/news"), /^noindex/);
	assert.equal(getSafeDefaultRobots("/en/products/tag/launch"), null);

	const baseSource = readText("src/layouts/Base.astro");
	assert.match(baseSource, /getSafeDefaultRobots\(requestPathname\)/);
	assert.match(baseSource, /seo: effectiveRobots \? \{ robots: effectiveRobots \}/);

	const starterTag = readText("src/pages/tag/[slug].astro");
	assert.match(starterTag, /robots=\{getRobotsDirective\(\{ kind: "tag" \}\)\}/);
	const starterCategory = readText("src/pages/category/[slug].astro");
	assert.match(
		starterCategory,
		/robots=\{getRobotsDirective\(\{ kind: "category", slug: term\.slug \}\)\}/,
	);

	const centerList = readText("src/layouts/ContentCenterListPage.astro");
	assert.match(centerList, /getRobotsDirective\(\{ kind: "tag" \}\)/);
	assert.match(centerList, /getRobotsDirective\(\{ kind: "filtered" \}\)/);
	assert.match(centerList, /result\?\.status === "error"[\s\S]*getRobotsDirective\(\{ kind: "error" \}\)/);
	const searchPage = readText("src/pages/search.astro");
	assert.match(searchPage, /robots=\{getRobotsDirective\(\{ kind: "search" \}\)\}/);
});

test("N-01 JSON-LD output is absolutized against the resolved public site origin", () => {
	const relative = buildStructuredData({
		type: "product",
		url: "/products/demo/",
		name: "Demo",
		image: "/media/demo.jpg",
		attributes: [{ label: "Material", value: "Aluminum" }],
	});
	const absolute = absolutizeStructuredData(relative, "https://www.example.test");
	assert.equal(absolute.url, "https://www.example.test/products/demo/");
	assert.equal(absolute["@id"], "https://www.example.test/products/demo/#product");
	assert.equal(absolute.image, "https://www.example.test/media/demo.jpg");

	const collection = absolutizeStructuredData(
		buildStructuredData({
			type: "collection",
			url: "/products/",
			name: "Products",
			items: [{ name: "One", url: "/products/one/" }],
		}),
		"https://www.example.test/",
	);
	assert.equal(collection.url, "https://www.example.test/products/");
	assert.equal(
		collection.mainEntity.itemListElement[0].url,
		"https://www.example.test/products/one/",
	);

	const breadcrumb = absolutizeStructuredData(
		buildBreadcrumbJsonLd([
			{ name: "Home", url: "/" },
			{ name: "Products", url: "/products/" },
		]),
		"https://www.example.test",
	);
	assert.equal(breadcrumb.itemListElement[0].item, "https://www.example.test/");
	assert.equal(breadcrumb.itemListElement[1].item, "https://www.example.test/products/");

	const baseSource = readText("src/layouts/Base.astro");
	assert.match(baseSource, /absolutizeStructuredData\(item, siteOrigin\)/);
});

test("Sitemap eligibility excludes Projects, drafts, unapproved claims, tags, search, and filtered URLs", () => {
	assert.equal(
		isSitemapEligible({
			collection: "projects",
			status: "published",
			publicClaimStatus: "public_approved",
			path: "/projects/demo/",
		}),
		false,
	);
	assert.equal(
		isSitemapEligible({
			collection: "products",
			status: "draft",
			publicClaimStatus: "public_approved",
			path: "/products/demo/",
		}),
		false,
	);
	assert.equal(
		isSitemapEligible({
			collection: "products",
			status: "published",
			publicClaimStatus: "pending_verification",
			path: "/products/demo/",
		}),
		false,
	);
	assert.equal(
		isSitemapEligible({
			collection: "products",
			status: "published",
			publicClaimStatus: "public_approved",
			path: "/products/demo/",
		}),
		true,
	);
	assert.equal(
		isSitemapEligible({
			collection: "posts",
			status: "published",
			path: "/posts/hello/",
		}),
		true,
	);
	for (const path of [
		"/products/tag/demo/",
		"/search",
		"/search?q=door",
		"/products/demo/?filter.material=aluminum",
		"/projects/demo/",
	]) {
		assert.equal(
			isSitemapEligible({
				collection: "products",
				status: "published",
				publicClaimStatus: "public_approved",
				path,
			}),
			false,
			`${path} must not be Sitemap-eligible`,
		);
	}

	const projectsType = readJson("industry-packs/advertising/content-types/projects.json");
	assert.equal(projectsType.public, false);
	assert.equal(projectsType.collection.routable, false);
	assert.equal(projectsType.collection.urlPattern ?? null, null);
});
