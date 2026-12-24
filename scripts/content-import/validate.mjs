import {
	AI_LABEL,
	ALLOWED_ARTICLE_TYPES,
	ALLOWED_CASE_CATEGORIES,
	ALLOWED_IMPORT_CLAIM_STATUSES,
	ALLOWED_IMPORT_ORIGINS,
	ALLOWED_IMPORT_STATUSES,
	ALLOWED_KNOWLEDGE_CATEGORIES,
	ALLOWED_PRIMARY_MODULES,
	ALLOWED_PRODUCT_CATEGORIES,
	ALLOWED_SERVICE_CATEGORIES,
	ALLOWED_SOLUTION_CATEGORIES,
	ALLOWED_TAG_SLUGS,
	CASES,
	COLLECTION_ORDER,
	EXPECTED_COUNTS,
	GOVERNED_PUBLIC_COLLECTIONS,
	IMPORT_LOCALE,
	KNOWLEDGE,
	OWNERSHIP_SCOPE_PREFIX,
	PARAMETER_NOTES,
	PRODUCTS,
	SERVICES,
	SLUG_PATTERN,
	SOLUTIONS,
} from "./constants.mjs";
import { portableTextToPlainText } from "./markdown.mjs";
import { fingerprintDraft } from "./source.mjs";

const FORBIDDEN_BODY_PATTERN =
	/(?:发布前核验|发布审核|SEO\s*标题|SEO\s*信息|Meta\s*Description|关联标签|图片与图注建议|图片建议与映射|V1\.2\s*图片素材说明|建议\s*URL\s*Slug)/;
const EXTERNAL_LINK_PATTERN = /(?:https?:\/\/|www\.)/i;
const FORBIDDEN_SCOPE_PATTERN = /\b(?:public|human[_-]review[_-]approved|detail[_-]images[_-]exception[_-]approved)\b/i;
const AUDIT_NON_EMPTY_FIELDS = ["source_owner", "reviewer", "verified_at", "expires_at"];

const PRODUCT_UNVERIFIED_PARAMETER_FIELDS = [
	"model_no",
	"material",
	"light_source_type",
	"power_watt",
	"input_voltage_v",
	"ip_rating",
	"installation_method",
	"width_min_mm",
	"width_max_mm",
	"height_min_mm",
	"height_max_mm",
	"thickness_mm",
	"customizable",
	"warranty_months",
	"finish_options",
	"certifications",
];

const SERVICE_OPTIONAL_EMPTY_FIELDS = [
	"deliverables",
	"roles",
	"after_sales",
	"service_area",
	"cta_label",
];

const SOLUTION_OPTIONAL_EMPTY_FIELDS = [
	"problem_statement",
	"applicable_conditions",
	"exclusion_conditions",
];

function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
	return typeof value === "string" && value.trim().length > 0;
}

function isEmptyValue(value) {
	if (value === undefined || value === null) return true;
	if (typeof value === "string") return value.trim() === "";
	if (Array.isArray(value)) return value.length === 0;
	if (isRecord(value)) return Object.keys(value).length === 0;
	return false;
}

function pushError(errors, code, field, message) {
	errors.push({ code, field, message });
}

function checkStringLength(errors, field, value, min, max) {
	if (value === undefined || value === null) {
		if (min > 0) pushError(errors, "REQUIRED_FIELD_MISSING", field, `${field} is required`);
		return;
	}
	if (typeof value !== "string") {
		pushError(errors, "INVALID_TYPE", field, `${field} must be a string`);
		return;
	}
	if (value.length < min) {
		pushError(errors, "STRING_TOO_SHORT", field, `${field} must be at least ${min} characters`);
	}
	if (value.length > max) {
		pushError(errors, "STRING_TOO_LONG", field, `${field} must be at most ${max} characters`);
	}
}

function walkStrings(value, visit) {
	if (typeof value === "string") {
		visit(value);
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) walkStrings(item, visit);
		return;
	}
	if (isRecord(value)) {
		for (const item of Object.values(value)) walkStrings(item, visit);
	}
}

/**
 * Importer-level guard for any draft payload. It rejects demo_draft /
 * ai_assisted_draft entries that claim public_approved, use any non-draft
 * status, carry publishedAt, carry audit/evidence fields, or use a non
 * whitelisted origin/claim status. Returns a list of field-addressed errors.
 */
