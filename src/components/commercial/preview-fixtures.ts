import type { TaxonomyTerm } from "emdash";
import type { PublicCenterCollection } from "../../lib/content/contracts.ts";
import type {
	CollectionResult,
	ContentEntry,
	Locale,
	MediaValue,
} from "../../lib/emdash/types.ts";
import { PUBLIC_RELATION_TARGETS } from "../../lib/emdash/index.ts";
import { getContentCenter, isPublicCenterCollection } from "../content/catalog.ts";
import type { EmDashCollectionLoader } from "../../lib/emdash/query.ts";
import type {
	PublicEntryReader,
	PublicReferenceReader,
	PublicSearchCandidateResponse,
	PublicSearchFunction,
} from "../content/public-query.ts";
import productCategorySeed from "../../../industry-packs/advertising/taxonomies/product_category.json" with { type: "json" };
import caseCategorySeed from "../../../industry-packs/advertising/taxonomies/case_category.json" with { type: "json" };
import knowledgeCategorySeed from "../../../industry-packs/advertising/taxonomies/knowledge_category.json" with { type: "json" };
import serviceCategorySeed from "../../../industry-packs/advertising/taxonomies/service_category.json" with { type: "json" };
import solutionCategorySeed from "../../../industry-packs/advertising/taxonomies/solution_category.json" with { type: "json" };
import tagSeed from "../../../industry-packs/advertising/taxonomies/tag.json" with { type: "json" };
import demoPreviewContent from "./demo-preview-content.json" with { type: "json" };

export { PREVIEW_FIXTURE_ENABLED } from "./runtime-mode.ts";
export const PREVIEW_FIXTURE_TAG = "preview-fixture";
export const PREVIEW_PAGE_SLUGS = ["about", "privacy"] as const;

type FixtureDataLocale = "zh-cn" | "en";

interface FixtureCopy {
	readonly names: Readonly<Record<PublicCenterCollection, readonly string[]>>;
	readonly excerpt: string;
	readonly paragraphOne: string;
	readonly paragraphTwo: string;
	readonly componentLabel: string;
	readonly componentNote: string;
	readonly stageName: string;
	readonly stageDescription: string;
	readonly deliverable: string;
	readonly responsibleRole: string;
	readonly scope: string;
	readonly deliverables: string;
	readonly roles: string;
	readonly boundaries: string;
	readonly afterSales: string;
	readonly condition: string;
	readonly author: string;
	readonly source: string;
	readonly mediaTag: string;
	readonly aboutTitle: string;
}

