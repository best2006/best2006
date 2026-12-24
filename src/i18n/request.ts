import { createTranslator } from "./index.ts";
import { resolveRequestLocale, type RequestLocaleContext } from "./routing.ts";

export function createRequestI18n(context: RequestLocaleContext) {
	const locale = resolveRequestLocale(context);
	return createTranslator(locale);
}