export function validateDraftPayload(input) {
	const errors = [];
	if (!isRecord(input)) {
		pushError(errors, "INVALID_PAYLOAD", "", "draft payload must be an object");
		return { ok: false, errors };
	}
	const collection = input.collection;
	const data = input.data;

	if (collection === "projects") {
		pushError(errors, "PROJECT_FORBIDDEN", "collection", "Import tooling must never create or modify Projects");
		return { ok: false, errors };
	}
	if (!GOVERNED_PUBLIC_COLLECTIONS.has(collection)) {
		pushError(errors, "COLLECTION_NOT_ALLOWED", "collection", `Collection '${String(collection)}' is not an allowed import target`);
		return { ok: false, errors };
	}
	if (typeof input.slug !== "string" || !SLUG_PATTERN.test(input.slug)) {
		pushError(errors, "INVALID_SLUG", "slug", "slug must match the lowercase kebab-case pattern");
	}
	if (input.locale !== undefined && input.locale !== IMPORT_LOCALE) {
		pushError(errors, "LOCALE_NOT_ALLOWED", "locale", `locale must remain '${IMPORT_LOCALE}'`);
	}
	if (!ALLOWED_IMPORT_STATUSES.has(input.status)) {
		pushError(errors, "STATUS_NOT_DRAFT", "status", "status is whitelisted to 'draft' only");
	}
	for (const key of ["publishedAt", "published_at"]) {
		if (!isEmptyValue(input[key])) {
			pushError(errors, "PUBLISHED_AT_FORBIDDEN", key, `${key} must never be set by the importer`);
		}
	}
	if (!isRecord(data)) {
		pushError(errors, "INVALID_DATA", "data", "data must be an object");
		return { ok: false, errors };
	}
	for (const key of ["publishedAt", "published_at"]) {
		if (!isEmptyValue(data[key])) {
			pushError(errors, "PUBLISHED_AT_FORBIDDEN", `data.${key}`, `${key} must never be set in draft data`);
		}
	}

	if (typeof data.content_origin !== "string" || !ALLOWED_IMPORT_ORIGINS.has(data.content_origin)) {
		pushError(
			errors,
			"ORIGIN_NOT_ALLOWED",
			"content_origin",
			"content_origin is whitelisted to demo_draft or ai_assisted_draft for this importer",
		);
	}
	if (
		typeof data.public_claim_status !== "string" ||
		!ALLOWED_IMPORT_CLAIM_STATUSES.has(data.public_claim_status)
	) {
		pushError(
			errors,
			"CLAIM_STATUS_NOT_ALLOWED",
			"public_claim_status",
			"public_claim_status is whitelisted to 'pending_verification' for demo/ai imports",
		);
	}

	if (!Array.isArray(data.evidence_refs) || data.evidence_refs.length > 0) {
		pushError(
			errors,
			"AUDIT_FIELD_NOT_EMPTY",
			"evidence_refs",
			"evidence_refs must be an empty array for demo/ai drafts",
		);
	}
	for (const field of AUDIT_NON_EMPTY_FIELDS) {
		if (!isEmptyValue(data[field])) {
			pushError(
				errors,
				"AUDIT_FIELD_NOT_EMPTY",
				field,
				`${field} must stay empty for demo/ai drafts`,
			);
		}
	}
	if (
		typeof data.authorization_scope !== "string" ||
		!data.authorization_scope.startsWith(OWNERSHIP_SCOPE_PREFIX)
	) {
		pushError(
			errors,
			"AUTHORIZATION_SCOPE_INVALID",
			"authorization_scope",
			"authorization_scope must use the internal import ownership marker",
		);
	} else if (FORBIDDEN_SCOPE_PATTERN.test(data.authorization_scope)) {
		pushError(
			errors,
			"AUTHORIZATION_SCOPE_INVALID",
			"authorization_scope",
			"authorization_scope must not contain public/review/exception markers",
		);
	}

	if (collection === "products") {
		if (data.parameter_notes !== undefined && data.parameter_notes !== PARAMETER_NOTES) {
			pushError(
				errors,
				"PARAMETER_NOTES_INVALID",
				"parameter_notes",
				"parameter_notes may only contain the approved demo note",
			);
		}
		for (const field of PRODUCT_UNVERIFIED_PARAMETER_FIELDS) {
			if (!isEmptyValue(data[field])) {
				pushError(
					errors,
					"UNVERIFIED_PARAMETER_PRESENT",
					field,
					`${field} must stay empty until enterprise technical data is verified`,
				);
			}
		}
	}

	if (collection === "knowledge") {
		if (data.article_type === "faq_explain") {
			pushError(errors, "FAQ_CMS_ENTRY_FORBIDDEN", "article_type", "faq_explain knowledge entries are not created by this importer");
		}
		for (const field of ["cover", "author_name", "author_role"]) {
			if (!isEmptyValue(data[field])) {
				pushError(errors, "KNOWLEDGE_OPTIONAL_NOT_EMPTY", field, `${field} must stay empty for demo knowledge drafts`);
			}
		}
		if (data.sources !== undefined && (!Array.isArray(data.sources) || data.sources.length > 0)) {
			pushError(errors, "KNOWLEDGE_SOURCES_NOT_EMPTY", "sources", "sources must be an empty array for demo knowledge drafts");
		}
	}

	if (collection === "cases") {
		if (data.project !== undefined && !isEmptyValue(data.project)) {
			pushError(errors, "CASE_PROJECT_FORBIDDEN", "project", "demo cases must not reference a Project");
		}
		if (data.independent_source_approved !== false) {
			pushError(errors, "CASE_FLAG_INVALID", "independent_source_approved", "independent_source_approved must be false for demo cases");
		}
		if (data.redaction_completed !== false) {
			pushError(errors, "CASE_FLAG_INVALID", "redaction_completed", "redaction_completed must be false for demo cases");
		}
		if (!isEmptyValue(data.public_client_name)) {
			pushError(errors, "CASE_CLIENT_FORBIDDEN", "public_client_name", "public_client_name must stay empty for demo cases");
		}
		if (!isEmptyValue(data.independent_source_policy_ref)) {
			pushError(errors, "CASE_INDEPENDENT_SOURCE_FORBIDDEN", "independent_source_policy_ref", "independent source claim fields must stay empty for demo cases");
		}
		if (
			data.independent_source_evidence_refs !== undefined &&
			(!Array.isArray(data.independent_source_evidence_refs) || data.independent_source_evidence_refs.length > 0)
		) {
			pushError(errors, "CASE_INDEPENDENT_SOURCE_FORBIDDEN", "independent_source_evidence_refs", "independent source evidence must stay empty for demo cases");
		}
		if (
			data.image_authorization_refs !== undefined &&
			(!Array.isArray(data.image_authorization_refs) || data.image_authorization_refs.length > 0)
		) {
			pushError(errors, "CASE_IMAGE_AUTH_FORBIDDEN", "image_authorization_refs", "image_authorization_refs must stay empty for demo cases");
		}
	}

	if (collection === "solutions" || collection === "services") {
		if (!isEmptyValue(data.cta_url) && data.cta_url !== "/contact/") {
			pushError(errors, "CTA_URL_NOT_ALLOWED", "cta_url", "cta_url may only be empty or '/contact/'");
		}
		const bodyText = Array.isArray(data.body) ? portableTextToPlainText(data.body) : "";
		if (EXTERNAL_LINK_PATTERN.test(bodyText)) {
			pushError(errors, "EXTERNAL_LINK_FORBIDDEN", "body", "solutions/services body must not contain external links");
		}
	}

	if (collection === "solutions") {
		for (const field of SOLUTION_OPTIONAL_EMPTY_FIELDS) {
			if (!isEmptyValue(data[field])) {
				pushError(errors, "FABRICATED_FIELD_PRESENT", field, `${field} must stay empty because the 06 source provides no verified copy`);
			}
		}
		if (!isEmptyValue(data.solution_components)) {
			pushError(errors, "FABRICATED_FIELD_PRESENT", "solution_components", "solution_components must stay empty because the 06 source provides no verified component list");
		}
	}

	if (collection === "services") {
		for (const field of SERVICE_OPTIONAL_EMPTY_FIELDS) {
			if (!isEmptyValue(data[field])) {
				pushError(errors, "FABRICATED_FIELD_PRESENT", field, `${field} must stay empty because the 06 source provides no per-service commitment`);
			}
		}
	}

	return { ok: errors.length === 0, errors };
}

