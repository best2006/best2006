import type { APIContext } from "astro";
import { defineMiddleware } from "astro:middleware";

import { registerPublicShellCache } from "./components/navigation/public-shell-cache.ts";
import { resolveRequestLocale } from "./i18n/routing.ts";
import { handleProjectNativeGuard } from "./integrations/advertising-governance/project-api-guard.ts";

export const onRequest = defineMiddleware(
	async (context: APIContext, next) => {
		return handleProjectNativeGuard(
			{
				url: context.url,
				request: context.request,
				locals: context.locals,
			},
			async () => {
				const locale = resolveRequestLocale({ url: context.url });
				await registerPublicShellCache({
					method: context.request.method,
					pathname: context.url.pathname,
					locale,
					cache: context.cache,
				});
				return next();
			},
		);
	},
);
