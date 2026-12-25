import type { Locale } from "../lib/emdash/types.ts";
import { getLocaleDefinition } from "../lib/emdash/locales.ts";

export type LocalizedLabelReviewStatus = "source" | "draft";

export interface LocalizedContentLabel {
	readonly key: string;
	readonly text: string;
	readonly requestedLocale: Locale;
	readonly renderedLocale: Locale;
	readonly isFallback: boolean;
	readonly missing: boolean;
	readonly reviewStatus: LocalizedLabelReviewStatus;
}

type DraftLocale = Exclude<Locale, "zh-cn">;
type TranslationTuple = readonly [en: string, es: string, ru: string, ar: string];
type TranslationTable = Readonly<Record<string, TranslationTuple>>;

const DRAFT_LOCALES: readonly DraftLocale[] = ["en", "es", "ru", "ar"];

/**
 * Draft translations for fixed content-pack labels. The industry pack remains
 * the source for zh-cn labels; stable IDs, option codes and CMS values are
 * never translated or rewritten.
 */
const FIELD_LABELS: TranslationTable = {
	content_format: ["Content format", "Formato de contenido", "Формат материала", "صيغة المحتوى"],
	primary_module: ["Primary business module", "Módulo comercial principal", "Основной бизнес-модуль", "الوحدة التجارية الرئيسية"],
	material: ["Material", "Material", "Материал", "المادة"],
	manufacturing_process: ["Primary manufacturing process", "Proceso principal de fabricación", "Основной производственный процесс", "عملية التصنيع الرئيسية"],
	related_processes: ["Related processes", "Procesos relacionados", "Связанные технологии", "العمليات المرتبطة"],
	light_source_type: ["Light source type", "Tipo de fuente de luz", "Тип источника света", "نوع مصدر الإضاءة"],
	power_watt: ["Rated power (W)", "Potencia nominal (W)", "Номинальная мощность (Вт)", "القدرة المقدرة (واط)"],
	input_voltage_v: ["Input voltage (V)", "Voltaje de entrada (V)", "Входное напряжение (В)", "جهد الدخل (فولت)"],
	ip_rating: ["Ingress protection (IP)", "Grado de protección (IP)", "Степень защиты (IP)", "درجة الحماية (IP)"],
	installation_method: ["Installation method", "Método de instalación", "Способ установки", "طريقة التركيب"],
	width_min_mm: ["Minimum width (mm)", "Ancho mínimo (mm)", "Минимальная ширина (мм)", "الحد الأدنى للعرض (مم)"],
	width_max_mm: ["Maximum width (mm)", "Ancho máximo (mm)", "Максимальная ширина (мм)", "الحد الأقصى للعرض (مم)"],
	height_min_mm: ["Minimum height (mm)", "Altura mínima (mm)", "Минимальная высота (мм)", "الحد الأدنى للارتفاع (مم)"],
	height_max_mm: ["Maximum height (mm)", "Altura máxima (mm)", "Максимальная высота (мм)", "الحد الأقصى للارتفاع (مم)"],
	thickness_mm: ["Thickness (mm)", "Grosor (mm)", "Толщина (мм)", "السماكة (مم)"],
	customizable: ["Customizable", "Personalizable", "Возможность настройки", "قابل للتخصيص"],
	warranty_months: ["Warranty (months)", "Garantía (meses)", "Гарантия (мес.)", "الضمان (أشهر)"],
	article_type: ["Article type", "Tipo de artículo", "Тип статьи", "نوع المقال"],
	finish_options: ["Available finishes", "Acabados disponibles", "Варианты отделки", "التشطيبات المتاحة"],
	model_no: ["Model number", "Número de modelo", "Номер модели", "رقم الطراز"],
	parameter_notes: ["Parameter notes", "Notas de parámetros", "Примечания к параметрам", "ملاحظات المعلمات"],
	problem_statement: ["Customer need and core problem", "Necesidad y problema principal", "Потребность и ключевая проблема", "حاجة العميل والمشكلة الأساسية"],
	solution_definition: ["Overall solution approach", "Enfoque general de la solución", "Общий подход к решению", "نهج الحل العام"],
	applicable_conditions: ["Applicable conditions", "Condiciones aplicables", "Применимые условия", "الشروط المنطبقة"],
	exclusion_conditions: ["Exclusion conditions", "Condiciones de exclusión", "Условия исключения", "شروط الاستبعاد"],
};

