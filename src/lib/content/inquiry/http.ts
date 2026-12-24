import {
	type InquiryDependencies,
	type InquiryDomainResult,
	type InquiryRequestMeta,
} from "./contracts.ts";
import { createInquiryService } from "./service.ts";

const BASE_RESPONSE_HEADERS: Readonly<Record<string, string>> = {
	"Content-Type": "application/json; charset=utf-8",
	"Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
	Pragma: "no-cache",
	Expires: "0",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "no-referrer",
	Vary: "Origin",
};

export function toInquiryHttpResponse(result: InquiryDomainResult): Response {
	const headers = new Headers(BASE_RESPONSE_HEADERS);
	if (result.headers) {
		for (const [name, value] of Object.entries(result.headers)) {
			headers.set(name, value);
		}
	}
	return new Response(JSON.stringify(result.body), {
		status: result.status,
		headers,
	});
}

export type InquiryRequestHandler = (
	request: Request,
	meta?: InquiryRequestMeta,
) => Promise<Response>;

export function createInquiryPostHandler(
	dependencies: InquiryDependencies,
): InquiryRequestHandler {
	const service = createInquiryService(dependencies);
	return async (request, meta) => toInquiryHttpResponse(await service.handle(request, meta));
}

