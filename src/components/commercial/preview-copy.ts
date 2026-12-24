import type { Locale } from "../../lib/emdash/types.ts";

export type PreviewCopyKey =
	| "footer.previewPhone"
	| "footer.previewEmail"
	| "footer.previewAddress"
	| "footer.previewHours"
	| "float.phoneHours"
	| "float.phoneMobile"
	| "preview.badge"
	| "preview.title"
	| "preview.body"
	| "preview.hotline"
	| "preview.mobilePhone";

export type PreviewCopy = Readonly<Record<PreviewCopyKey, string>>;

const PREVIEW_COPY: Readonly<Record<Locale, PreviewCopy>> = {
	"zh-cn": {
		"preview.badge": "预览样例",
		"preview.title": "预览样例模式",
		"preview.body": "当前页面展示明确标记的预览样例，仅用于版式与交互检查。",
		"footer.previewPhone": "400-000-0000（预览样例）",
		"footer.previewEmail": "demo@example.com（预览样例）",
		"footer.previewAddress": "示例地址（预览样例）",
		"footer.previewHours": "周一至周六 9:00–18:00（预览样例）",
		"float.phoneHours": "工作时间：周一至周六 9:00–18:00",
		"float.phoneMobile": "手机 / 微信同号",
		"preview.hotline": "400-000-0000",
		"preview.mobilePhone": "138-0000-0000",
	},
	en: {
		"preview.badge": "Preview sample",
		"preview.title": "Preview sample mode",
		"preview.body": "This page shows clearly marked preview samples for layout and interaction review only.",
		"footer.previewPhone": "400-000-0000 (preview sample)",
		"footer.previewEmail": "demo@example.com (preview sample)",
		"footer.previewAddress": "Sample address (preview sample)",
		"footer.previewHours": "Mon–Sat 9:00–18:00 (preview sample)",
		"float.phoneHours": "Hours: Mon–Sat 9:00–18:00",
		"float.phoneMobile": "Mobile / WeChat",
		"preview.hotline": "400-000-0000",
		"preview.mobilePhone": "138-0000-0000",
	},
	es: {
		"preview.badge": "Muestra de vista previa",
		"preview.title": "Modo de muestra",
		"preview.body": "Esta página muestra ejemplos de vista previa claramente marcados solo para revisar el diseño y la interacción.",
		"footer.previewPhone": "400-000-0000 (muestra de vista previa)",
		"footer.previewEmail": "demo@example.com (muestra de vista previa)",
		"footer.previewAddress": "Dirección de ejemplo (muestra de vista previa)",
		"footer.previewHours": "Lun–Sáb 9:00–18:00 (muestra de vista previa)",
		"float.phoneHours": "Horario: lun–sáb 9:00–18:00",
		"float.phoneMobile": "Móvil / WeChat",
		"preview.hotline": "400-000-0000",
		"preview.mobilePhone": "138-0000-0000",
	},
	ru: {
		"preview.badge": "Пример предпросмотра",
		"preview.title": "Режим предпросмотра",
		"preview.body": "На странице показаны явно отмеченные примеры для проверки макета и взаимодействия.",
		"footer.previewPhone": "400-000-0000 (пример предпросмотра)",
		"footer.previewEmail": "demo@example.com (пример предпросмотра)",
		"footer.previewAddress": "Пример адреса (пример предпросмотра)",
		"footer.previewHours": "Пн–Сб 9:00–18:00 (пример предпросмотра)",
		"float.phoneHours": "Часы работы: Пн–Сб 9:00–18:00",
		"float.phoneMobile": "Мобильный / WeChat",
		"preview.hotline": "400-000-0000",
		"preview.mobilePhone": "138-0000-0000",
	},
	ar: {
		"preview.badge": "عينة معاينة",
		"preview.title": "وضع عينة المعاينة",
		"preview.body": "تعرض هذه الصفحة عينات معاينة موسومة بوضوح لمراجعة التخطيط والتفاعل فقط.",
		"footer.previewPhone": "400-000-0000 (عينة معاينة)",
		"footer.previewEmail": "demo@example.com (عينة معاينة)",
		"footer.previewAddress": "عنوان تجريبي (عينة معاينة)",
		"footer.previewHours": "الاثنين–السبت 9:00–18:00 (عينة معاينة)",
		"float.phoneHours": "ساعات العمل: الاثنين–السبت 9:00–18:00",
		"float.phoneMobile": "الجوال / WeChat",
		"preview.hotline": "400-000-0000",
		"preview.mobilePhone": "138-0000-0000",
	},
};

export function getPreviewCopy(locale: Locale): PreviewCopy {
	return PREVIEW_COPY[locale];
}