function expectedFrozenMapping(draft) {
	switch (draft.collection) {
		case "products":
			return PRODUCTS.find((item) => item.slug === draft.slug);
		case "knowledge":
			return KNOWLEDGE.find((item) => item.slug === draft.slug);
		case "cases":
			return CASES.find((item) => item.slug === draft.slug);
		case "solutions":
			return SOLUTIONS.find((item) => item.slug === draft.slug);
		case "services":
			return SERVICES.find((item) => item.slug === draft.slug);
		default:
			return undefined;
	}
}

function checkTaxonomyList(errors, draft, taxonomyName, allowed, expectedFirst) {
	const taxonomies = draft.taxonomies ?? {};
	const list = taxonomies[taxonomyName];
	if (!Array.isArray(list) || list.length === 0) {
		pushError(errors, "TAXONOMY_MISSING", `taxonomies.${taxonomyName}`, `${taxonomyName} must contain the frozen mapping value`);
		return;
	}
	if (expectedFirst && list[0] !== expectedFirst) {
		pushError(
			errors,
			"TAXONOMY_MAPPING_MISMATCH",
			`taxonomies.${taxonomyName}`,
			`${taxonomyName} must map to '${expectedFirst}'`,
		);
	}
	for (const slug of list) {
		if (!allowed.includes(slug)) {
			pushError(errors, "TAXONOMY_VALUE_INVALID", `taxonomies.${taxonomyName}`, `${taxonomyName} value '${slug}' is not allowed`);
		}
	}
	const tags = taxonomies.tag;
	if (tags !== undefined) {
		if (!Array.isArray(tags)) {
			pushError(errors, "TAG_INVALID", "taxonomies.tag", "tag must be an array of canonical slugs");
		} else {
			for (const slug of tags) {
				if (!ALLOWED_TAG_SLUGS.includes(slug)) {
					pushError(errors, "TAG_INVALID", "taxonomies.tag", `tag '${String(slug)}' is not one of the 8 canonical terms`);
				}
			}
		}
	}
}

