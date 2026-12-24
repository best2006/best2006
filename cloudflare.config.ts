import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "my-emdash-site",
		compatibilityDate: "2026-02-24",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "./src/worker.ts",
		// Prefer the Asia-Pacific pool for fetch handlers so SSR requests can stay
		// closer to the project's D1/R2 resources and visitors in this region.
		// This is a best-effort Smart Placement hint, not a data-residency guarantee.
		placement: {
			mode: "smart",
			hint: "apac",
		},
		// Site imports and exports need Workers Paid; Free's 10 ms CPU limit is unsuitable for media hashing.
		// For larger transfers, optionally set a higher CPU limit and redeploy after changing the plan or setting.
		// limits: {
		// 	cpuMs: 300000,
		// },
		triggers: [
			triggers.scheduled({
				schedule: "* * * * *",
			}),
		],
		env: {
			// cf/config does not expose location hints for auto-provisioned D1/R2.
			// bestdb and bestoss are existing account resources; matching by name
			// binds this Worker to them instead of provisioning new resources.
			DB: bindings.d1({
				name: "bestdb",
			}),
			MEDIA: bindings.r2({
				name: "bestoss",
			}),
			EMDASH_ROOMS: bindings.durableObject({
				worker: "my-emdash-site",
				exportName: "EmDashRoom",
			}),
			// Sandboxed plugins require Worker Loader, available on Workers paid plans. Uncomment to enable:
			// LOADER: bindings.workerLoader(),
		},
		exports: {
			EmDashRoom: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