const MODULE_LABELS: TranslationTable = {
	storefront: ["Storefront signage and retail frontage", "Rotulación de fachada y escaparate comercial", "Вывески и оформление витрин", "لافتات الواجهات وواجهات المتاجر"],
	letters: ["Illuminated and dimensional lettering", "Letras luminosas y volumétricas", "Световые и объемные буквы", "حروف مضيئة ومجسمة"],
	lightbox: ["Lightboxes and stretch-film lightboxes", "Cajas de luz y cajas de película tensada", "Лайтбоксы и световые панели", "صناديق مضيئة وصناديق أفلام مشدودة"],
	wayfinding: ["Wayfinding and information signage", "Señalización de orientación e información", "Навигационные и информационные указатели", "لافتات الإرشاد والمعلومات"],
	facility: ["Outdoor advertising structures and large signage", "Estructuras publicitarias exteriores y señalización de gran formato", "Наружные рекламные конструкции и крупные указатели", "منشآت إعلانية خارجية ولافتات كبيرة"],
	printing: ["Advertising printing and graphic output", "Impresión publicitaria y producción gráfica", "Рекламная печать и графический вывод", "الطباعة الإعلانية وإخراج الرسومات"],
	landscape: ["Green walls and landscape installations", "Muros verdes e instalaciones paisajísticas", "Зеленые стены и ландшафтные конструкции", "جدران خضراء وتركيبات مناظر طبيعية"],
	metal: ["Metal decoration and facade components", "Decoración metálica y componentes de fachada", "Металлический декор и фасадные элементы", "ديكور معدني ومكونات واجهات"],
	display: ["LED displays and digital signage", "Pantallas LED y señalización digital", "LED-экраны и цифровые указатели", "شاشات LED ولافتات رقمية"],
	"site-pack": ["Construction hoarding and site branding", "Vallas de obra e imagen de proyecto", "Строительные ограждения и оформление площадки", "أسوار مواقع البناء وهوية المشروع"],
};

