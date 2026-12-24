export const USERS = Object.freeze({
	anonymous: null,
	subscriber: { id: "subscriber-1", role: 10 },
	contributor: { id: "contributor-1", role: 20 },
	author: { id: "author-1", role: 30 },
	editor: { id: "editor-1", role: 40 },
	admin: { id: "admin-1", role: 50 },
});

export const FIXED_NOW = new Date("2026-12-18T12:00:00.000Z");

export function createMemoryGuardStore() {
	const grants = new Map();
	const audits = [];
	const revisions = new Map();
	const relations = new Map();
	let pluginActive = true;
	let failAudit = false;

	const key = (userId, projectId) => `${userId}\u0000${projectId}`;
	const registerRelation = (relation) => {
		relations.set(relation.id.toLowerCase(), structuredClone(relation));
		relations.set(relation.slug.toLowerCase(), structuredClone(relation));
	};
	registerRelation({
		id: "project",
		slug: "project_cases",
		parentCollection: "projects",
		childCollection: "cases",
	});
	registerRelation({
		id: "01RELATIONID",
		slug: "project_cases",
		parentCollection: "projects",
		childCollection: "cases",
	});
	registerRelation({
		id: "02RELATEDCASESID",
		slug: "related_cases",
		parentCollection: "cases",
		childCollection: "cases",
	});

	return {
		grants,
		audits,
		revisions,
		relations,
		putGrant(grant) {
			grants.set(key(grant.userId, grant.projectId), structuredClone(grant));
		},
		setRevision(revisionId, metadata) {
			revisions.set(revisionId, structuredClone(metadata));
		},
		setRelation(relation) {
			registerRelation(relation);
		},
		setPluginActive(active) {
			pluginActive = active;
		},
		setFailAudit(value) {
			failAudit = value;
		},
		store: {
			async getGrant(userId, projectId) {
				const grant = grants.get(key(userId, projectId));
				return grant ? structuredClone(grant) : null;
			},
			async listGrants(userId) {
				return [...grants.values()]
					.filter((grant) => grant.userId === userId)
					.map((grant) => structuredClone(grant));
			},
			async appendAudit(record) {
				if (failAudit) throw new Error("audit storage unavailable");
				audits.push(structuredClone(record));
			},
			async getRevisionMetadata(revisionId) {
				const metadata = revisions.get(revisionId);
				return metadata ? structuredClone(metadata) : null;
			},
			async isGovernancePluginActive() {
				return pluginActive;
			},
			async resolveRelationProjectScope(relationIdOrSlug) {
				const normalized = relationIdOrSlug.trim().toLowerCase();
				const relation = relations.get(normalized);
				if (!relation) return "unknown";
				return relation.parentCollection.toLowerCase() === "projects" ||
					relation.childCollection.toLowerCase() === "projects"
					? "project"
					: "other";
			},
		},
	};
}

export function guardOptions(memory, overrides = {}) {
	let sequence = 0;
	return {
		store: memory.store,
		now: () => FIXED_NOW,
		randomId: () => `test-${(sequence += 1)}`,
		...overrides,
	};
}

export function makeGuardContext(
	path,
	options = {},
) {
	const method = options.method ?? "GET";
	const headers = new Headers(options.headers ?? {});
	const init = { method, headers };
	if (options.body !== undefined) {
		if (!options.noDefaultContentType && !headers.has("content-type")) {
			headers.set("content-type", "application/json");
		}
		init.body =
			typeof options.body === "string"
				? options.body
				: JSON.stringify(options.body);
	}
	const url = `https://example.test${path}`;
	const request = new Request(url, init);
	const hooks = options.hooks ?? {
		getHookProviders(hookName) {
			return hookName === "content:beforePublish" ||
				hookName === "content:beforeSchedule"
				? [{ pluginId: "advertising-governance" }]
				: [];
		},
	};
	return {
		url: new URL(url),
		request,
		locals: {
			user: options.user ?? null,
			emdash: {
				hooks,
			},
		},
	};
}

export function createNext(responseOrFactory) {
	const calls = [];
	const next = async () => {
		calls.push(true);
		const response =
			typeof responseOrFactory === "function"
				? await responseOrFactory()
				: responseOrFactory;
		return response.clone();
	};
	return { calls, next };
}

export function jsonResponse(payload, status = 200, headers = {}) {
	return new Response(JSON.stringify(payload), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "private, no-store",
			...headers,
		},
	});
}

export function projectData(overrides = {}) {
	return {
		title: "Internal Project",
		project_no: "P-001",
		project_status: "completed",
		client_name: "Client A",
		client_contact: "PRIVATE-CLIENT-CONTACT",
		site_address: "PRIVATE-SITE-ADDRESS",
		contract_refs: ["PRIVATE-CONTRACT-REF"],
		authorization_refs: ["PRIVATE-AUTH-REF"],
		internal_notes: "PRIVATE-INTERNAL-NOTE",
		evidence_refs: ["PRIVATE-EVIDENCE-REF"],
		public_reuse_status: "public_approved",
		source_owner: "owner-1",
		reviewer: "reviewer-1",
		verified_at: "2026-05-01T00:00:00.000Z",
		expires_at: "2027-01-01T00:00:00.000Z",
		authorization_scope: "public web en",
		...overrides,
	};
}

export function projectItem(id = "project-1", data = projectData()) {
	return {
		id,
		type: "projects",
		slug: `project-${id}`,
		status: "draft",
		locale: "en",
		translationGroup: `group-${id}`,
		draftRevisionId: `revision-${id}`,
		liveRevisionId: null,
		data,
	};
}

export function projectDetailResponse(id = "project-1") {
	return jsonResponse({
		success: true,
		data: {
			item: projectItem(id),
			_rev: "rev-project-1",
		},
	});
}

export function projectListResponse(ids, nextCursor) {
	return jsonResponse({
		success: true,
		data: {
			items: ids.map((id) => projectItem(id)),
			total: ids.length,
			...(nextCursor ? { nextCursor } : {}),
		},
	});
}

export async function readJsonResponse(response) {
	return JSON.parse(await response.text());
}

export function casesResponse(overrides = {}) {
	return jsonResponse({
		success: true,
		data: {
			item: {
				id: "case-1",
				type: "cases",
				slug: "case-1",
				status: "draft",
				locale: "en",
				translationGroup: "case-group-1",
				data: {
					title: "Public case",
					project: "LEGACY-PROJECT-FIELD",
				},
				references: {
					project: {
						children: [
							{
								id: "project-secret-id",
								slug: "project-secret-slug",
								collection: "projects",
								title: "Secret Project",
								locale: "en",
								translationGroup: "project-secret-group",
							},
						],
					},
				},
				...overrides,
			},
		},
	});
}
