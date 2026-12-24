/**
 * Frozen A1 content-import mapping and guard constants.
 *
 * These values implement the QA-approved A0/A1 mapping (plan V1.1 §8.3/§8.4).
 * Nothing in this module writes to the CMS or reads .env files.
 */

export const IMPORT_LOCALE = "zh-cn";
export const OWNERSHIP_SCOPE_PREFIX = "internal_import:content-pack-v1:";
export const PARAMETER_NOTES = "演示稿，技术参数待企业提供正式资料后核验";

export const COLLECTION_ORDER = ["products", "knowledge", "cases", "services", "solutions"];

export const GOVERNED_PUBLIC_COLLECTIONS = new Set([
	"products",
	"knowledge",
	"cases",
	"services",
	"solutions",
]);

export const ALLOWED_IMPORT_STATUSES = new Set(["draft"]);
export const ALLOWED_IMPORT_CLAIM_STATUSES = new Set(["pending_verification"]);
export const ALLOWED_IMPORT_ORIGINS = new Set(["demo_draft", "ai_assisted_draft"]);
export const AI_LABEL = "AI 示意";

export const EXPECTED_COUNTS = Object.freeze({
	products: 12,
	knowledge: 10,
	cases: 6,
	solutions: 4,
	services: 5,
	projects: 0,
	faqCmsEntries: 0,
	pageCopyGroups: 7,
	media: 54,
	mediaMain: 12,
	mediaDetail: 36,
	mediaCaseCovers: 6,
});

/** Only these exact 8 canonical tag slugs may ever be written. */
export const ALLOWED_TAG_SLUGS = Object.freeze([
	"outdoor",
	"custom",
	"aluminum_alloy",
	"stainless_steel",
	"energy_saving",
	"waterproof",
	"engineering_delivery",
	"safety_compliance",
]);
export const CANONICAL_TAGS = ALLOWED_TAG_SLUGS;

/**
 * Deterministic keyword -> canonical tag mapping. A tag is written only when
 * the 06 source "关联标签" list contains the exact canonical keyword below.
 * Free-form 06 keywords are never injected into the tag taxonomy.
 */
export const TAG_KEYWORD_MAP = Object.freeze({
	户外: "outdoor",
	定制: "custom",
	铝合金: "aluminum_alloy",
	不锈钢: "stainless_steel",
	节能: "energy_saving",
	防水: "waterproof",
	工程交付: "engineering_delivery",
	安全合规: "safety_compliance",
});