const OPTION_LABELS: Readonly<Record<string, TranslationTable>> = {
	content_format: {
		concept: ["Concept", "Concepto", "Концепция", "مفهوم"],
		guide: ["Guide", "Guía", "Руководство", "دليل"],
		comparison: ["Comparison", "Comparación", "Сравнение", "مقارنة"],
		technical: ["Technical note", "Nota técnica", "Техническое описание", "ملاحظة فنية"],
		process: ["Process", "Proceso", "Процесс", "مسار العمل"],
		design: ["Design detailing", "Detalle de diseño", "Проектная детализация", "تفصيل التصميم"],
		standard: ["Standards", "Normas", "Стандарты", "المعايير"],
		troubleshooting: ["Troubleshooting", "Solución de fallos", "Поиск неисправностей", "اكتشاف الأعطال"],
		project: ["Project management", "Gestión de proyectos", "Управление проектом", "إدارة المشروع"],
	},
	material: {
		aluminum: ["Aluminum", "Aluminio", "Алюминий", "ألومنيوم"],
		stainless_steel: ["Stainless steel", "Acero inoxidable", "Нержавеющая сталь", "فولاذ مقاوم للصدأ"],
		acrylic: ["Acrylic", "Acrílico", "Акрил", "أكريليك"],
		galvanized_steel: ["Galvanized steel", "Acero galvanizado", "Оцинкованная сталь", "فولاذ مجلفن"],
		pvc: ["PVC", "PVC", "ПВХ", "بي في سي"],
		wood: ["Wood", "Madera", "Дерево", "خشب"],
		other: ["Other", "Otro", "Другое", "أخرى"],
	},
	manufacturing_process: {
		laser_cutting: ["Laser cutting", "Corte láser", "Лазерная резка", "القص بالليزر"],
		welding: ["Welding", "Soldadura", "Сварка", "اللحام"],
		bending: ["Bending", "Doblado", "Гибка", "الثني"],
		engraving: ["Engraving", "Grabado", "Гравировка", "النقش"],
		uv_printing: ["UV printing", "Impresión UV", "УФ-печать", "طباعة UV"],
		screen_printing: ["Screen printing", "Serigrafía", "Шелкография", "الطباعة الحريرية"],
		large_format_printing: ["Large-format printing", "Impresión de gran formato", "Широкоформатная печать", "الطباعة واسعة النطاق"],
		thermoforming: ["Thermoforming / vacuum forming", "Termoformado / moldeo al vacío", "Термоформование / вакуумная формовка", "التشكيل الحراري / التشكيل بالتفريغ"],
		other: ["Other", "Otro", "Другое", "أخرى"],
	},
	light_source_type: {
		led_module: ["LED modules", "Módulos LED", "Светодиодные модули", "وحدات LED"],
		led_strip: ["LED strips", "Tiras LED", "Светодиодные ленты", "شرائط LED"],
		led_neon_flex: ["Flexible LED neon", "Neón LED flexible", "Гибкий светодиодный неон", "نيون LED مرن"],
		backlit_led: ["Backlit LED", "LED retroiluminado", "LED с задней подсветкой", "LED بإضاءة خلفية"],
		frontlit_led: ["Front-lit LED", "LED con iluminación frontal", "LED с передней подсветкой", "LED بإضاءة أمامية"],
		external_floodlight: ["External floodlight", "Proyector exterior", "Внешний прожектор", "كشاف إضاءة خارجي"],
		none: ["No light source", "Sin fuente de luz", "Без источника света", "بدون مصدر إضاءة"],
		other: ["Other", "Otro", "Другое", "أخرى"],
	},
	input_voltage_v: {
		"12": ["DC 12 V", "CC 12 V", "DC 12 В", "DC 12 فولت"],
		"24": ["DC 24 V", "CC 24 V", "DC 24 В", "DC 24 فولت"],
		"36": ["DC 36 V", "CC 36 V", "DC 36 В", "DC 36 فولت"],
		"48": ["DC 48 V", "CC 48 V", "DC 48 В", "DC 48 فولت"],
		"110": ["AC 110 V", "CA 110 V", "AC 110 В", "AC 110 فولت"],
		"220": ["AC 220 V", "CA 220 V", "AC 220 В", "AC 220 فولت"],
	},
	ip_rating: {
		IP20: ["IP20 indoor finger protection", "IP20 protección contra contacto interior", "IP20 защита от прикосновения внутри", "IP20 حماية داخلية من اللمس"],
		IP44: ["IP44 splash protection", "IP44 protección contra salpicaduras", "IP44 защита от брызг", "IP44 حماية من الرذاذ"],
		IP54: ["IP54 dust and splash protected", "IP54 protección contra polvo y salpicaduras", "IP54 защита от пыли и брызг", "IP54 حماية من الغبار والرذاذ"],
		IP65: ["IP65 dust-tight and jet-water protected", "IP65 estanco al polvo y chorros de agua", "IP65 пыленепроницаемость и защита от струй", "IP65 محكم ضد الغبار ونفاثات الماء"],
		IP66: ["IP66 dust-tight and powerful-jet protected", "IP66 estanco al polvo y chorros potentes", "IP66 пыленепроницаемость и сильные струи", "IP66 محكم ضد الغبار والنفاثات القوية"],
		IP67: ["IP67 dust-tight and short-term immersion", "IP67 estanco al polvo e inmersión temporal", "IP67 пыленепроницаемость и кратковременное погружение", "IP67 محكم ضد الغبار والغمر المؤقت"],
		IP68: ["IP68 continuous immersion (per manufacturer conditions)", "IP68 inmersión continua (según condiciones del fabricante)", "IP68 непрерывное погружение (по условиям производителя)", "IP68 غمر مستمر (وفق شروط الشركة المصنعة)"],
	},
	installation_method: {
		wall_mounted: ["Wall mounted", "Montaje en pared", "Настенный монтаж", "تركيب على الحائط"],
		roof_mounted: ["Roof / top mounted", "Montaje en techo", "Монтаж на крыше/сверху", "تركيب على السقف"],
		freestanding: ["Freestanding", "Autoportante", "Отдельно стоящий", "قائم بذاته"],
		hanging: ["Hanging", "Colgado", "Подвесной", "معلق"],
		embedded: ["Embedded", "Empotrado", "Встроенный", "مدمج"],
		adhesive: ["Adhesive mounted", "Montaje adhesivo", "Клеевой монтаж", "تركيب لاصق"],
		other: ["Other", "Otro", "Другое", "أخرى"],
	},
	finish_options: {
		brushed: ["Brushed", "Cepillado", "Шлифованный", "مصقول"],
		mirror: ["Mirror", "Espejo", "Зеркальный", "مرآة"],
		painted: ["Painted", "Pintado", "Окрашенный", "مطلي"],
		powder_coated: ["Powder coated", "Recubrimiento en polvo", "Порошковое покрытие", "طلاء بودرة"],
		galvanized: ["Galvanized", "Galvanizado", "Оцинкованный", "مجلفن"],
		anodized: ["Anodized", "Anodizado", "Анодированный", "مؤكسد أنوديًا"],
		raw: ["Raw / untreated", "Sin tratar", "Без обработки", "خام / غير معالج"],
	},
	article_type: {
		selection_guide: ["Selection guide", "Guía de selección", "Руководство по выбору", "دليل الاختيار"],
		material_knowledge: ["Materials and components", "Materiales y componentes", "Материалы и компоненты", "مواد ومكونات"],
		process_technology: ["Processes and technology", "Procesos y tecnología", "Процессы и технологии", "عمليات وتقنية"],
		design_technical_development: ["Design and technical detailing", "Diseño y desarrollo técnico", "Проектирование и техническая детализация", "التصميم والتطوير الفني"],
		procurement_project: ["Procurement and project management", "Compras y gestión de proyectos", "Закупки и управление проектами", "المشتريات وإدارة المشاريع"],
		installation_acceptance: ["Installation and acceptance", "Instalación y recepción", "Монтаж и приемка", "التركيب والاستلام"],
		maintenance_troubleshooting: ["Maintenance and troubleshooting", "Mantenimiento y diagnóstico", "Обслуживание и устранение неполадок", "الصيانة واستكشاف الأخطاء"],
		faq_explain: ["FAQ and explanation", "Preguntas frecuentes y explicación", "Вопросы и пояснения", "الأسئلة الشائعة والتوضيح"],
		other: ["Other", "Otro", "Другое", "أخرى"],
	},
	primary_module: {
		general: ["General / unspecified", "General / sin especificar", "Общий / не указан", "عام / غير محدد"],
	},
};

