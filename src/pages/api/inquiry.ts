import type { APIContext, APIRoute } from "astro";
import { getDb } from "emdash/runtime";

import brandConfigJson from "../../../site-config/brand.json" with { type: "json" };
import { createDurableInquiryDependencies } from "../../integrations/site-operations/inquiry-runtime.ts";
import { createSiteOperationsRepository } from "../../integrations/site-operations/repository.ts";
import {
	createInquiryPostHandler,
	createRuntimeInquiryDependencies,
	toInquiryHttpResponse,
} from "../../lib/content/inquiry/index.ts";

const brandConfig = brandConfigJson as unknown as {
	readonly legal?: { readonly privacyPolicyVersion?: string };
};
const configuredPolicyVersion = brandConfig.legal?.privacyPolicyVersion?.trim();
const acceptedConsentVersions = [
	configuredPolicyVersion && configuredPolicyVersion.length <= 100
		? configuredPolicyVersion
		: "placeholder-policy-v1",
];

// Non-runtime fallback (unit/smoke imports without EmDash middleware). This
// in-memory handler is never claimed as production persistence; production
// requests through the EmDash runtime always use the durable plugin-storage
// repository and fail closed when it is unavailable.
const fallbackHandler = createInquiryPostHandler(
	createRuntimeInquiryDependencies({ acceptedConsentVersions }),
);

function submissionFailureResponse(): Response {
	return toInquiryHttpResponse({
		status: 503,
		body: { ok: false, error: { code: "SUBMISSION_FAILED" } },
	});
}

function resolveClientId(context: APIContext): string {
	try {
		if (context.clientAddress) return context.clientAddress;
	} catch {
		// Some adapters cannot expose a peer address in every environment.
	}
	return context.request.headers.get("cf-connecting-ip")?.trim() || "unknown";
}

function hasEmDashRuntimeContext(context: APIContext): boolean {
	const locals = context.locals as unknown as { emdash?: unknown } | undefined;
	return Boolean(locals && typeof locals === "object" && locals.emdash);
}

export const POST: APIRoute = async (context) => {
	const meta = { clientId: resolveClientId(context) };
	const runtimeContext = hasEmDashRuntimeContext(context);
	try {
		const db = await getDb();
		const repository = createSiteOperationsRepository(db);
		const dependencies = await createDurableInquiryDependencies({ repository });
		return await createInquiryPostHandler(dependencies)(context.request, meta);
	} catch {
		if (runtimeContext) return submissionFailureResponse();
	}
	return fallbackHandler(context.request, meta);
};