function checkMediaPlaceholder(errors, projectRoot, value, dataset, ownerSlug) {
	if (Array.isArray(value)) {
		for (const item of value) checkMediaPlaceholder(errors, projectRoot, item, dataset, ownerSlug);
		return;
	}
	if (!isRecord(value)) return;
	if (typeof value.$media === "string") {
		const media = dataset.mediaByKey?.get(value.$media);
		if (!media) {
			pushError(errors, "MEDIA_REF_MISSING", `${projectRoot}`, `media reference '${value.$media}' does not exist`);
		} else {
			if (media.ownerSlug !== ownerSlug) {
				pushError(errors, "MEDIA_OWNER_MISMATCH", projectRoot, `media '${value.$media}' belongs to another entry`);
			}
			for (const field of ["alt", "caption"]) {
				const text = value[field];
				if (typeof text !== "string" || !text.includes(AI_LABEL)) {
					pushError(errors, "AI_LABEL_MISSING", `${projectRoot}.${field}`, `media ${field} must contain '${AI_LABEL}'`);
				}
			}
		}
		return;
	}
	for (const [key, child] of Object.entries(value)) {
		checkMediaPlaceholder(errors, projectRoot ? `${projectRoot}.${key}` : key, child, dataset, ownerSlug);
	}
}

function mediaMapFor(dataset) {
	if (dataset?.mediaByKey instanceof Map) return dataset.mediaByKey;
	const map = new Map();
	for (const media of dataset?.media ?? []) {
		if (media && typeof media.key === "string") map.set(media.key, media);
	}
	return map;
}

