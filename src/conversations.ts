// A session's searchable text comes from its saved log, independent of the provider's context window.
// Build it on demand so old sessions and forks work too. Never index shell output, reasoning or images.
type Line = { seq: number; at: number; turn: number; role: string; text: string };

export function indexConversation(sql: SqlStorage, kv: SyncKvStorage) {
	const cursor = kv.get<{ seq: number; turn: number }>("indexed") ?? { seq: 0, turn: 0 };
	if (!cursor.seq) sql.exec("CREATE TABLE IF NOT EXISTS conversation (seq INTEGER PRIMARY KEY, at INTEGER, turn INTEGER, role TEXT, text TEXT, followup TEXT)");
	const last = sql.exec<{ seq: number }>("SELECT COALESCE(max(seq), 0) AS seq FROM events").one().seq;
	if (last === cursor.seq) return;
	const rows = sql.exec<{ seq: number; at: number; json: string }>(`SELECT seq, at, json FROM events WHERE seq > ?
		AND json_extract(json, '$.type') IN ('harness.user','harness.followup','harness.chat','assistant','result','harness.turn_end') ORDER BY seq`, cursor.seq);
	for (const { seq, at, json } of rows) {
		const event = JSON.parse(json);
		let role: string, text: string;
		switch (event.type) {
			case "harness.user":
				cursor.turn = event.turn;
				// A follow-up that missed the running CLI appears again as the next turn's prompt.
				if (event.followupId) sql.exec("DELETE FROM conversation WHERE followup = ?", event.followupId);
				role = event.agent ? "agent" : event.scheduled ? "schedule" : "user";
				text = event.text;
				break;
			case "harness.followup":
				// It may have gone to people first.
				sql.exec("DELETE FROM conversation WHERE followup = ?", event.followupId);
				role = event.agent ? "agent" : "follow-up";
				text = event.text;
				break;
			case "harness.chat":
				// Asking the agent afterwards sends the same message again, which then replaces this one.
				role = "people";
				text = `${event.by?.name ?? "The owner"} to ${event.to.map((p: { name: string }) => p.name).join(", ")}: ${event.text}`;
				break;
			case "assistant":
				role = "assistant";
				if (!Array.isArray(event.message?.content)) continue;
				text = event.message.content.filter((b: { type: string }) => b?.type === "text").map((b: { text: string }) => b.text).join("\n");
				break;
			case "result": {
				role = "answer";
				text = event.result;
				// The CLI often repeats its last text block in the result, sometimes in a later batch.
				const [previous] = sql.exec<Line>("SELECT * FROM conversation ORDER BY seq DESC LIMIT 1").toArray();
				if (previous?.role === "assistant" && previous.turn === cursor.turn && previous.text === text) {
					sql.exec("UPDATE conversation SET role = 'answer' WHERE seq = ?", previous.seq);
					continue;
				}
				break;
			}
			case "harness.turn_end":
				role = "status";
				text = event.stopped ? "Stopped" : event.exitCode === 0 ? "Completed" : "Failed";
				break;
			default: continue;
		}
		if (typeof text === "string" && text.trim()) sql.exec("INSERT OR REPLACE INTO conversation VALUES (?, ?, ?, ?, ?, ?)", seq, at, cursor.turn, role, text, event.type === "harness.followup" || role === "people" ? event.followupId : null);
	}
	kv.put("indexed", { seq: last, turn: cursor.turn });
}

// The latest matching passage gives the caller a turn to open, without loading a whole conversation.
export function match(sql: SqlStorage, terms: string[]) {
	for (const row of sql.exec<Line>("SELECT * FROM conversation WHERE role != 'status' ORDER BY seq DESC")) {
		const text = row.text.toLowerCase();
		if (!terms.every(term => text.includes(term))) continue;
		const start = Math.max(0, text.indexOf(terms[0]) - 80);
		return { turn: row.turn, role: row.role, at: row.at, excerpt: row.text.slice(start, start + 280) };
	}
}

// Split even a single very long answer across pages. The cursor remains valid as new events arrive.
export function history(sql: SqlStorage, seq: number, offset: number) {
	const messages: Line[] = [];
	let remaining = 16_000;
	for (const row of sql.exec<Line>("SELECT seq, at, turn, role, text FROM conversation WHERE seq >= ? ORDER BY seq", seq)) {
		if (remaining === 0 || messages.length === 60) return { messages, next: `${row.seq}:0` };
		const start = row.seq === seq ? offset : 0;
		const text = row.text.slice(start, start + remaining);
		messages.push({ ...row, text });
		remaining -= text.length;
		if (start + text.length < row.text.length) return { messages, next: `${row.seq}:${start + text.length}` };
	}
	return { messages };
}