const MODULE_CODES: Readonly<Record<string, string>> = {
	storefront: "P01",
	letters: "P02",
	lightbox: "P03",
	wayfinding: "P04",
	facility: "P05",
	printing: "P06",
	landscape: "P07",
	metal: "P08",
	display: "P09",
	"site-pack": "P10",
};

const UNIT_LABELS: Readonly<Record<string, Readonly<Record<Locale, string>>>> = {
	mm: { "zh-cn": "mm", en: "mm", es: "mm", ru: "мм", ar: "مم" },
	W: { "zh-cn": "W", en: "W", es: "W", ru: "Вт", ar: "واط" },
	V: { "zh-cn": "V", en: "V", es: "V", ru: "В", ar: "فولت" },
	month: { "zh-cn": "个月", en: "months", es: "meses", ru: "мес.", ar: "أشهر" },
};

export const CONTENT_LABEL_REVIEW_STATUS: Readonly<Record<Locale, LocalizedLabelReviewStatus>> = {
	"zh-cn": "source",
	en: "draft",
	es: "draft",
	ru: "draft",
	ar: "draft",
};

function sourceResult(
	key: string,
	requestedLocale: Locale,
	sourceLabel: string | null | undefined,
): LocalizedContentLabel {
	const text = typeof sourceLabel === "string" ? sourceLabel.trim() : "";
	const missing = requestedLocale !== "zh-cn" || !text;
	return {
		key,
		text: text || key,
		requestedLocale,
		renderedLocale: "zh-cn",
		isFallback: requestedLocale !== "zh-cn",
		missing,
		reviewStatus: CONTENT_LABEL_REVIEW_STATUS["zh-cn"],
	};
}

function translatedResult(
	key: string,
	requestedLocale: Locale,
	renderedLocale: DraftLocale,
	text: string,
): LocalizedContentLabel {
	return {
		key,
		text,
		requestedLocale,
		renderedLocale,
		isFallback: renderedLocale !== requestedLocale,
		missing: false,
		reviewStatus: CONTENT_LABEL_REVIEW_STATUS[renderedLocale],
	};
}