const FIXTURE_COPY: Readonly<Record<FixtureDataLocale, FixtureCopy>> = {
	"zh-cn": {
		names: {
			products: ["预览产品 A · 模块化立面饰面", "预览产品 B · 发光字系统", "预览产品 C · 导视标识模块", "预览产品 D · 灯箱展示系统", "预览产品 E · 金属装饰构件", "预览产品 F · 工程形象包装"],
			cases: ["预览案例 A · 商业空间导视", "预览案例 B · 门店形象更新", "预览案例 C · 园区入口导视", "预览案例 D · 灯箱画面更新", "预览案例 E · 金属门头制作", "预览案例 F · 工程现场包装"],
			solutions: ["预览方案 A · 商业空间整合", "预览方案 B · 园区入口形象", "预览方案 C · 商场导视系统", "预览方案 D · 门店形象升级", "预览方案 E · 园区标识系统", "预览方案 F · 工程现场包装"],
			services: ["预览服务 A · 勘测与深化", "预览服务 B · 安装与验收", "预览服务 C · 画面输出", "预览服务 D · 标识制作", "预览服务 E · 运输与施工", "预览服务 F · 维护与更新"],
			knowledge: ["预览知识 A · 选型方法", "预览知识 B · 安装检查", "预览知识 C · 材料对比", "预览知识 D · 常见问题", "预览知识 E · 工艺说明", "预览知识 F · 维护问答"],
		},
		excerpt: "用于检查商业主题页面布局、筛选、详情与关联呈现的开发预览样例，不构成企业事实。",
		paragraphOne: "这是明确标记的 Preview Fixture 段落，用于验证标题、正文、图集、筛选和关联模块的视觉层次。它不是企业已核验事实，也不会进入正式发布或 Sitemap。",
		paragraphTwo: "关闭预览开关后，页面通过同一公开内容契约读取 EmDash 中已发布且获准公开的真实内容。",
		componentLabel: "预览组成模块",
		componentNote: "用于检查组成说明与响应式布局。",
		stageName: "预览阶段",
		stageDescription: "用于检查服务流程模块的排版与层次。",
		deliverable: "预览交付项",
		responsibleRole: "主题开发角色",
		scope: "仅用于本地开发预览的示例服务范围。",
		deliverables: "预览样式组件\n响应式布局\n内容状态检查",
		roles: "内容、设计与前端角色协作验证。",
		boundaries: "预览内容不构成承诺、报价、资质、质保或交付事实。",
		afterSales: "正式售后说明以企业发布并经审核的 CMS 内容为准。",
		condition: "适用于检查页面组件、筛选、分页、缺译和跨语言布局。",
		author: "Preview Fixture",
		source: "Preview Fixture（开发样例，非企业来源）",
		mediaTag: "预览示意",
		aboutTitle: "关于预览页面",
	},
	en: {
		names: {
			products: ["Preview Product A · Modular Facade Finish", "Preview Product B · Lettering System", "Preview Product C · Wayfinding Module", "Preview Product D · Lightbox Display System", "Preview Product E · Metal Detail", "Preview Product F · Site Identity Package"],
			cases: ["Preview Case A · Commercial Wayfinding", "Preview Case B · Storefront Refresh", "Preview Case C · Campus Entrance Signs", "Preview Case D · Lightbox Graphic Refresh", "Preview Case E · Metal Storefront", "Preview Case F · Site Identity Package"],
			solutions: ["Preview Solution A · Integrated Commercial Space", "Preview Solution B · Campus Entrance Identity", "Preview Solution C · Mall Wayfinding", "Preview Solution D · Storefront Upgrade", "Preview Solution E · Campus Sign System", "Preview Solution F · Site Identity Package"],
			services: ["Preview Service A · Survey and Detailing", "Preview Service B · Installation and Handover", "Preview Service C · Graphic Output", "Preview Service D · Sign Fabrication", "Preview Service E · Transport and Installation", "Preview Service F · Maintenance and Renewal"],
			knowledge: ["Preview Knowledge A · Selection Method", "Preview Knowledge B · Installation Checks", "Preview Knowledge C · Material Comparison", "Preview Knowledge D · Common Questions", "Preview Knowledge E · Process Notes", "Preview Knowledge F · Maintenance FAQ"],
		},
		excerpt: "A clearly marked development preview sample for reviewing layout, filtering, detail sections and related content. It is not an enterprise fact.",
		paragraphOne: "This is an explicitly marked Preview Fixture paragraph used to verify headings, body text, galleries, filters and related-content hierarchy. It is not verified company information and never enters production publishing or the Sitemap.",
		paragraphTwo: "With preview mode disabled, the same public content contract reads published and publicly approved records from EmDash.",
		componentLabel: "Preview component",
		componentNote: "Used to review composition notes and responsive layout.",
		stageName: "Preview stage",
		stageDescription: "Used to review the service process module.",
		deliverable: "Preview deliverable",
		responsibleRole: "Theme development role",
		scope: "Sample service scope for local development preview only.",
		deliverables: "Preview UI components\nResponsive layout\nContent-state checks",
		roles: "Content, design and frontend roles collaborate on validation.",
		boundaries: "Preview content is not a commitment, quotation, credential, warranty or delivery fact.",
		afterSales: "Production after-sales information comes from approved EmDash content.",
		condition: "Suitable for reviewing components, filters, pagination, fallback notices and multilingual layout.",
		author: "Preview Fixture",
		source: "Preview Fixture (development sample, not an enterprise source)",
		mediaTag: "PREVIEW",
		aboutTitle: "About this preview",
	},
};