function validateDraftEntryInternal(draft, dataset, errors) {
	const payload = {
		collection: draft.collection,
		slug: draft.slug,
		locale: draft.locale,
		status: draft.status,
		data: draft.data,
	};
	const payloadResult = validateDraftPayload(payload);
	errors.push(...payloadResult.errors);

	if (draft.locale !== IMPORT_LOCALE) {
		pushError(errors, "LOCALE_NOT_ALLOWED", "locale", `draft locale must be '${IMPORT_LOCALE}'`);
	}
	const mapping = expectedFrozenMapping(draft);
	if (!mapping) {
		pushError(errors, "SLUG_NOT_FROZEN", "slug", `${draft.collection} slug '${draft.slug}' is not in the frozen mapping`);
		return;
	}
	if (draft.title !== mapping.title) {
		pushError(errors, "TITLE_MAPPING_MISMATCH", "title", `title must equal frozen mapping '${mapping.title}'`);
	}
	if (!isRecord(draft.data)) return;
	const data = draft.data;
	checkStringLength(errors, "title", data.title, 1, 200);
	if (data.title !== mapping.title) {
		pushError(errors, "TITLE_MAPPING_MISMATCH", "data.title", "data.title must equal the frozen mapping title");
	}
	checkStringLength(errors, "excerpt", data.excerpt, 0, 600);
	checkStringLength(errors, "seo_title", data.seo_title, 0, 120);
	checkStringLength(errors, "seo_description", data.seo_description, 0, 320);

	if (!Array.isArray(data.body) || data.body.length === 0) {
		pushError(errors, "BODY_MISSING", "body", "body must be a non-empty Portable Text array");
	} else {
		const bodyText = portableTextToPlainText(data.body);
		if (!bodyText.trim()) {
			pushError(errors, "BODY_MISSING", "body", "body must contain text");
		}
		if (FORBIDDEN_BODY_PATTERN.test(bodyText)) {
			pushError(errors, "INTERNAL_CHECKLIST_IN_BODY", "body", "body must exclude 06 internal verification/SEO/image/tag checklists");
		}
	}

	if (typeof data.primary_module !== "string" || !ALLOWED_PRIMARY_MODULES.includes(data.primary_module)) {
		pushError(errors, "PRIMARY_MODULE_INVALID", "primary_module", "primary_module is not a supported option");
	} else if (mapping.primaryModule && data.primary_module !== mapping.primaryModule) {
		pushError(errors, "PRIMARY_MODULE_MAPPING_MISMATCH", "primary_module", `primary_module must be '${mapping.primaryModule}'`);
	}

	const recomputedFingerprint = fingerprintDraft(
		{
			collection: draft.collection,
			slug: draft.slug,
			locale: draft.locale,
			sourceId: draft.sourceId,
			title: draft.title,
			data,
			taxonomies: draft.taxonomies,
			references: draft.references,
		},
		mediaMapFor(dataset),
	);
	if (draft.sourceFingerprint !== recomputedFingerprint) {
		pushError(errors, "FINGERPRINT_MISMATCH", "sourceFingerprint", "draft content changed after fingerprint/ownership marker was computed");
	}
	if (typeof data.authorization_scope === "string" && data.authorization_scope.startsWith(OWNERSHIP_SCOPE_PREFIX)) {
		const expectedScope = `${OWNERSHIP_SCOPE_PREFIX}${recomputedFingerprint}`;
		if (data.authorization_scope !== expectedScope) {
			pushError(errors, "OWNERSHIP_SCOPE_MISMATCH", "authorization_scope", "authorization_scope ownership marker does not match draft content");
		}
	}

	checkMediaPlaceholder(errors, "data", data, { ...dataset, mediaByKey: mediaMapFor(dataset) }, draft.slug);

	switch (draft.collection) {
		case "products": {
			checkTaxonomyList(errors, draft, "product_category", ALLOWED_PRODUCT_CATEGORIES, mapping.productCategory);
			const mainImages = data.main_images;
			const detailImages = data.detail_images;
			if (!Array.isArray(mainImages) || mainImages.length < 1 || mainImages.length > 4) {
				pushError(errors, "PRODUCT_MAIN_IMAGES_INVALID", "main_images", "main_images must contain 1-4 media rows");
			}
			if (!Array.isArray(detailImages) || detailImages.length < 1 || detailImages.length > 10) {
				pushError(errors, "PRODUCT_DETAIL_IMAGES_INVALID", "detail_images", "detail_images must contain 1-10 media rows");
			}
			if (!isRecord(data.cover) || typeof data.cover.$media !== "string") {
				pushError(errors, "PRODUCT_COVER_MISSING", "cover", "product cover must reference the main AI illustration");
			}
			for (const [field, rows] of [["main_images", mainImages], ["detail_images", detailImages]]) {
				if (!Array.isArray(rows)) continue;
				rows.forEach((row, index) => {
					if (!isRecord(row) || !isRecord(row.image) || typeof row.image.$media !== "string") {
						pushError(errors, "PRODUCT_IMAGE_ROW_INVALID", `${field}[${index}]`, "each repeater row must contain an image media reference");
						return;
					}
					for (const labelField of ["alt", "caption"]) {
						if (typeof row[labelField] !== "string" || !row[labelField].includes(AI_LABEL)) {
							pushError(
								errors,
								"AI_LABEL_MISSING",
								`${field}[${index}].${labelField}`,
								`${labelField} must contain '${AI_LABEL}'`,
							);
						}
					}
				});
			}
			if (data.parameter_notes !== PARAMETER_NOTES) {
				pushError(errors, "PARAMETER_NOTES_INVALID", "parameter_notes", "parameter_notes must use the approved demo note");
			}
			break;
		}
		case "knowledge": {
			checkTaxonomyList(errors, draft, "knowledge_category", ALLOWED_KNOWLEDGE_CATEGORIES, mapping.knowledgeCategory);
			if (!ALLOWED_ARTICLE_TYPES.includes(data.article_type) || data.article_type !== mapping.articleType) {
				pushError(errors, "ARTICLE_TYPE_MAPPING_MISMATCH", "article_type", `article_type must be '${mapping.articleType}'`);
			}
			if (data.author_name !== undefined || data.author_role !== undefined || data.cover !== undefined) {
				pushError(errors, "KNOWLEDGE_OPTIONAL_NOT_EMPTY", "data", "knowledge cover/author fields must stay omitted/empty");
			}
			if (data.sources !== undefined && (!Array.isArray(data.sources) || data.sources.length > 0)) {
				pushError(errors, "KNOWLEDGE_SOURCES_NOT_EMPTY", "sources", "sources must be an empty array");
			}
			break;
		}
		case "cases": {
			checkTaxonomyList(errors, draft, "case_category", ALLOWED_CASE_CATEGORIES, mapping.caseCategory);
			if (!isRecord(data.cover) || typeof data.cover.$media !== "string") {
				pushError(errors, "CASE_COVER_MISSING", "cover", "case cover must reference its AI concept image");
			}
			for (const field of ["alt", "caption"]) {
				if (!isRecord(data.cover) || typeof data.cover[field] !== "string" || !data.cover[field].includes(AI_LABEL)) {
					pushError(errors, "AI_LABEL_MISSING", `cover.${field}`, `case cover ${field} must contain '${AI_LABEL}'`);
				}
			}
			if (data.independent_source_approved !== false || data.redaction_completed !== false) {
				pushError(errors, "CASE_FLAG_INVALID", "flags", "demo case flags must stay false");
			}
			break;
		}
		case "solutions": {
			checkTaxonomyList(errors, draft, "solution_category", ALLOWED_SOLUTION_CATEGORIES, mapping.solutionCategory);
			if (!isNonEmptyString(data.solution_definition)) {
				pushError(errors, "SOLUTION_DEFINITION_MISSING", "solution_definition", "solution_definition must copy the 02-解决方案 paragraph");
			}
			if (!isRecord(draft.references)) {
				pushError(errors, "REFERENCES_INVALID", "references", "solution references must be an object");
			} else {
				const allowedRefFields = ["related_products", "related_cases", "related_services"];
				for (const field of Object.keys(draft.references)) {
					if (!allowedRefFields.includes(field)) {
						pushError(errors, "REFERENCE_FIELD_FORBIDDEN", `references.${field}`, "only existing solution hub reference fields may be written");
					}
				}
				for (const field of allowedRefFields) {
					const list = draft.references[field] ?? [];
					if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) {
						pushError(errors, "REFERENCES_INVALID", `references.${field}`, "references must be arrays of target slugs");
					}
				}
			}
			break;
		}
		case "services": {
			checkTaxonomyList(errors, draft, "service_category", ALLOWED_SERVICE_CATEGORIES, mapping.serviceCategory);
			if (!isNonEmptyString(data.service_scope)) {
				pushError(errors, "SERVICE_SCOPE_MISSING", "service_scope", "service_scope must copy the 03-工程服务 scope");
			}
			if (!isNonEmptyString(data.boundaries)) {
				pushError(errors, "SERVICE_BOUNDARIES_MISSING", "boundaries", "boundaries must copy the 03-工程服务 boundary text");
			}
			const stages = data.process_stages;
			if (!Array.isArray(stages) || stages.length !== 5) {
				pushError(errors, "PROCESS_STAGES_INVALID", "process_stages", "process_stages must contain the five 03-工程服务 stage rows");
			} else {
				stages.forEach((stage, index) => {
					if (!isRecord(stage) || !isNonEmptyString(stage.stage_name) || !isNonEmptyString(stage.stage_description)) {
						pushError(errors, "PROCESS_STAGES_INVALID", `process_stages[${index}]`, "each stage needs stage_name and stage_description");
					}
					for (const field of ["deliverable", "responsible_role"]) {
						if (!isEmptyValue(stage?.[field])) {
							pushError(errors, "FABRICATED_FIELD_PRESENT", `process_stages[${index}].${field}`, `${field} must stay empty because 03-工程服务 provides none`);
						}
					}
				});
			}
			break;
		}
		default:
			break;
	}
}

