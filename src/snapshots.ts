// Deletes the saved container disks (snapshots) that no session or project needs any more.
//
// A session saves its disk after every turn, and Cloudflare keeps each snapshot for 30 days. A Worker cannot
// delete one itself, only the Cloudflare API can, so this needs an API token with the Containers Edit
// permission (`npm run snapshot-cleanup`). Without the token nothing is deleted and old snapshots expire.

// A snapshot as the Cloudflare API lists it.
export type Snapshot = { id: string; parent_snapshot_id: string | null; application_id: string; created_at: string; blob_size_bytes: number };

// An expired reference can legitimately be absent from the listing. Still protect it if present.
export type SavedDisk = string | { expired: string };
export function savedDisk(id: string, savedAt?: number): SavedDisk {
	if (!id) throw new Error("Missing saved disk");
	return savedAt !== undefined && Date.now() - savedAt >= 30 * 86_400_000 ? { expired: id } : id;
}

// Only aggregate fields may reach logs and the operator API.
export type CleanupReport = {
	status: "ok" | "failed" | "disabled";
	startedAt: number;
	stage?: "list" | "inventory" | "delete";
	httpStatus?: number;
	eligible: number;
	deleted: number;
	freedBytes: number;
	pending: number;
	waiting: number;
	missing: number;
	failed: number;
};

const MIN_AGE_MS = 15 * 60_000;
const MAX_PER_RUN = 200;
const validId = (id: string) => typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id);

// Resolve every reference before the first deletion. A new save between listing and reading
// the registries may not appear yet. In that case retry the whole inventory next time.
export function deletable(all: Snapshot[], current: SavedDisk[], now: number): Snapshot[] {
	const byId = new Map(all.map(snapshot => [snapshot.id, snapshot]));
	if (byId.size !== all.length) throw new Error("Duplicate snapshot");
	for (const s of all) {
		if (!validId(s.id) || !validId(s.application_id) || typeof s.created_at !== "string" || !Number.isFinite(Date.parse(s.created_at))
			|| !Number.isSafeInteger(s.blob_size_bytes) || s.blob_size_bytes < 0
			|| (s.parent_snapshot_id !== null && !byId.has(s.parent_snapshot_id))) throw new Error("Incomplete snapshot listing");
	}
	// A cycle in a chain means even a complete set of IDs cannot be trusted.
	const checked = new Set<string>();
	for (const snapshot of all) {
		const path = new Set<string>();
		let s = snapshot;
		while (s.parent_snapshot_id && !checked.has(s.id)) {
			if (path.has(s.id)) throw new Error("Cyclic snapshot lineage");
			path.add(s.id);
			s = byId.get(s.parent_snapshot_id)!;
		}
		for (const id of path) checked.add(id);
	}

	const keep = new Set<string>();
	const ours = new Set<string>();
	function protect(snapshot: Snapshot) {
		while (!keep.has(snapshot.id)) {
			keep.add(snapshot.id);
			if (!snapshot.parent_snapshot_id) break;
			snapshot = byId.get(snapshot.parent_snapshot_id)!;
		}
	}
	for (const disk of current) {
		const id = typeof disk === "string" ? disk : disk.expired;
		if (!validId(id)) throw new Error("Invalid disk reference");
		const snapshot = byId.get(id);
		if (!snapshot) {
			if (typeof disk !== "string") continue;
			throw new Error("Current disk missing from listing");
		}
		ours.add(snapshot.application_id);
		protect(snapshot);
	}
	// A recent save may not have been recorded yet. It cannot establish application ownership.
	for (const snapshot of all) if (now - Date.parse(snapshot.created_at) < MIN_AGE_MS) protect(snapshot);
	return all
		.filter(snapshot => ours.has(snapshot.application_id) && !keep.has(snapshot.id))
		.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

export function cleanupConfig(env: Env) {
	const { SNAPSHOT_ACCOUNT_ID: accountId, SNAPSHOT_API_TOKEN: token } = env as { SNAPSHOT_ACCOUNT_ID?: string; SNAPSHOT_API_TOKEN?: string };
	return accountId && token ? { accountId, token } : undefined;
}

// List first, so disks made during the registry scan can never be candidates. Neither a partial
// listing nor an unavailable account may lead to DELETE. Never log upstream bodies or exceptions.
export async function cleanUp(api: ReturnType<typeof cleanupConfig>, currentSnapshots: () => Promise<SavedDisk[]>, now = Date.now()): Promise<CleanupReport> {
	const report: CleanupReport = { status: "disabled", startedAt: now, eligible: 0, deleted: 0, freedBytes: 0, pending: 0, waiting: 0, missing: 0, failed: 0 };
	if (!api) return report;
	const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(api.accountId)}/containers/snapshots`;
	const headers = { authorization: `Bearer ${api.token}` };
	let stage: CleanupReport["stage"] = "list";
	try {
		const all: Snapshot[] = [];
		const seen = new Set<string>();
		let page: string | null | undefined;
		do {
			const response = await fetch(`${base}?per_page=1000${page ? `&page_token=${encodeURIComponent(page)}` : ""}`, { headers, redirect: "manual" });
			if (response.status !== 200) {
				report.httpStatus = response.status;
				throw new Error("Listing failed");
			}
			const body = await response.json() as { success: boolean; result: Snapshot[]; result_info: { per_page: number; next_page_token?: string | null } };
			const size = body.result_info?.per_page;
			if (body.success !== true || !Array.isArray(body.result) || !Number.isSafeInteger(size) || size < 1 || body.result.length > size) {
				throw new Error("Incomplete page");
			}
			all.push(...body.result);
			page = body.result_info.next_page_token;
			if (page != null) {
				if (typeof page !== "string" || !page || seen.has(page)) throw new Error("Invalid page token");
				seen.add(page);
			}
		} while (page);

		stage = "inventory";
		const candidates = deletable(all, await currentSnapshots(), now);
		report.eligible = candidates.length;
		stage = "delete";
		for (const snapshot of candidates.slice(0, MAX_PER_RUN)) {
			const response = await fetch(`${base}/${snapshot.id}`, { method: "DELETE", headers, redirect: "manual" });
			await response.body?.cancel();
			if (response.status === 202) report.pending++;
			else if (response.ok) {
				report.deleted++;
				report.freedBytes += snapshot.blob_size_bytes;
			} else if (response.status === 409) report.waiting++;
			else if (response.status === 404) report.missing++;
			else {
				report.httpStatus = response.status;
				throw new Error("Deletion failed");
			}
		}
		report.status = "ok";
	} catch {
		report.status = "failed";
		report.stage = stage;
		if (stage === "delete") report.failed++;
	}
	return report;
}