interface FixtureDefinition {
	readonly collection: PublicCenterCollection;
	readonly slug: string;
	readonly sequence: number;
	readonly module: string;
	readonly category: string;
	readonly tags: readonly string[];
	readonly variant: number;
	readonly title?: string;
	readonly excerpt?: string;
	readonly categoryTerms?: readonly string[];
	readonly publishedAt?: string;
	readonly deliverables?: readonly string[];
	readonly serviceScope?: string;
	readonly articleType?: string;
	readonly contentFormat?: string;
	readonly problemStatement?: string;
	readonly solutionComponents?: readonly string[];
	readonly applicableConditions?: string;
}

const FIXTURE_DEFINITIONS: readonly FixtureDefinition[] = [
	{ collection: "products", slug: "preview-product-a", sequence: 0, module: "storefront", category: "storefront_signage_panel", tags: ["custom", "engineering_delivery"], variant: 0 },
	{ collection: "products", slug: "preview-product-b", sequence: 1, module: "letters", category: "letters_frontlit", tags: ["custom", "outdoor"], variant: 1 },
	{ collection: "products", slug: "preview-product-c", sequence: 2, module: "wayfinding", category: "wayfinding_directory", tags: ["engineering_delivery"], variant: 2 },
	{ collection: "products", slug: "preview-product-d", sequence: 3, module: "lightbox", category: "storefront_signage_lightbox", tags: ["custom"], variant: 3 },
	{ collection: "products", slug: "preview-product-e", sequence: 4, module: "metal", category: "metal_veneer", tags: ["outdoor"], variant: 4 },
	{ collection: "products", slug: "preview-product-f", sequence: 5, module: "site-pack", category: "site_pack_branding", tags: ["engineering_delivery"], variant: 5 },
	...(demoPreviewContent.cases as unknown as readonly FixtureDefinition[]),
	...(demoPreviewContent.solutions as unknown as readonly FixtureDefinition[]),
	...(demoPreviewContent.services as unknown as readonly FixtureDefinition[]),
	...(demoPreviewContent.knowledge as unknown as readonly FixtureDefinition[]),
];

interface FixtureRecord {
	readonly definition: FixtureDefinition;
	readonly entry: ContentEntry<Record<string, unknown>>;
	readonly terms: Readonly<Record<string, readonly string[]>>;
}

interface PreviewTaxonomySeedTerm {
	readonly slug: string;
	readonly label: string;
	readonly parent?: string;
}

const TAXONOMY_SEEDS: Readonly<Record<string, readonly PreviewTaxonomySeedTerm[]>> = {
	product_category: productCategorySeed.seed.terms,
	case_category: caseCategorySeed.seed.terms,
	knowledge_category: knowledgeCategorySeed.seed.terms,
	service_category: serviceCategorySeed.seed.terms,
	solution_category: solutionCategorySeed.seed.terms,
	tag: tagSeed.seed.terms,
};