export function validateDraftEntry(draft, dataset) {
	const errors = [];
	const payload = {
		collection: draft.collection,
		slug: draft.slug,
		locale: draft.locale,
		status: draft.status,
		data: draft.data,
	};
	errors.push(...validateDraftPayload(payload).errors);
	if (errors.length === 0) validateDraftEntryInternal(draft, dataset, errors);
	else {
		// Still collect deeper issues where safe, but keep the payload violations first.
		validateDraftEntryInternal(draft, dataset, errors);
	}
	const seen = new Set();
	const deduped = errors.filter((error) => {
		const key = `${error.code}\u0000${error.field}\u0000${error.message}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
	return { ok: deduped.length === 0, errors: deduped };
}

/**
 * Validate the complete parsed dataset against the frozen A1 counts and rules.
 * Returns { ok, errors, warnings, counts }.
 */
export function validateDataset(dataset) {
	const errors = [];
	const warnings = [];
	if (!isRecord(dataset) || !isRecord(dataset.drafts) || !Array.isArray(dataset.media)) {
		pushError(errors, "DATASET_INVALID", "", "dataset must contain drafts and media arrays");
		return { ok: false, errors, warnings, counts: null };
	}

	const computedCounts = {
		products: dataset.drafts.products?.length ?? 0,
		knowledge: dataset.drafts.knowledge?.length ?? 0,
		cases: dataset.drafts.cases?.length ?? 0,
		solutions: dataset.drafts.solutions?.length ?? 0,
		services: dataset.drafts.services?.length ?? 0,
		projects: 0,
		faqCmsEntries: dataset.faq?.cmsEntries ?? -1,
		pageCopyGroups: dataset.pageCopy?.length ?? 0,
		media: dataset.media.length,
		mediaMain: dataset.media.filter((item) => item.role === "product_main").length,
		mediaDetail: dataset.media.filter((item) => item.role === "product_detail").length,
		mediaCaseCovers: dataset.media.filter((item) => item.role === "case_cover").length,
	};

	for (const key of Object.keys(EXPECTED_COUNTS)) {
		if (computedCounts[key] !== EXPECTED_COUNTS[key]) {
			pushError(
				errors,
				"COUNT_MISMATCH",
				`counts.${key}`,
				`expected ${EXPECTED_COUNTS[key]} ${key}, found ${computedCounts[key]}`,
			);
		}
	}
	if (isRecord(dataset.counts)) {
		for (const key of Object.keys(EXPECTED_COUNTS)) {
			if (dataset.counts[key] !== computedCounts[key]) {
				pushError(errors, "COUNT_SUMMARY_MISMATCH", `counts.${key}`, `dataset.counts.${key} does not match computed count`);
			}
		}
	}

	if (!isRecord(dataset.faq) || dataset.faq.cmsEntries !== 0) {
		pushError(errors, "FAQ_CMS_ENTRIES_FORBIDDEN", "faq.cmsEntries", "FAQ must remain a page-copy manifest with 0 CMS entries");
	} else if (!Array.isArray(dataset.faq.items) || dataset.faq.items.length === 0) {
		pushError(errors, "FAQ_MANIFEST_EMPTY", "faq.items", "FAQ mapping manifest must include the 06 FAQ page items");
	}
	if (!Array.isArray(dataset.pageCopy)) {
		pushError(errors, "PAGE_COPY_INVALID", "pageCopy", "pageCopy must be an array");
	} else {
		if (dataset.pageCopy.length !== EXPECTED_COUNTS.pageCopyGroups) {
			pushError(errors, "PAGE_COPY_GROUP_COUNT", "pageCopy", "page copy must have exactly 7 read-only groups");
		}
		dataset.pageCopy.forEach((group, index) => {
			if (!isRecord(group) || group.readOnly !== true || group.cmsWrite !== false) {
				pushError(errors, "PAGE_COPY_NOT_READONLY", `pageCopy[${index}]`, "page copy records must be read-only mapping records");
			}
		});
	}

	const seenMediaKeys = new Set();
	const seenContentHashes = new Set();
	for (const media of dataset.media) {
		if (!isRecord(media) || typeof media.key !== "string") {
			pushError(errors, "MEDIA_RECORD_INVALID", "media", "media record is malformed");
			continue;
		}
		if (seenMediaKeys.has(media.key)) {
			pushError(errors, "MEDIA_KEY_DUPLICATE", `media.${media.key}`, "media key must be unique");
		}
		seenMediaKeys.add(media.key);
		if (!/^sha256:[0-9a-f]{64}$/.test(media.sha256 ?? "")) {
			pushError(errors, "MEDIA_HASH_INVALID", `media.${media.key}.sha256`, "media sha256 is invalid");
		}
		if (!/^sha1:[0-9a-f]{40}$/.test(media.contentHash ?? "")) {
			pushError(errors, "MEDIA_HASH_INVALID", `media.${media.key}.contentHash`, "media contentHash must use sha1:<hex> like EmDash");
		}
		if (typeof media.alt !== "string" || !media.alt.includes(AI_LABEL)) {
			pushError(errors, "AI_LABEL_MISSING", `media.${media.key}.alt`, `media alt must contain '${AI_LABEL}'`);
		}
		if (typeof media.caption !== "string" || !media.caption.includes(AI_LABEL)) {
			pushError(errors, "AI_LABEL_MISSING", `media.${media.key}.caption`, `media caption must contain '${AI_LABEL}'`);
		}
		if (media.mimeType !== "image/jpeg" || !/\.jpg$/i.test(media.originalFilename ?? "")) {
			pushError(errors, "MEDIA_TYPE_INVALID", `media.${media.key}`, "only the 54 AI-labeled JPEG illustrations are imported");
		}
		if (/视觉参考|\.png$/i.test(media.sourcePath ?? "") || /视觉参考|\.png$/i.test(media.originalFilename ?? "")) {
			pushError(errors, "MEDIA_REFERENCE_IMAGE_FORBIDDEN", `media.${media.key}`, "section reference images must not be imported");
		}
		seenContentHashes.add(media.contentHash);
	}
	if (seenContentHashes.size < dataset.media.length) {
		warnings.push({
			code: "MEDIA_HASH_DUPLICATES_IN_SOURCE",
			message: `${dataset.media.length - seenContentHashes.size} media record(s) share a content hash and will reuse one media item`,
		});
	}

	const seenStableKeys = new Set();
	for (const collection of COLLECTION_ORDER) {
		const drafts = dataset.drafts[collection] ?? [];
		for (const draft of drafts) {
			const stableKey = `${collection}:${draft.slug}:${IMPORT_LOCALE}`;
			if (seenStableKeys.has(stableKey)) {
				pushError(errors, "STABLE_KEY_DUPLICATE", `drafts.${collection}`, `duplicate stable key ${stableKey}`);
			}
			seenStableKeys.add(stableKey);
			const result = validateDraftEntry(draft, dataset);
			errors.push(...result.errors.map((error) => ({ ...error, message: `[${collection}/${draft.slug}] ${error.message}` })));
		}
	}

	if (isRecord(dataset.linkSuggestions)) {
		for (const link of dataset.linkSuggestions.body ?? []) {
			if (link.autoWritten !== false) {
				pushError(errors, "BODY_LINK_AUTO_WRITE", "linkSuggestions.body", "body link suggestions must be dry-run only (autoWritten=false)");
			}
		}
	}

	const seenErrorKeys = new Set();
	const dedupedErrors = errors.filter((error) => {
		const key = `${error.code}\u0000${error.field}\u0000${error.message}`;
		if (seenErrorKeys.has(key)) return false;
		seenErrorKeys.add(key);
		return true;
	});

	return {
		ok: dedupedErrors.length === 0,
		errors: dedupedErrors,
		warnings,
		counts: computedCounts,
	};
}