/**
 * Resolve a fixed label using the frozen fallback chain (es/ru/ar -> en ->
 * zh-cn; en -> zh-cn). A missing non-zh translation is explicitly returned as
 * a zh-cn fallback rather than disguised as translated copy.
 */
export function resolveLocalizedLabel(
	key: string,
	translations: TranslationTuple | undefined,
	requestedLocale: Locale,
	sourceLabel: string | null | undefined,
): LocalizedContentLabel {
	if (requestedLocale === "zh-cn") return sourceResult(key, requestedLocale, sourceLabel);
	const requestedIndex = DRAFT_LOCALES.indexOf(requestedLocale);
	const requestedText = requestedIndex >= 0 ? translations?.[requestedIndex]?.trim() : "";
	if (requestedText) {
		return translatedResult(key, requestedLocale, requestedLocale, requestedText);
	}
	for (const candidate of getLocaleDefinition(requestedLocale).fallbackChain) {
		if (candidate === "zh-cn") break;
		const index = DRAFT_LOCALES.indexOf(candidate);
		const candidateText = index >= 0 ? translations?.[index]?.trim() : "";
		if (candidateText) return translatedResult(key, requestedLocale, candidate, candidateText);
	}
	return sourceResult(key, requestedLocale, sourceLabel);
}

/** Human-readable label with an explicit actual-language suffix on fallback. */
export function formatLocalizedContentLabel(resolution: LocalizedContentLabel): string {
	if (!resolution.isFallback) return resolution.text;
	const rendered = getLocaleDefinition(resolution.renderedLocale);
	return `${resolution.text} (${rendered.nativeLabel})`;
}

export function localizeFieldLabel(
	fieldSlug: string,
	locale: Locale,
	sourceLabel: string | null | undefined,
): LocalizedContentLabel {
	return resolveLocalizedLabel(
		`field.${fieldSlug}`,
		FIELD_LABELS[fieldSlug],
		locale,
		sourceLabel,
	);
}

export function localizeOptionLabel(
	enumId: string,
	code: string,
	locale: Locale,
	sourceLabel: string | null | undefined,
): LocalizedContentLabel {
	return resolveLocalizedLabel(
		`option.${enumId}.${code}`,
		OPTION_LABELS[enumId]?.[code],
		locale,
		sourceLabel,
	);
}

export function localizeModuleName(
	moduleId: string,
	locale: Locale,
	sourceLabel: string | null | undefined,
): LocalizedContentLabel {
	return resolveLocalizedLabel(
		`module.${moduleId}`,
		MODULE_LABELS[moduleId],
		locale,
		sourceLabel,
	);
}

export function localizePrimaryModuleOption(
	code: string,
	locale: Locale,
	sourceLabel: string | null | undefined,
): LocalizedContentLabel {
	const key = `option.primary_module.${code}`;
	if (code === "general") {
		return resolveLocalizedLabel(key, OPTION_LABELS.primary_module.general, locale, sourceLabel);
	}
	const resolved = resolveLocalizedLabel(key, MODULE_LABELS[code], locale, sourceLabel);
	if (locale === "zh-cn") return resolved;
	const moduleCode = MODULE_CODES[code];
	if (!moduleCode || resolved.text.startsWith(moduleCode)) return { ...resolved, key };
	return { ...resolved, key, text: `${moduleCode} · ${resolved.text}` };
}

export function localizeUnit(unit: string | null | undefined, locale: Locale): string {
	if (!unit) return "";
	return UNIT_LABELS[unit]?.[locale] ?? unit;
}

export function formatLocalizedNumber(value: number, locale: Locale): string {
	if (!Number.isFinite(value)) return "";
	return new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(value);
}

export function formatLocalizedNumericValue(
	value: string | number,
	unit: string | null | undefined,
	locale: Locale,
): string {
	const numeric = typeof value === "number" ? value : Number(value);
	const formatted = Number.isFinite(numeric) ? formatLocalizedNumber(numeric, locale) : String(value);
	const localizedUnit = localizeUnit(unit, locale);
	return localizedUnit ? `${formatted} ${localizedUnit}` : formatted;
}