export const ALLOWED_PRIMARY_MODULES = Object.freeze([
	"general",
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

export const ALLOWED_PRODUCT_CATEGORIES = Object.freeze([
	"storefront_signage",
	"storefront_signage_letters",
	"storefront_signage_lightbox",
	"storefront_signage_panel",
	"letters",
	"letters_backlit",
	"letters_frontlit",
	"letters_nonlit",
	"lightbox",
	"lightbox_uv_soft_film",
	"lightbox_acrylic",
	"lightbox_ultra_thin",
	"wayfinding",
	"wayfinding_directory",
	"wayfinding_room_sign",
	"wayfinding_safety",
	"outdoor_facility",
	"facility_pylon",
	"facility_billboard_frame",
	"printing_display",
	"printing_banner",
	"printing_uv_flatbed",
	"printing_film",
	"landscape_installation",
	"metal_component",
	"metal_veneer",
	"metal_grille",
	"display_led",
	"display_led_screen",
	"display_digital_sign",
	"site_pack",
	"site_pack_fence",
	"site_pack_branding",
	"accessories",
]);

export const ALLOWED_ARTICLE_TYPES = Object.freeze([
	"selection_guide",
	"material_knowledge",
	"process_technology",
	"design_technical_development",
	"procurement_project",
	"installation_acceptance",
	"maintenance_troubleshooting",
	"faq_explain",
	"other",
]);

export const ALLOWED_KNOWLEDGE_CATEGORIES = Object.freeze([
	"product_selection_application",
	"material_component",
	"making_process_technology",
	"design_technical_development",
	"quote_procurement_project",
	"installation_acceptance",
	"maintenance_troubleshooting",
]);

export const ALLOWED_CASE_CATEGORIES = Object.freeze([
	"storefront",
	"letters",
	"lightbox",
	"wayfinding",
	"facility",
	"printing",
	"landscape",
	"metal",
	"display",
	"site_pack",
	"integrated",
]);

export const ALLOWED_SOLUTION_CATEGORIES = Object.freeze([
	"storefront_upgrade",
	"commercial_space_wayfinding",
	"construction_site_branding",
	"exhibition_and_retail",
	"facade_metal_decoration",
	"multi_scene_integrated",
]);

export const ALLOWED_SERVICE_CATEGORIES = Object.freeze([
	"survey_design",
	"manufacturing",
	"installation_delivery",
	"maintenance_after_sales",
	"consulting_project_management",
]);

export const PRODUCTS = Object.freeze([
	{ id: "P01", slug: "aluminum-baffle-ceiling", title: "铝方通吊顶系统", primaryModule: "metal", productCategory: "metal_grille" },
	{ id: "P02", slug: "aluminum-grille-system", title: "铝格栅装饰系统", primaryModule: "metal", productCategory: "metal_grille" },
	{ id: "P03", slug: "metal-decorative-panel", title: "金属装饰板", primaryModule: "metal", productCategory: "metal_component" },
	{ id: "P04", slug: "illuminated-letter-signage", title: "发光字标识系统", primaryModule: "letters", productCategory: "letters" },
	{ id: "P05", slug: "curtain-wall-accessories", title: "建筑幕墙配套系统", primaryModule: "metal", productCategory: "metal_component" },
	{ id: "P06", slug: "aluminum-panel-ceiling", title: "铝单板吊顶系统", primaryModule: "metal", productCategory: "metal_veneer" },
	{ id: "P07", slug: "aluminum-louver-system", title: "铝百叶系统", primaryModule: "metal", productCategory: "metal_component" },
	{ id: "P08", slug: "metal-decorative-grille", title: "金属装饰格栅", primaryModule: "metal", productCategory: "metal_grille" },
	{ id: "P09", slug: "perforated-aluminum-panel", title: "冲孔铝板", primaryModule: "metal", productCategory: "metal_veneer" },
	{ id: "P10", slug: "aluminum-composite-panel", title: "铝塑复合板", primaryModule: "general", productCategory: "metal_component" },
	{ id: "P11", slug: "aluminum-ceiling-system", title: "铝合金天花系统", primaryModule: "metal", productCategory: "metal_component" },
	{ id: "P12", slug: "metal-sunshade-system", title: "金属遮阳系统", primaryModule: "metal", productCategory: "metal_component" },
]);

export const KNOWLEDGE = Object.freeze([
	{ id: "K01", slug: "ceiling-baffle-vs-grille", title: "铝方通与铝格栅：两类开放式吊顶如何选择", articleType: "selection_guide", knowledgeCategory: "product_selection_application", primaryModule: "metal" },
	{ id: "K02", slug: "metal-panel-selection", title: "金属装饰板选型：基材、表面处理与使用环境", articleType: "material_knowledge", knowledgeCategory: "material_component", primaryModule: "metal" },
	{ id: "K03", slug: "curtain-wall-metal-accessories", title: "建筑幕墙配套金属构件：深化设计需要核对什么", articleType: "design_technical_development", knowledgeCategory: "design_technical_development", primaryModule: "metal" },
	{ id: "K04", slug: "perforated-aluminum-design", title: "冲孔铝板设计要点：孔型、开孔率与加强方式", articleType: "design_technical_development", knowledgeCategory: "design_technical_development", primaryModule: "metal" },
	{ id: "K05", slug: "illuminated-signage-guide", title: "发光字与商业标识：从视觉设计到现场安装", articleType: "installation_acceptance", knowledgeCategory: "installation_acceptance", primaryModule: "letters" },
	{ id: "K06", slug: "louvers-and-sunshades", title: "铝百叶与金属遮阳：立面表达和功能需求如何平衡", articleType: "selection_guide", knowledgeCategory: "product_selection_application", primaryModule: "metal" },
	{ id: "K07", slug: "aluminum-composite-panel-boundaries", title: "铝塑复合板在广告制作与建筑装饰中的应用边界", articleType: "material_knowledge", knowledgeCategory: "material_component", primaryModule: "general" },
	{ id: "K08", slug: "ceiling-mep-coordination", title: "金属吊顶工程施工前的机电综合与节点确认", articleType: "installation_acceptance", knowledgeCategory: "installation_acceptance", primaryModule: "metal" },
	{ id: "K09", slug: "metal-finish-joints-and-mockups", title: "金属装饰工程的收口、分缝与样板管理", articleType: "process_technology", knowledgeCategory: "making_process_technology", primaryModule: "metal" },
	{ id: "K10", slug: "advertising-engineering-workflow", title: "广告工程项目从需求沟通到交付的协作流程", articleType: "procurement_project", knowledgeCategory: "quote_procurement_project", primaryModule: "general" },
]);

export const CASES = Object.freeze([
	{ id: "C01", slug: "commercial-complex-facade-signage", title: "城市商业综合体外立面与入口标识", caseCategory: "metal", primaryModule: "metal" },
	{ id: "C02", slug: "office-park-baffle-ceiling", title: "办公园区铝方通公共空间吊顶", caseCategory: "metal", primaryModule: "metal" },
	{ id: "C03", slug: "showroom-grille-lighting", title: "商业展厅铝格栅与灯光一体化", caseCategory: "metal", primaryModule: "metal" },
	{ id: "C04", slug: "public-building-perforated-panel", title: "公共建筑冲孔铝板装饰界面", caseCategory: "metal", primaryModule: "metal" },
	{ id: "C05", slug: "retail-store-illuminated-signage", title: "商业门店发光字与门头更新", caseCategory: "storefront", primaryModule: "letters" },
	{ id: "C06", slug: "facade-sunshade-louver", title: "建筑外立面金属遮阳与百叶配套", caseCategory: "metal", primaryModule: "metal" },
]);

export const SOLUTIONS = Object.freeze([
	{
		id: "S01",
		slug: "advertising-engineering",
		title: "广告工程解决方案",
		solutionCategory: "multi_scene_integrated",
		primaryModule: "general",
		relatedProducts: ["P04", "P10", "P03"],
		relatedCases: ["C01", "C05"],
		relatedServices: ["survey-design", "manufacturing", "installation-delivery"],
	},
	{
		id: "S02",
		slug: "metal-decoration",
		title: "金属装饰解决方案",
		solutionCategory: "facade_metal_decoration",
		primaryModule: "metal",
		relatedProducts: ["P01", "P02", "P03", "P06", "P08", "P09", "P11"],
		relatedCases: ["C02", "C03", "C04"],
		relatedServices: ["survey-design", "manufacturing", "installation-delivery", "maintenance-after-sales"],
	},
	{
		id: "S03",
		slug: "facade-accessories",
		title: "建筑外立面配套解决方案",
		solutionCategory: "facade_metal_decoration",
		primaryModule: "metal",
		relatedProducts: ["P05", "P07", "P12"],
		relatedCases: ["C01", "C06"],
		relatedServices: ["survey-design", "installation-delivery"],
	},
	{
		id: "S04",
		slug: "advertising-production",
		title: "广告制作相关方案",
		solutionCategory: "multi_scene_integrated",
		primaryModule: "general",
		relatedProducts: ["P04", "P10", "P03"],
		relatedCases: ["C05", "C01"],
		relatedServices: ["consulting-project-management", "manufacturing", "installation-delivery"],
	},
]);

export const SERVICES = Object.freeze([
	{ id: "SV01", slug: "survey-design", title: "勘测与深化设计", serviceCategory: "survey_design", primaryModule: "general" },
	{ id: "SV02", slug: "manufacturing", title: "制作加工", serviceCategory: "manufacturing", primaryModule: "general" },
	{ id: "SV03", slug: "installation-delivery", title: "安装交付", serviceCategory: "installation_delivery", primaryModule: "general" },
	{ id: "SV04", slug: "maintenance-after-sales", title: "维护与售后", serviceCategory: "maintenance_after_sales", primaryModule: "general" },
	{ id: "SV05", slug: "consulting-project-management", title: "咨询与项目管理", serviceCategory: "consulting_project_management", primaryModule: "general" },
]);

export const PAGE_COPY_GROUPS = Object.freeze([
	{ id: "home", file: "01-首页内容.md" },
	{ id: "solutions", file: "02-解决方案.md" },
	{ id: "services", file: "03-工程服务.md" },
	{ id: "about", file: "04-关于我们.md" },
	{ id: "contact", file: "05-联系我们.md" },
	{ id: "faq", file: "06-FAQ.md" },
	{ id: "search-legal", file: "07-搜索与法律辅助页面.md" },
]);

/** Sources are resolved under the read-only 06-内容 root. */
export const SOURCE_PATHS = Object.freeze({
	productsRoot: "V1.1-01-产品中心-文案与图片",
	knowledgeRoot: "V1.1-02-知识中心-10篇完整文章/02-知识中心",
	casesRoot: "V1.1-03-案例中心-6个演示案例/03-案例中心",
	pagesRoot: "V1.1-04-全站页面文案/04-全站页面",
	indexRoot: "V1.1-05-总索引与录入说明/05-总索引与录入",
});

export const PILOT_SELECTION = Object.freeze({
	products: ["P01"],
	knowledge: ["K01"],
	cases: ["C01"],
	solutions: ["advertising-engineering"],
	services: ["survey-design"],
});

export const EXIT_CODES = Object.freeze({
	OK: 0,
	VALIDATION_ERROR: 1,
	CONFLICT: 2,
	USAGE_ERROR: 3,
	RUNTIME_ERROR: 4,
});

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
