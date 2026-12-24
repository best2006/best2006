/**
 * INTERNAL ONLY. This module is intentionally NOT re-exported from
 * `src/lib/content/index.ts` and is NOT part of any public query type.
 *
 * Project records are internal engineering facts: no public route, search,
 * Sitemap, reference resolution, cache or media delivery. Server-side ACL and
 * an audit trail are required (see governance/projects-access.json); EmDash's
 * `hidden` flag is not a permission control and preview tokens carry no user
 * identity.
 */
export interface InternalProjectRecord {
	readonly id: string;
	readonly slug: string | null;
	readonly title: string;
	readonly project_no: string | null;
	readonly project_status: string;
	readonly client_name?: string | null;
	readonly client_contact?: string | null;
	readonly site_province?: string | null;
	readonly site_city?: string | null;
	readonly site_address?: string | null;
	readonly internal_notes?: string | null;
	readonly contract_refs?: unknown;
	readonly authorization_refs?: unknown;
	readonly evidence_refs?: unknown;
	readonly actual_scope?: string | null;
	readonly actual_delivery?: string | null;
	readonly source_owner?: string | null;
	readonly reviewer?: string | null;
	readonly verified_at?: string | null;
	readonly expires_at?: string | null;
	readonly public_reuse_status: "prohibited" | "pending_verification" | "public_approved";
	readonly authorization_scope?: string | null;
}

export const INTERNAL_PROJECT_ACCESS_POLICY = {
	collection: "projects",
	publicRoute: false,
	publicSearch: false,
	publicSitemap: false,
	publicReferenceResolution: false,
	publicContentCenter: false,
	publicQueryType: false,
	hiddenIsNotPermission: true,
	serverSidePermissionRequired: true,
	privateEvidenceStorageRequired: true,
	auditRequired: true,
	previewTokenSufficient: false,
} as const;
