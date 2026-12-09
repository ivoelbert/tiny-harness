// Deletes the saved container disks (snapshots) that no session needs any more.
//
// A session saves its disk after every turn, and Cloudflare keeps each snapshot for 30 days. A Worker cannot
// delete one itself, only the Cloudflare API can, so this needs an API token with the Containers Edit
// permission (`npm run snapshot-cleanup`). Without the token nothing is deleted and old snapshots expire.

// A snapshot as the Cloudflare API lists it.
export type Snapshot = { id: string; parent_snapshot_id: string | null; application_id: string; created_at: string; blob_size_bytes: number };

export type CleanupReport = { deleted: number; freedBytes: number; waiting: number; failed: number };

// A snapshot this young may be one a session has made and not recorded yet.
const MIN_AGE_MS = 15 * 60_000;
// One run stays far below the number of requests a Worker may make. The next run continues.
const MAX_PER_RUN = 200;

// The snapshots that can go, newest first, so a snapshot comes before the one it was built on: the API
// refuses to delete a snapshot that others are built on.
// Kept are every session's current snapshot and the snapshots under it. Other container applications in
// the account are not touched: only applications that own a session's current snapshot are considered.
export function deletable(all: Snapshot[], current: string[], now: number): Snapshot[] {
	const byId = new Map(all.map((snapshot) => [snapshot.id, snapshot]));
	const keep = new Set<string>();
	const ours = new Set<string>();
	for (const id of current) {
		for (let snapshot = byId.get(id); snapshot && !keep.has(snapshot.id); snapshot = byId.get(snapshot.parent_snapshot_id ?? "")) {
			keep.add(snapshot.id);
			ours.add(snapshot.application_id);
		}
	}
	return all
		.filter((snapshot) => ours.has(snapshot.application_id) && !keep.has(snapshot.id) && now - Date.parse(snapshot.created_at) >= MIN_AGE_MS)
		.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

// Lists the account's snapshots, then asks for the sessions' current ones, then deletes the rest.
// The order matters: a snapshot made after the list was read is not in it, so it cannot be deleted by mistake.
// If the current snapshots cannot be read, this throws before anything is deleted.
export async function cleanUp(api: { accountId: string; token: string }, currentSnapshots: () => Promise<string[]>, now = Date.now()): Promise<CleanupReport> {
	const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(api.accountId)}/containers/snapshots`;
	const headers = { authorization: `Bearer ${api.token}` };

	const all: Snapshot[] = [];
	let page: string | undefined;
	do {
		const response = await fetch(`${base}?per_page=1000${page ? `&page_token=${encodeURIComponent(page)}` : ""}`, { headers });
		if (!response.ok) throw new Error(`Cloudflare did not list the snapshots (HTTP ${response.status}). The API token needs the Containers Edit permission.`);
		const body = (await response.json()) as { result?: Snapshot[]; result_info?: { next_page_token?: string | null } };
		all.push(...(body.result ?? []));
		page = body.result_info?.next_page_token || undefined;
	} while (page);

	const report: CleanupReport = { deleted: 0, freedBytes: 0, waiting: 0, failed: 0 };
	for (const snapshot of deletable(all, await currentSnapshots(), now).slice(0, MAX_PER_RUN)) {
		const response = await fetch(`${base}/${encodeURIComponent(snapshot.id)}`, { method: "DELETE", headers });
		await response.body?.cancel();
		if (response.ok) {
			// 202 means a large snapshot is still being deleted in the background.
			report.deleted++;
			report.freedBytes += snapshot.blob_size_bytes;
		} else if (response.status === 409) {
			// Another snapshot is built on it, or a container is loading it. A later run tries again.
			report.waiting++;
		} else if (response.status !== 404) {
			report.failed++;
		}
	}
	return report;
}
