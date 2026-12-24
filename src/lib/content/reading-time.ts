const CJK_RE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g;
const WORD_RE = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectPortableText(value: unknown, output: string[]): void {
	if (Array.isArray(value)) {
		for (const item of value) collectPortableText(item, output);
		return;
	}
	if (!isRecord(value)) return;
	if (typeof value.text === "string") output.push(value.text);
	if (Array.isArray(value.children)) {
		for (const child of value.children) collectPortableText(child, output);
	}
	if (typeof value.caption === "string") output.push(value.caption);
}

/**
 * Coarse reading-time estimate for public content. It is derived from the
 * Portable Text payload at render time and never stored as a CMS field.
 */
export function estimateReadingMinutes(value: unknown): number {
	const parts: string[] = [];
	collectPortableText(value, parts);
	const text = parts.join(" ");
	const cjkCount = (text.match(CJK_RE) ?? []).length;
	const wordCount = (text.replace(CJK_RE, " ").match(WORD_RE) ?? []).length;
	const minutes = cjkCount / 300 + wordCount / 200;
	return Math.max(1, Math.ceil(minutes));
}
