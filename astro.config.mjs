import cloudflare from "@astrojs/cloudflare";
import { cacheCloudflare } from "@astrojs/cloudflare/cache";
import react from "@astrojs/react";
import { d1, r2 } from "@emdash-cms/cloudflare";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import { createAdvertisingGovernanceHostDescriptor } from "./src/integrations/advertising-governance/plugin-descriptor.ts";
import { createSiteOperationsHostDescriptor } from "./src/integrations/site-operations/plugin-descriptor.ts";
import { buildPublicRouteRules } from "./src/theme/route-rules.mjs";

export default defineConfig({
	output: "server",
	adapter: cloudflare(),
	i18n: {
		locales: ["zh-cn", "en", "es", "ru", "ar"],
		defaultLocale: "zh-cn",
		fallback: {
			en: "zh-cn",
			es: "en",
			ru: "en",
			ar: "en",
		},
		routing: {
			prefixDefaultLocale: false,
			fallbackType: "rewrite",
		},
	},
	cache: {
		provider: cacheCloudflare(),
	},
	routeRules: buildPublicRouteRules(),
	image: {
		layout: "constrained",
		responsiveStyles: true,
	},
	integrations: [
		react(),
		emdash({
			database: d1({ binding: "DB", session: "disabled", coalesce: false }),
			storage: r2({ binding: "MEDIA" }),
			plugins: [
				createAdvertisingGovernanceHostDescriptor(),
				createSiteOperationsHostDescriptor(),
			],
			fonts: false,
			mcp: false,
			admin: {
				locales: ["zh-CN", "en"],
			},
		}),
	],
	vite: {
		plugins: [tailwindcss()],
	},
	devToolbar: { enabled: false },
});
