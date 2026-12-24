import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
	AI_LABEL,
	CASES,
	IMPORT_LOCALE,
	KNOWLEDGE,
	OWNERSHIP_SCOPE_PREFIX,
	PAGE_COPY_GROUPS,
	PARAMETER_NOTES,
	PRODUCTS,
	SERVICES,
	SOLUTIONS,
	SOURCE_PATHS,
	TAG_KEYWORD_MAP,
} from "./constants.mjs";
import {
	cleanScalar,
	extractSeo,
	findSection,
	firstParagraph,
	markdownFragmentToPortableText,
	normalizeText,
	parseFaqItems,
	parseLabeledBullets,
	parseMarkdownDocument,
	sectionBodyBlocks,
} from "./markdown.mjs";

export class SourceError extends Error {
	constructor(code, message) {
		super(message);
		this.name = "SourceError";
		this.code = code;
	}
}

export function canonicalStringify(value) {
	if (value === null || typeof value !== "object") return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
	const keys = Object.keys(value).sort();
	return `{${keys
		.filter((key) => value[key] !== undefined)
		.map((key) => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`)
		.join(",")}}`;
}

function sha256Hex(data) {
	return crypto.createHash("sha256").update(data).digest("hex");
}

function sha1Hex(data) {
	return crypto.createHash("sha1").update(data).digest("hex");
}

function toPosix(value) {
	return value.split(path.sep).join("/");
}

function relativeSource(sourceRoot, absolutePath) {
	return toPosix(path.relative(sourceRoot, absolutePath));
}

function readUtf8(filePath) {
	return fs.readFileSync(filePath, "utf8");
}

function listFiles(dir, predicate) {
	return fs
		.readdirSync(dir, { withFileTypes: true })
		.filter((entry) => entry.isFile() && predicate(entry.name))
		.map((entry) => entry.name)
		.sort();
}

function listDirs(dir) {
	return fs
		.readdirSync(dir, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort();
}

function assertExists(targetPath, label) {
	if (!fs.existsSync(targetPath)) {
		throw new SourceError("SOURCE_MISSING", `06-内容 source is missing: ${label}`);
	}
}

function parseImageMapTable(rawText) {
	const map = {};
	const lines = normalizeText(rawText).split("\n");
	for (const line of lines) {
		if (!line.trim().startsWith("|")) continue;
		const cells = line
			.trim()
			.replace(/^\|/, "")
			.replace(/\|$/, "")
			.split("|")
			.map((cell) => cell.trim());
		if (cells.length < 4) continue;
		if (cells[0] === "文件" || /^-+$/.test(cells[0])) continue;
		map[cleanScalar(cells[0])] = cleanScalar(cells[3]);
	}
	return map;
}

function ensureAiLabel(alt, suffix) {
	const base = alt.trim();
	if (base.includes(AI_LABEL)) return base;
	return `${base}（${suffix}）`;
}

function buildMediaRecord({ sourceRoot, absPath, key, collection, ownerSlug, role, uploadFilename, alt, caption }) {
	const bytes = fs.readFileSync(absPath);
	const stat = fs.statSync(absPath);
	return {
		key,
		collection,
		ownerSlug,
		role,
		sourcePath: relativeSource(sourceRoot, absPath),
		originalFilename: path.basename(absPath),
		filename: uploadFilename,
		mimeType: "image/jpeg",
		bytes: stat.size,
		sha256: `sha256:${sha256Hex(bytes)}`,
		contentHash: `sha1:${sha1Hex(bytes)}`,
		alt,
		caption,
	};
}

function tagsFromLabelText(labelText) {
	const tags = [];
	for (const rawToken of String(labelText ?? "").split(/[,，、;；]/)) {
		const token = rawToken.trim();
		const slug = TAG_KEYWORD_MAP[token];
		if (slug && !tags.includes(slug)) tags.push(slug);
	}
	return tags;
}

function replaceMediaPlaceholders(value, mediaByKey) {
	if (Array.isArray(value)) return value.map((item) => replaceMediaPlaceholders(item, mediaByKey));
	if (value && typeof value === "object") {
		if (typeof value.$media === "string") {
			const media = mediaByKey.get(value.$media);
			return {
				mediaContentHash: media?.contentHash ?? value.$media,
				alt: value.alt ?? "",
				caption: value.caption ?? "",
			};
		}
		const result = {};
		for (const key of Object.keys(value).sort()) {
			if (key === "authorization_scope") continue;
			result[key] = replaceMediaPlaceholders(value[key], mediaByKey);
		}
		return result;
	}
	return value;
}

export function fingerprintDraft(draft, mediaByKey) {
	const payload = {
		collection: draft.collection,
		slug: draft.slug,
		locale: draft.locale,
		sourceId: draft.sourceId,
		title: draft.title,
		data: replaceMediaPlaceholders(draft.data, mediaByKey),
		taxonomies: draft.taxonomies,
		references: draft.references,
	};
	return sha256Hex(Buffer.from(canonicalStringify(payload), "utf8")).slice(0, 16);
}

function productHeadingsExcluded(heading) {
	return (
		heading === "基础信息" ||
		heading === "图片建议与映射" ||
		heading === "关联标签" ||
		heading === "SEO" ||
		heading === "发布前核验" ||
		heading === "V1.2 图片素材说明"
	);
}

function knowledgeHeadingsExcluded(heading) {
	return (
		heading === "摘要" ||
		heading === "目录" ||
		heading === "图片与图注建议" ||
		heading === "SEO 信息" ||
		heading === "发布审核"
	);
}

function caseHeadingsExcluded(heading) {
	return (
		heading === "项目概览" ||
		heading === "图片素材与图注" ||
		heading === "关联内容" ||
		heading === "案例摘要" ||
		heading === "SEO" ||
		heading === "发布审核"
	);
}

function buildProducts(sourceRoot, mediaByKey) {
	const productsRoot = path.join(sourceRoot, SOURCE_PATHS.productsRoot);
	assertExists(productsRoot, SOURCE_PATHS.productsRoot);
	const dirs = listDirs(productsRoot);
	const drafts = [];
	const usedKeys = [];

	for (const mapping of PRODUCTS) {
		const prefix = `V1.2-${mapping.id}-`;
		const matches = dirs.filter((name) => name.startsWith(prefix));
		if (matches.length !== 1) {
			throw new SourceError(
				"SOURCE_PRODUCT_DIR",
				`Expected exactly one V1.2 directory for ${mapping.id}, found ${matches.length}`,
			);
		}
		const dir = path.join(productsRoot, matches[0]);
		const mdFiles = listFiles(dir, (name) => name.endsWith("产品文案.md"));
		if (mdFiles.length !== 1) {
			throw new SourceError(
				"SOURCE_PRODUCT_DOC",
				`Expected exactly one product copy document for ${mapping.id}, found ${mdFiles.length}`,
			);
		}
		const docPath = path.join(dir, mdFiles[0]);
		const rawText = readUtf8(docPath);
		const doc = parseMarkdownDocument(rawText);
		if (doc.title !== mapping.title) {
			throw new SourceError(
				"SOURCE_MAPPING_MISMATCH",
				`Product ${mapping.id} title mismatch: expected '${mapping.title}', found '${doc.title}'`,
			);
		}
		const seo = extractSeo(rawText);
		if (seo.sourceSlug && seo.sourceSlug !== mapping.slug) {
			throw new SourceError(
				"SOURCE_MAPPING_MISMATCH",
				`Product ${mapping.id} slug mismatch: expected '${mapping.slug}', found '${seo.sourceSlug}'`,
			);
		}

		const imageMapPath = path.join(dir, "图片映射与使用说明.md");
		assertExists(imageMapPath, `${mapping.id} 图片映射与使用说明.md`);
		const imageAltMap = parseImageMapTable(readUtf8(imageMapPath));

		const mainDir = path.join(dir, "images", "main");
		const detailDir = path.join(dir, "images", "detail");
		assertExists(mainDir, `${mapping.id} images/main`);
		assertExists(detailDir, `${mapping.id} images/detail`);
		const mainFiles = listFiles(mainDir, (name) => /\.(jpe?g)$/i.test(name));
		const detailFiles = listFiles(detailDir, (name) => /\.(jpe?g)$/i.test(name));
		if (mainFiles.length !== 1) {
			throw new SourceError(
				"SOURCE_PRODUCT_IMAGES",
				`Product ${mapping.id} must have exactly one main image, found ${mainFiles.length}`,
			);
		}
		if (detailFiles.length !== 3) {
			throw new SourceError(
				"SOURCE_PRODUCT_IMAGES",
				`Product ${mapping.id} must have exactly three detail crops, found ${detailFiles.length}`,
			);
		}

		const mainKey = `${mapping.id}:main`;
		const mainMappedAlt =
			imageAltMap[`images/main/${mainFiles[0]}`] || `${mapping.title} AI生成场景示意`;
		const mainAlt = ensureAiLabel(mainMappedAlt, "AI 示意，非真实产品实拍");
		const mainCaption = `${mapping.title} AI 生成场景示意图（AI 示意，非真实产品实拍），仅用于网站预览，不代表真实供货产品、精确结构或工程实拍`;
		const mainMedia = buildMediaRecord({
			sourceRoot,
			absPath: path.join(mainDir, mainFiles[0]),
			key: mainKey,
			collection: "products",
			ownerSlug: mapping.slug,
			role: "product_main",
			uploadFilename: `${mapping.slug}-main.jpg`,
			alt: mainAlt,
			caption: mainCaption,
		});
		mediaByKey.set(mainKey, mainMedia);
		usedKeys.push(mainKey);

		const detailRows = [];
		for (let index = 0; index < detailFiles.length; index += 1) {
			const file = detailFiles[index];
			const key = `${mapping.id}:detail:${index + 1}`;
			const mappedAlt =
				imageAltMap[`images/detail/${file}`] || `${mapping.title} 裁切细节示意`;
			const alt = ensureAiLabel(mappedAlt, "AI 示意，非独立拍摄细节图");
			const caption =
				"来自同一主视觉裁切，非独立拍摄细节图（AI 示意）；仅用于网站预览，不代表真实供货产品、精确结构或工程实拍";
			const media = buildMediaRecord({
				sourceRoot,
				absPath: path.join(detailDir, file),
				key,
				collection: "products",
				ownerSlug: mapping.slug,
				role: "product_detail",
				uploadFilename: `${mapping.slug}-detail-${String(index + 1).padStart(2, "0")}.jpg`,
				alt,
				caption,
			});
			mediaByKey.set(key, media);
			usedKeys.push(key);
			detailRows.push({
				image: { $media: key, alt, caption },
				alt,
				caption,
			});
		}

		const basicInfo = parseLabeledBullets(
			findSection(doc, "基础信息")?.lines ?? [],
		);
		const excerpt =
			cleanScalar(basicInfo["内容摘要"] ?? "") ||
			firstParagraph(findSection(doc, "产品介绍")?.lines ?? []);
		const includedSections = doc.sections.filter(
			(section) => !productHeadingsExcluded(section.heading),
		);
		const { blocks: body } = sectionBodyBlocks(
			includedSections,
			`${mapping.id.toLowerCase()}-body`,
		);
		const tags = tagsFromLabelText(
			findSection(doc, "关联标签")?.lines.join(" ") ?? "",
		);

		drafts.push({
			collection: "products",
			sourceId: mapping.id,
			slug: mapping.slug,
			locale: IMPORT_LOCALE,
			status: "draft",
			title: mapping.title,
			sourceFile: relativeSource(sourceRoot, docPath),
			data: {
				title: mapping.title,
				excerpt,
				body,
				cover: { $media: mainKey, alt: mainAlt, caption: mainCaption },
				primary_module: mapping.primaryModule,
				parameter_notes: PARAMETER_NOTES,
				main_images: [
					{
						image: { $media: mainKey, alt: mainAlt, caption: mainCaption },
						alt: mainAlt,
						caption: mainCaption,
					},
				],
				detail_images: detailRows,
				evidence_refs: [],
				public_claim_status: "pending_verification",
				content_origin: "ai_assisted_draft",
				seo_title: seo.seoTitle,
				seo_description: seo.metaDescription,
			},
			taxonomies: {
				product_category: [mapping.productCategory],
				...(tags.length > 0 ? { tag: tags } : {}),
			},
			references: {},
		});
	}

	return { drafts, mediaKeys: usedKeys };
}

function buildKnowledge(sourceRoot) {
	const knowledgeRoot = path.join(sourceRoot, SOURCE_PATHS.knowledgeRoot);
	assertExists(knowledgeRoot, SOURCE_PATHS.knowledgeRoot);
	const files = listFiles(knowledgeRoot, (name) => /^K\d{2}-.+\.md$/.test(name));
	const drafts = [];

	for (const mapping of KNOWLEDGE) {
		const matches = files.filter((name) => name.startsWith(`${mapping.id}-`));
		if (matches.length !== 1) {
			throw new SourceError(
				"SOURCE_KNOWLEDGE_DOC",
				`Expected exactly one knowledge document for ${mapping.id}, found ${matches.length}`,
			);
		}
		const docPath = path.join(knowledgeRoot, matches[0]);
		const rawText = readUtf8(docPath);
		const doc = parseMarkdownDocument(rawText);
		if (doc.title !== mapping.title) {
			throw new SourceError(
				"SOURCE_MAPPING_MISMATCH",
				`Knowledge ${mapping.id} title mismatch: expected '${mapping.title}', found '${doc.title}'`,
			);
		}
		const seo = extractSeo(rawText);
		if (seo.sourceSlug && seo.sourceSlug !== mapping.slug) {
			throw new SourceError(
				"SOURCE_MAPPING_MISMATCH",
				`Knowledge ${mapping.id} slug mismatch: expected '${mapping.slug}', found '${seo.sourceSlug}'`,
			);
		}
		const excerpt = firstParagraph(findSection(doc, "摘要")?.lines ?? []);
		const includedSections = doc.sections.filter(
			(section) => !knowledgeHeadingsExcluded(section.heading),
		);
		const { blocks: body } = sectionBodyBlocks(
			includedSections,
			`${mapping.id.toLowerCase()}-body`,
		);
		drafts.push({
			collection: "knowledge",
			sourceId: mapping.id,
			slug: mapping.slug,
			locale: IMPORT_LOCALE,
			status: "draft",
			title: mapping.title,
			sourceFile: relativeSource(sourceRoot, docPath),
			data: {
				title: mapping.title,
				excerpt,
				body,
				primary_module: mapping.primaryModule,
				article_type: mapping.articleType,
				sources: [],
				evidence_refs: [],
				public_claim_status: "pending_verification",
				content_origin: "ai_assisted_draft",
				seo_title: seo.seoTitle,
				seo_description: seo.metaDescription,
			},
			taxonomies: {
				knowledge_category: [mapping.knowledgeCategory],
			},
			references: {},
		});
	}

	return drafts;
}

function buildCases(sourceRoot, mediaByKey) {
	const casesRoot = path.join(sourceRoot, SOURCE_PATHS.casesRoot);
	assertExists(casesRoot, SOURCE_PATHS.casesRoot);
	const files = listFiles(casesRoot, (name) => /^C\d{2}-.+\.md$/.test(name));
	const drafts = [];
	const mediaKeys = [];

	for (const mapping of CASES) {
		const matches = files.filter((name) => name.startsWith(`${mapping.id}-`));
		if (matches.length !== 1) {
			throw new SourceError(
				"SOURCE_CASE_DOC",
				`Expected exactly one case document for ${mapping.id}, found ${matches.length}`,
			);
		}
		const docPath = path.join(casesRoot, matches[0]);
		const rawText = readUtf8(docPath);
		const doc = parseMarkdownDocument(rawText);
		if (doc.title !== mapping.title) {
			throw new SourceError(
				"SOURCE_MAPPING_MISMATCH",
				`Case ${mapping.id} title mismatch: expected '${mapping.title}', found '${doc.title}'`,
			);
		}
		const seo = extractSeo(rawText);
		if (seo.sourceSlug && seo.sourceSlug !== mapping.slug) {
			throw new SourceError(
				"SOURCE_MAPPING_MISMATCH",
				`Case ${mapping.id} slug mismatch: expected '${mapping.slug}', found '${seo.sourceSlug}'`,
			);
		}
		const excerpt = firstParagraph(findSection(doc, "案例摘要")?.lines ?? []);
		const includedSections = doc.sections.filter(
			(section) => !caseHeadingsExcluded(section.heading),
		);
		const { blocks: body } = sectionBodyBlocks(
			includedSections,
			`${mapping.id.toLowerCase()}-body`,
		);

		const number = mapping.id.slice(1);
		const coverPath = path.join(casesRoot, "images", `case-visual-${number}.jpg`);
		assertExists(coverPath, `${mapping.id} case cover image`);
		const coverKey = `${mapping.id}:cover`;
		const alt = `${mapping.title} AI生成视觉示意（AI 示意）`;
		const caption =
			"AI 生成的建筑/空间视觉示意图（AI 示意），不是本案例真实现场照片；虚构演示案例，不代表真实业绩";
		const coverMedia = buildMediaRecord({
			sourceRoot,
			absPath: coverPath,
			key: coverKey,
			collection: "cases",
			ownerSlug: mapping.slug,
			role: "case_cover",
			uploadFilename: `${mapping.slug}-cover.jpg`,
			alt,
			caption,
		});
		mediaByKey.set(coverKey, coverMedia);
		mediaKeys.push(coverKey);

		drafts.push({
			collection: "cases",
			sourceId: mapping.id,
			slug: mapping.slug,
			locale: IMPORT_LOCALE,
			status: "draft",
			title: mapping.title,
			sourceFile: relativeSource(sourceRoot, docPath),
			data: {
				title: mapping.title,
				excerpt,
				body,
				cover: { $media: coverKey, alt, caption },
				primary_module: mapping.primaryModule,
				independent_source_approved: false,
				independent_source_evidence_refs: [],
				public_client_name: "",
				redaction_completed: false,
				image_authorization_refs: [],
				evidence_refs: [],
				public_claim_status: "pending_verification",
				content_origin: "demo_draft",
				seo_title: seo.seoTitle,
				seo_description: seo.metaDescription,
			},
			taxonomies: {
				case_category: [mapping.caseCategory],
			},
			references: {},
		});
	}

	return { drafts, mediaKeys };
}

function buildServices(sourceRoot) {
	const pagesRoot = path.join(sourceRoot, SOURCE_PATHS.pagesRoot);
	const servicesPath = path.join(pagesRoot, "03-工程服务.md");
	assertExists(servicesPath, "03-工程服务.md");
	const rawText = readUtf8(servicesPath);
	const doc = parseMarkdownDocument(rawText);
	const scopeSection = findSection(doc, "服务范围");
	const boundarySection = findSection(doc, "服务边界");
	if (!scopeSection || !boundarySection) {
		throw new SourceError(
			"SOURCE_SERVICES_DOC",
			"03-工程服务.md must contain 服务范围 and 服务边界 sections",
		);
	}
	const scopeBulletLines = scopeSection.lines.filter((line) => /^[-*]\s+/.test(line.trim()));
	if (scopeBulletLines.length !== 5) {
		throw new SourceError(
			"SOURCE_SERVICES_DOC",
			`03-工程服务.md must contain exactly five service scope bullets, found ${scopeBulletLines.length}`,
		);
	}
	const scopeItems = scopeBulletLines.map((line) => line.trim().replace(/^[-*]\s+/, "").trim());
	const processStages = scopeItems.map((item) => {
		const colon = item.search(/[：:]/);
		if (colon < 0) {
			throw new SourceError(
				"SOURCE_SERVICES_DOC",
				`Service scope item is missing a stage separator: ${item}`,
			);
		}
		return {
			stage_name: item.slice(0, colon).trim(),
			stage_description: item.slice(colon + 1).trim(),
		};
	});
	const serviceScope = scopeItems.join("\n");
	const boundaries = firstParagraph(boundarySection.lines);
	const syntheticSections = [
		{ heading: "服务范围", lines: scopeBulletLines },
		{ heading: "服务边界", lines: boundarySection.lines },
	];

	const drafts = [];
	for (const mapping of SERVICES) {
		const { blocks: body } = sectionBodyBlocks(
			syntheticSections,
			`${mapping.slug}-body`,
		);
		drafts.push({
			collection: "services",
			sourceId: mapping.id,
			slug: mapping.slug,
			locale: IMPORT_LOCALE,
			status: "draft",
			title: mapping.title,
			sourceFile: relativeSource(sourceRoot, servicesPath),
			data: {
				title: mapping.title,
				body,
				primary_module: mapping.primaryModule,
				service_scope: serviceScope,
				process_stages: processStages.map((stage) => ({ ...stage })),
				boundaries,
				evidence_refs: [],
				public_claim_status: "pending_verification",
				content_origin: "ai_assisted_draft",
			},
			taxonomies: {
				service_category: [mapping.serviceCategory],
			},
			references: {},
		});
	}
	return drafts;
}

function buildSolutions(sourceRoot) {
	const pagesRoot = path.join(sourceRoot, SOURCE_PATHS.pagesRoot);
	const solutionsPath = path.join(pagesRoot, "02-解决方案.md");
	assertExists(solutionsPath, "02-解决方案.md");
	const rawText = readUtf8(solutionsPath);
	const doc = parseMarkdownDocument(rawText);
	const drafts = [];

	for (const mapping of SOLUTIONS) {
		const section = findSection(doc, mapping.title);
		if (!section) {
			throw new SourceError(
				"SOURCE_SOLUTIONS_DOC",
				`02-解决方案.md is missing section '${mapping.title}'`,
			);
		}
		const definition = firstParagraph(section.lines);
		if (!definition) {
			throw new SourceError(
				"SOURCE_SOLUTIONS_DOC",
				`Solution section '${mapping.title}' has no paragraph`,
			);
		}
		const excerpt = definition.length > 600 ? definition.slice(0, 600) : definition;
		const { blocks: body } = markdownFragmentToPortableText(
			[definition],
			`${mapping.slug}-body`,
		);
		const references = {
			related_products: mapping.relatedProducts.map(
				(id) => PRODUCTS.find((product) => product.id === id)?.slug,
			),
			related_cases: mapping.relatedCases.map(
				(id) => CASES.find((item) => item.id === id)?.slug,
			),
			related_services: [...mapping.relatedServices],
		};
		drafts.push({
			collection: "solutions",
			sourceId: mapping.id,
			slug: mapping.slug,
			locale: IMPORT_LOCALE,
			status: "draft",
			title: mapping.title,
			sourceFile: relativeSource(sourceRoot, solutionsPath),
			data: {
				title: mapping.title,
				excerpt,
				body,
				primary_module: mapping.primaryModule,
				solution_definition: definition,
				evidence_refs: [],
				public_claim_status: "pending_verification",
				content_origin: "ai_assisted_draft",
			},
			taxonomies: {
				solution_category: [mapping.solutionCategory],
			},
			references,
		});
	}
	return drafts;
}

function buildMatrixSuggestions(sourceRoot) {
	const matrixPath = path.join(
		sourceRoot,
		SOURCE_PATHS.indexRoot,
		"内容关联矩阵.md",
	);
	assertExists(matrixPath, "内容关联矩阵.md");
	const rawText = normalizeText(readUtf8(matrixPath));
	const productByTitle = new Map(PRODUCTS.map((item) => [item.title, item]));
	const knowledgeById = new Map(KNOWLEDGE.map((item) => [item.id, item]));
	const casesById = new Map(CASES.map((item) => [item.id, item]));
	const bodyLinks = [];
	let rows = 0;

	for (const rawLine of rawText.split("\n")) {
		const line = rawLine.trim();
		if (!line.startsWith("|")) continue;
		const cells = line
			.replace(/^\|/, "")
			.replace(/\|$/, "")
			.split("|")
			.map((cell) => cell.trim());
		if (cells.length < 3) continue;
		if (cells[0] === "产品" || /^-+$/.test(cells[0])) continue;
		const product = productByTitle.get(cells[0]);
		if (!product) continue;
		rows += 1;
		const knowledgeIds = cells[1].split(/[、,，]/).map((token) => token.trim()).filter(Boolean);
		const caseIds = cells[2].split(/[、,，]/).map((token) => token.trim()).filter(Boolean);
		for (const knowledgeId of knowledgeIds) {
			const knowledge = knowledgeById.get(knowledgeId);
			if (knowledge) {
				bodyLinks.push({
					from: { collection: "products", slug: product.slug, sourceId: product.id },
					to: { collection: "knowledge", slug: knowledge.slug, sourceId: knowledge.id },
					type: "product_to_knowledge",
					autoWritten: false,
				});
			}
		}
		for (const caseId of caseIds) {
			const caseItem = casesById.get(caseId);
			if (caseItem) {
				bodyLinks.push({
					from: { collection: "products", slug: product.slug, sourceId: product.id },
					to: { collection: "cases", slug: caseItem.slug, sourceId: caseItem.id },
					type: "product_to_case",
					autoWritten: false,
				});
			}
		}
	}

	const hubs = [];
	for (const mapping of SOLUTIONS) {
		for (const id of mapping.relatedProducts) {
			const target = PRODUCTS.find((item) => item.id === id);
			if (target) {
				hubs.push({
					from: { collection: "solutions", slug: mapping.slug },
					field: "related_products",
					to: { collection: "products", slug: target.slug },
				});
			}
		}
		for (const id of mapping.relatedCases) {
			const target = CASES.find((item) => item.id === id);
			if (target) {
				hubs.push({
					from: { collection: "solutions", slug: mapping.slug },
					field: "related_cases",
					to: { collection: "cases", slug: target.slug },
				});
			}
		}
		for (const slug of mapping.relatedServices) {
			hubs.push({
				from: { collection: "solutions", slug: mapping.slug },
				field: "related_services",
				to: { collection: "services", slug },
			});
		}
	}

	return { bodyLinks, hubs, matrixRows: rows, matrixSource: relativeSource(sourceRoot, matrixPath) };
}

function buildPageCopy(sourceRoot) {
	const pagesRoot = path.join(sourceRoot, SOURCE_PATHS.pagesRoot);
	const groups = [];
	for (const group of PAGE_COPY_GROUPS) {
		const filePath = path.join(pagesRoot, group.file);
		assertExists(filePath, `page copy ${group.file}`);
		const bytes = fs.readFileSync(filePath);
		const text = normalizeText(bytes.toString("utf8"));
		const doc = parseMarkdownDocument(text);
		const demoOrPlaceholder =
			group.id === "contact" ||
			group.id === "search-legal" ||
			/(?:待配置|待企业提供|演示|示例|\[[^\]]+\])/.test(text);
		groups.push({
			id: group.id,
			file: group.file,
			title: doc.title,
			sectionCount: doc.sections.length,
			sha256: `sha256:${sha256Hex(bytes)}`,
			readOnly: true,
			cmsWrite: false,
			publicationPolicy: "mapping_only_never_publish_or_default_build",
			demoOrPlaceholder,
		});
	}
	return groups;
}

function buildFaq(sourceRoot) {
	const faqPath = path.join(sourceRoot, SOURCE_PATHS.pagesRoot, "06-FAQ.md");
	assertExists(faqPath, "06-FAQ.md");
	const items = parseFaqItems(readUtf8(faqPath));
	return {
		cmsEntries: 0,
		sourceItems: items.length,
		faqExplainKnowledgeEntries: 0,
		items: items.map((item) => ({ ...item, cmsWrite: false })),
	};
}

/**
 * Read the 06-内容 pack (read-only) and build deterministic draft payloads,
 * media plan records, FAQ/page-copy manifests and link suggestions.
 */
export function buildDataset(sourceRootInput) {
	const sourceRoot = path.resolve(sourceRootInput);
	if (!fs.existsSync(sourceRoot) || !fs.statSync(sourceRoot).isDirectory()) {
		throw new SourceError("SOURCE_MISSING", `06-内容 source directory not found: ${sourceRoot}`);
	}

	const mediaByKey = new Map();
	const productResult = buildProducts(sourceRoot, mediaByKey);
	const knowledgeDrafts = buildKnowledge(sourceRoot);
	const caseResult = buildCases(sourceRoot, mediaByKey);
	const serviceDrafts = buildServices(sourceRoot);
	const solutionDrafts = buildSolutions(sourceRoot);
	const matrix = buildMatrixSuggestions(sourceRoot);
	const pageCopy = buildPageCopy(sourceRoot);
	const faq = buildFaq(sourceRoot);

	const media = [
		...productResult.mediaKeys.map((key) => mediaByKey.get(key)),
		...caseResult.mediaKeys.map((key) => mediaByKey.get(key)),
	];

	const drafts = {
		products: productResult.drafts,
		knowledge: knowledgeDrafts,
		cases: caseResult.drafts,
		services: serviceDrafts,
		solutions: solutionDrafts,
	};

	// Attach link suggestions to products only as read-only dry-run hints.
	const knowledgeSlugById = new Map(KNOWLEDGE.map((item) => [item.id, item.slug]));
	const caseSlugById = new Map(CASES.map((item) => [item.id, item.slug]));
	for (const product of drafts.products) {
		product.linkSuggestions = matrix.bodyLinks
			.filter((link) => link.from.sourceId === product.sourceId)
			.map((link) => ({
				collection: link.to.collection,
				slug: link.to.slug,
				type: link.type,
				autoWritten: false,
			}));
	}

	for (const collection of Object.keys(drafts)) {
		for (const draft of drafts[collection]) {
			if (!Array.isArray(draft.linkSuggestions)) draft.linkSuggestions = [];
			const fingerprint = fingerprintDraft(draft, mediaByKey);
			draft.sourceFingerprint = fingerprint;
			draft.data.authorization_scope = `${OWNERSHIP_SCOPE_PREFIX}${fingerprint}`;
		}
	}

	const counts = {
		products: drafts.products.length,
		knowledge: drafts.knowledge.length,
		cases: drafts.cases.length,
		solutions: drafts.solutions.length,
		services: drafts.services.length,
		projects: 0,
		faqCmsEntries: faq.cmsEntries,
		pageCopyGroups: pageCopy.length,
		media: media.length,
		mediaMain: media.filter((item) => item.role === "product_main").length,
		mediaDetail: media.filter((item) => item.role === "product_detail").length,
		mediaCaseCovers: media.filter((item) => item.role === "case_cover").length,
	};

	return {
		sourceRoot,
		sourceLayout: { ...SOURCE_PATHS },
		drafts,
		media,
		mediaByKey,
		faq,
		pageCopy,
		linkSuggestions: {
			body: matrix.bodyLinks,
			hubs: matrix.hubs,
			matrixRows: matrix.matrixRows,
			matrixSource: matrix.matrixSource,
			policy: "body_links_are_dry_run_suggestions_only; solution hub references use existing relation fields only",
		},
		knowledgeSlugById,
		caseSlugById,
		counts,
	};
}

export { sha1Hex, sha256Hex };