function xmlEscape(value: string): string {
	return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function fixtureMedia(
	slug: string,
	title: string,
	caption: string,
	variant: number,
): MediaValue {
	// Preview-only sample imagery. These colors are baked into placeholder data-URI
	// SVGs and are content fixtures, never theme tokens or UI color sources.
	const palettes = [
		["#e8eef0", "#d7e2e6", "#3f6f82"],
		["#e9efed", "#d8e4df", "#3f7066"],
		["#f0ece7", "#e5dbd0", "#86664d"],
		["#ececf1", "#dcdde8", "#5d6285"],
	];
	const [background, surface, accent] = palettes[variant % palettes.length]!;
	const mark =
		variant % 4 === 0
			? '<path d="M690 548V242h210v306M742 320h98M742 380h98M742 440h98M580 548h420" />'
			: variant % 4 === 1
				? '<path d="M568 548V282l136-72 136 72v266M644 548V380h120v168M612 268l92-48 92 48" />'
				: variant % 4 === 2
					? '<path d="m704 196 152 86v178l-152 88-152-88V282zM552 282l152 90 152-90M704 372v176" />'
					: '<rect x="566" y="226" width="276" height="322" rx="8" /><path d="M566 318h276M652 318v230M714 382h82M714 444h82" />';
	const svg = [
		'<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="750" viewBox="0 0 1200 750">',
		"<defs>",
		`<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${background}"/><stop offset="1" stop-color="${surface}"/></linearGradient>`,
		'<pattern id="p" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M48 0H0v48" fill="none" stroke="rgba(36,52,61,.08)" stroke-width="1"/></pattern>',
		"</defs>",
		'<rect width="1200" height="750" fill="url(#g)"/>',
		'<rect width="1200" height="750" fill="url(#p)"/>',
		`<circle cx="930" cy="170" r="230" fill="${accent}" opacity=".18"/>`,
		`<circle cx="704" cy="390" r="224" fill="${accent}" opacity=".08" stroke="${accent}" stroke-opacity=".3"/>`,
		`<g fill="none" stroke="${accent}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" opacity=".92">${mark}</g>`,
		`<path d="M110 606h248M110 642h172" fill="none" stroke="${accent}" stroke-width="3" opacity=".58"/>`,
		`<text x="110" y="132" fill="${accent}" font-family="system-ui,sans-serif" font-size="22" font-weight="700" letter-spacing="4">PREVIEW</text>`,
		`<text x="110" y="180" fill="#24343d" font-family="system-ui,sans-serif" font-size="27" font-weight="650">${xmlEscape(title.slice(0, 30))}</text>`,
		`<text x="110" y="700" fill="#4d5b63" font-family="system-ui,sans-serif" font-size="19" opacity=".86">${xmlEscape(caption.slice(0, 86))}</text>`,
		"</svg>",
	].join("");
	return {
		id: `preview-media-${slug}`,
		src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
		provider: "local",
		filename: `${slug}.svg`,
		mimeType: "image/svg+xml",
		width: 1200,
		height: 750,
		focalX: 0.5,
		focalY: 0.5,
		alt: title,
		caption,
		meta: { preview_fixture: true },
	};
}

function portableText(slug: string, paragraphs: readonly string[]) {
	return paragraphs.map((text, index) => ({
		_type: "block",
		_key: `${slug}-p${index + 1}`,
		style: "normal",
		markDefs: [],
		children: [
			{
				_type: "span",
				_key: `${slug}-s${index + 1}`,
				marks: [],
				text,
			},
		],
	}));
}

function dataLocaleFor(requested: Locale): { dataLocale: FixtureDataLocale; fallbackLocale?: "en" } {
	if (requested === "zh-cn") return { dataLocale: "zh-cn" };
	if (requested === "en") return { dataLocale: "en" };
	return { dataLocale: "en", fallbackLocale: "en" };
}

function categoryTaxonomy(collection: PublicCenterCollection): string {
	return getContentCenter(collection).taxonomies.find((name) => name !== "tag") ?? "tag";
}

function buildFixtureData(
	definition: FixtureDefinition,
	dataLocale: FixtureDataLocale,
): ContentEntry<Record<string, unknown>> {
	const copy = FIXTURE_COPY[dataLocale];
	const names = copy.names[definition.collection];
	const title = definition.title ?? names[definition.sequence] ?? `${definition.collection} ${definition.sequence + 1}`;
	const excerpt = definition.excerpt ?? `${copy.excerpt} — ${title}`;
	const cover = fixtureMedia(`${definition.slug}-cover`, title, copy.mediaTag, definition.variant);
	const secondImage = fixtureMedia(`${definition.slug}-detail`, title, copy.mediaTag, definition.variant + 1);
	const day = String(18 - (definition.sequence + FIXTURE_DEFINITIONS.indexOf(definition)) % 12).padStart(2, "0");
	const publishedAt = definition.publishedAt ?? `2026-01-${day}T08:00:00.000Z`;
	const common: Record<string, unknown> = {
		id: `preview-${definition.slug}`,
		slug: definition.slug,
		title,
		excerpt,
		body: portableText(definition.slug, [copy.paragraphOne, copy.paragraphTwo]),
		...(definition.collection === "products" ? {} : { cover }),
		primary_module: definition.module,
		published_at: publishedAt,
		updated_at: publishedAt,
		status: "published",
		public_claim_status: "public_approved",
		content_origin: "demo_draft",
		preview_fixture: true,
		locale: dataLocale,
		seo_title: title,
		seo_description: excerpt,
	};

	let extra: Record<string, unknown> = {};
	if (definition.collection === "products") {
		const variants = [
			{ material: "aluminum", light_source_type: "frontlit_led", power_watt: 48, input_voltage_v: "24", installation_method: "wall_mounted", customizable: true, width_min_mm: 600, width_max_mm: 2400, height_min_mm: 400, height_max_mm: 1600, thickness_mm: 2.5 },
			{ material: "acrylic", light_source_type: "led_module", power_watt: 36, input_voltage_v: "12", installation_method: "wall_mounted", customizable: true, width_min_mm: 300, width_max_mm: 1200, height_min_mm: 300, height_max_mm: 900, thickness_mm: 18 },
			{ material: "stainless_steel", light_source_type: "none", power_watt: 0, input_voltage_v: "24", installation_method: "freestanding", customizable: true, width_min_mm: 400, width_max_mm: 1600, height_min_mm: 500, height_max_mm: 2200, thickness_mm: 3 },
		] as const;
		const selected = variants[definition.variant % variants.length]!;
		extra = {
			...selected,
			model_no: `PREVIEW-${definition.variant + 1}`,
			main_images: [
				{ image: cover, alt: title, caption: copy.mediaTag },
				{ image: secondImage, alt: title, caption: copy.mediaTag },
			],
			detail_images: [
				{ image: secondImage, alt: title, caption: copy.mediaTag },
				{ image: cover, alt: title, caption: copy.mediaTag },
			],
		};
	} else if (definition.collection === "solutions") {
		extra = {
			problem_statement: definition.problemStatement ?? copy.paragraphOne,
			solution_definition: copy.paragraphTwo,
			applicable_conditions: definition.applicableConditions ?? copy.condition,
			exclusion_conditions: copy.boundaries,
			solution_components: definition.solutionComponents
				? definition.solutionComponents.map((label) => ({ component_label: label, component_note: "" }))
				: [
						{ component_label: copy.componentLabel, component_note: copy.componentNote },
						{ component_label: copy.stageName, component_note: copy.stageDescription },
					],
		};
	} else if (definition.collection === "services") {
		extra = {
			service_scope: definition.serviceScope ?? copy.scope,
			deliverables: definition.deliverables ? definition.deliverables.join("\n") : copy.deliverables,
			roles: definition.title ? "" : copy.roles,
			boundaries: copy.boundaries,
			after_sales: copy.afterSales,
			process_stages: [
				{ stage_name: copy.stageName, stage_description: copy.stageDescription, deliverable: copy.deliverable, responsible_role: copy.responsibleRole },
				{ stage_name: copy.componentLabel, stage_description: copy.componentNote, deliverable: copy.deliverables, responsible_role: copy.roles },
			],
		};
	} else if (definition.collection === "knowledge") {
		extra = {
			article_type:
				definition.articleType ?? (definition.sequence % 2 === 1 ? "faq_explain" : "selection_guide"),
			...(definition.contentFormat ? { content_format: definition.contentFormat } : {}),
			author_name: copy.author,
			author_role: "Preview Fixture",
			sources: [copy.source],
		};
	}

	return {
		id: `preview-${definition.slug}`,
		data: { ...common, ...extra },
		edit: {} as ContentEntry<Record<string, unknown>>["edit"],
	};
}

function buildFixtureRecords(dataLocale: FixtureDataLocale): readonly FixtureRecord[] {
	return FIXTURE_DEFINITIONS.map((definition) => ({
		definition,
		entry: buildFixtureData(definition, dataLocale),
		terms: {
			[categoryTaxonomy(definition.collection)]: definition.categoryTerms ?? [definition.category],
			tag: definition.tags,
		},
	}));
}

const recordsByLocale: Partial<Record<FixtureDataLocale, readonly FixtureRecord[]>> = {};

function fixtureRecords(dataLocale: FixtureDataLocale): readonly FixtureRecord[] {
	recordsByLocale[dataLocale] ??= buildFixtureRecords(dataLocale);
	return recordsByLocale[dataLocale]!;
}

function recordsForCollection(
	collection: PublicCenterCollection,
	requestedLocale: Locale,
): readonly FixtureRecord[] {
	const { dataLocale } = dataLocaleFor(requestedLocale);
	return fixtureRecords(dataLocale).filter((record) => record.definition.collection === collection);
}

function humanizeTerm(slug: string): string {
	return slug
		.split(/[_-]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");
}

function termLabel(taxonomy: string, slug: string, requestedLocale: Locale): string {
	if (requestedLocale === "zh-cn") {
		const label = TAXONOMY_SEEDS[taxonomy]?.find((term) => term.slug === slug)?.label;
		if (label) return label;
	}
	return humanizeTerm(slug);
}

function taxonomyTerm(taxonomy: string, slug: string, locale: Locale, count?: number): TaxonomyTerm {
	return {
		id: `preview-term-${taxonomy}-${slug}`,
		name: taxonomy,
		slug,
		label: termLabel(taxonomy, slug, locale),
		...(typeof count === "number" ? { count } : {}),
		children: [],
		locale,
		translationGroup: null,
	};
}

export function previewFixtureTaxonomyTerms(
	taxonomy: string,
	locale: Locale,
): readonly TaxonomyTerm[] {
	const records = fixtureRecords(dataLocaleFor(locale).dataLocale);
	const definitions = TAXONOMY_SEEDS[taxonomy] ?? [];
	const buildTerm = (definition: PreviewTaxonomySeedTerm): TaxonomyTerm => {
		const children = definitions
			.filter((candidate) => candidate.parent === definition.slug)
			.map(buildTerm);
		const descendantSlugs = new Set<string>([definition.slug]);
		const collectChildren = (items: readonly TaxonomyTerm[]) => {
			for (const item of items) {
				descendantSlugs.add(item.slug);
				collectChildren(item.children ?? []);
			}
		};
		collectChildren(children);
		const count = records.filter((record) =>
			(record.terms[taxonomy] ?? []).some((slug) => descendantSlugs.has(slug)),
		).length;
		return {
			...taxonomyTerm(taxonomy, definition.slug, locale, count),
			...(definition.parent
				? { parentId: `preview-term-${taxonomy}-${definition.parent}` }
				: {}),
			children,
		};
	};
	return definitions.filter((definition) => !definition.parent).map(buildTerm);
}

export function previewFixtureTermsForEntries(
	collection: string,
	entryIds: readonly string[],
	locale: Locale,
): Map<string, Record<string, TaxonomyTerm[]>> {
	const result = new Map<string, Record<string, TaxonomyTerm[]>>();
	if (!isPublicCenterCollection(collection)) return result;
	const records = fixtureRecords(dataLocaleFor(locale).dataLocale);
	for (const id of new Set(entryIds)) {
		const record = records.find(
			(item) => item.definition.collection === collection && String(item.entry.data.id) === id,
		);
		if (!record) {
			result.set(id, {});
			continue;
		}
		const grouped: Record<string, TaxonomyTerm[]> = {};
		for (const [taxonomy, slugs] of Object.entries(record.terms)) {
			grouped[taxonomy] = slugs.map((slug) =>
				taxonomyTerm(
					taxonomy,
					slug,
					locale,
					records.filter((item) =>
						(item.terms[taxonomy] ?? []).includes(slug),
					).length,
				),
			);
		}
		result.set(id, grouped);
	}
	return result;
}

function stringValue(value: unknown): string {
	return typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
}

function recordValue(record: FixtureRecord, key: string): unknown {
	if (key === "tag") return record.definition.tags;
	if (key === categoryTaxonomy(record.definition.collection)) return record.definition.category;
	return record.entry.data[key];
}

function matchesExpected(actual: unknown, expected: unknown): boolean {
	if (Array.isArray(actual)) return actual.some((value) => matchesExpected(value, expected));
	if (Array.isArray(expected)) return expected.some((value) => stringValue(actual) === stringValue(value));
	if (expected && typeof expected === "object") {
		const numeric = Number(actual);
		if (!Number.isFinite(numeric)) return false;
		const range = expected as Record<string, unknown>;
		if (range.gt !== undefined && !(numeric > Number(range.gt))) return false;
		if (range.gte !== undefined && !(numeric >= Number(range.gte))) return false;
		if (range.lt !== undefined && !(numeric < Number(range.lt))) return false;
		if (range.lte !== undefined && !(numeric <= Number(range.lte))) return false;
		return true;
	}
	return stringValue(actual) === stringValue(expected);
}

function compareValues(left: unknown, right: unknown): number {
	if (typeof left === "number" && typeof right === "number") return left - right;
	return stringValue(left).localeCompare(stringValue(right));
}

async function fixtureCollectionLoaderImpl<T extends string, D = Record<string, unknown>>(
	type: T,
	filter?: Parameters<EmDashCollectionLoader>[1],
): Promise<CollectionResult<D>> {
	const empty: CollectionResult<D> = {
		entries: [],
		cacheHint: { tags: [] },
	};
	if (!isPublicCenterCollection(type)) {
		return empty;
	}
	const requestedLocale = (filter?.locale as Locale | undefined) ?? "zh-cn";
	const where = filter?.where ?? {};
	let matches = recordsForCollection(type, requestedLocale).filter((record) =>
		Object.entries(where).every(([key, expected]) => matchesExpected(recordValue(record, key), expected)),
	);
	const order = Object.entries(filter?.orderBy ?? {});
	if (order.length > 0) {
		matches = [...matches].sort((left, right) => {
			for (const [key, direction] of order) {
				const compared = compareValues(recordValue(left, key), recordValue(right, key));
				if (compared !== 0) return direction === "asc" ? compared : -compared;
			}
			return 0;
		});
	}
	const limit = Math.max(1, Math.min(48, filter?.limit ?? 12));
	const offset = filter?.offset ?? (Number.parseInt(filter?.cursor ?? "0", 10) || 0);
	const page = matches.slice(offset, offset + limit);
	const nextOffset = offset + page.length;
	const entries = page.map((record) => record.entry as ContentEntry<D>);
	return {
		entries,
		cacheHint: { tags: [] },
		...(nextOffset < matches.length ? { nextCursor: String(nextOffset), hasMore: true } : { hasMore: false }),
	} as unknown as CollectionResult<D>;
}

export const fixtureCollectionLoader =
	fixtureCollectionLoaderImpl as unknown as EmDashCollectionLoader;

export const fixtureEntryReader: PublicEntryReader = async (collection, slug, locale) => {
	if (!isPublicCenterCollection(collection)) {
		return { entry: null, error: new Error("PREVIEW_COLLECTION_UNSUPPORTED"), isPreview: false, cacheHint: { tags: [] } };
	}
	const { dataLocale, fallbackLocale } = dataLocaleFor(locale);
	const record = fixtureRecords(dataLocale).find(
		(item) => item.definition.collection === collection && item.definition.slug === slug,
	);
	return {
		entry: record?.entry ?? null,
		isPreview: false,
		cacheHint: { tags: [] },
		...(fallbackLocale ? { fallbackLocale } : {}),
	};
};

export const fixtureReferenceReader: PublicReferenceReader = async (
	collection,
	id,
	field,
	locale,
	options,
) => {
	const target =
		PUBLIC_RELATION_TARGETS[collection as keyof typeof PUBLIC_RELATION_TARGETS]?.[field];
	if (!target || !isPublicCenterCollection(target)) {
		return { entries: [], cacheHint: { tags: [] } };
	}
	const records = recordsForCollection(target, locale)
		.filter((record) => target !== collection || record.definition.slug !== id)
		.slice(0, options?.limit ?? 4);
	return { entries: records.map((record) => record.entry), cacheHint: { tags: [] } };
};

export const fixtureSearchFunction: PublicSearchFunction = async (
	query,
	options,
): Promise<PublicSearchCandidateResponse> => {
	const needle = query.trim().toLocaleLowerCase();
	const records = fixtureRecords(dataLocaleFor(options.locale).dataLocale).filter((record) => {
		if (!options.collections.includes(record.definition.collection)) return false;
		const haystack = `${String(record.entry.data.title)} ${String(record.entry.data.excerpt)}`.toLocaleLowerCase();
		return !needle || haystack.includes(needle);
	});
	const offset = Number.parseInt(options.cursor ?? "0", 10) || 0;
	const page = records.slice(offset, offset + options.limit);
	const nextOffset = offset + page.length;
	return {
		items: page.map((record) => ({
			collection: record.definition.collection,
			id: String(record.entry.data.id),
			slug: record.definition.slug,
		})),
		...(nextOffset < records.length ? { nextCursor: String(nextOffset) } : {}),
	};
};

export function previewPageEntry(
	slug: string,
	locale: Locale,
): ContentEntry<Record<string, unknown>> | null {
	if (slug !== "about" && slug !== "privacy") return null;
	const { dataLocale } = dataLocaleFor(locale);
	const copy = FIXTURE_COPY[dataLocale];
	const data: Record<string, unknown> = {
		id: `preview-page-${slug}`,
		slug,
		title: slug === "about" ? copy.aboutTitle : "Privacy",
		status: "published",
		content_origin: "demo_draft",
		preview_fixture: true,
		locale: dataLocale,
	};
	if (slug === "about") {
		data.content = portableText("preview-about", [copy.paragraphOne, copy.paragraphTwo]);
		data.facts = dataLocale === "zh-cn"
			? [
				{ value: "05", label: "个公开内容中心（预览布局）" },
				{ value: "04", label: "个标准服务阶段（预览布局）" },
				{ value: "01", label: "套统一公开内容契约（预览布局）" },
				{ value: "06", label: "组栅格验收样例（预览布局）" },
			]
			: [
				{ value: "05", label: "Public content centers (preview layout)" },
				{ value: "04", label: "Standard service stages (preview layout)" },
				{ value: "01", label: "Shared public content contract (preview layout)" },
				{ value: "06", label: "Grid review samples (preview layout)" },
			];
		data.timeline = dataLocale === "zh-cn"
			? [
				{ period: "阶段 01", title: "预览发展节点", description: "用于检查发展历程排版，不代表企业历史。" },
				{ period: "阶段 02", title: "预览能力节点", description: "关闭预览后，仅显示正式页面实际提供并获准公开的数据。" },
				{ period: "阶段 03", title: "预览交付节点", description: "此样例不会进入正式发布或 Sitemap。" },
				{ period: "阶段 04", title: "预览协同节点", description: "用于检查双列纵向时间轴的内容节奏。" },
				{ period: "阶段 05", title: "预览升级节点", description: "所有节点均为界面样例，并非企业事实。" },
			]
			: [
				{ period: "PHASE 01", title: "Preview milestone", description: "A layout sample only; not company history." },
				{ period: "PHASE 02", title: "Preview capability milestone", description: "Without preview mode, only supplied and publicly approved page data is shown." },
				{ period: "PHASE 03", title: "Preview delivery milestone", description: "This fixture never enters production publishing or the Sitemap." },
				{ period: "PHASE 04", title: "Preview collaboration milestone", description: "Used to review the two-column vertical timeline rhythm." },
				{ period: "PHASE 05", title: "Preview upgrade milestone", description: "Every milestone is interface sample data, not a company fact." },
			];
		data.certifications = dataLocale === "zh-cn"
			? [
				{ title: "预览资质展示位 A", issuer: "Preview Fixture", description: "非企业资质，仅用于验证认证卡片布局。" },
				{ title: "预览资质展示位 B", issuer: "Preview Fixture", description: "正式页面不会以样例替代可核验证明。" },
				{ title: "预览资质展示位 C", issuer: "Preview Fixture", description: "仅检查四列卡片与居中文本排版。" },
				{ title: "预览资质展示位 D", issuer: "Preview Fixture", description: "关闭预览后不显示这些展示位。" },
			]
			: [
				{ title: "Preview credential slot A", issuer: "Preview Fixture", description: "Not a company credential; used only to verify card layout." },
				{ title: "Preview credential slot B", issuer: "Preview Fixture", description: "Production pages never substitute samples for verifiable evidence." },
				{ title: "Preview credential slot C", issuer: "Preview Fixture", description: "Used only to review four-column cards and centered copy." },
				{ title: "Preview credential slot D", issuer: "Preview Fixture", description: "These placeholders disappear when preview mode is disabled." },
			];
	}
	return {
		id: `preview-page-${slug}`,
		data,
		edit: {} as ContentEntry<Record<string, unknown>>["edit"],
	};
}

export function previewPageFallbackLocale(locale: Locale): string | undefined {
	return dataLocaleFor(locale).fallbackLocale;
}
