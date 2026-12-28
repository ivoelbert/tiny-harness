// The Worker outside Cloudflare, for the tests and the demo (demo.ts): what it imports from the runtime, and a Durable
// Object's storage on SQLite. Import this before any file in src.
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";

registerHooks({
	resolve(name, context, next) {
		if (name === "cloudflare:workers") return { shortCircuit: true, url: "data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env } } export class DurableObject extends WorkerEntrypoint {}" };
		if (context.parentURL?.endsWith(".ts") && /^\.\/\w+$/.test(name)) name += ".ts";
		return next(name, context);
	},
});

export function storage() {
	const db = new DatabaseSync(":memory:");
	const records = new Map();
	return {
		kv: {
			put: (key, value) => records.set(key, structuredClone(value)),
			get: (key) => structuredClone(records.get(key)),
			list: ({ prefix }) => structuredClone([...records].filter(([key]) => key.startsWith(prefix))),
			delete: (key) => records.delete(key),
		},
		sql: { exec(query, ...values) {
			const args = values.map((v) => v instanceof ArrayBuffer ? new Uint8Array(v) : v);
			const stmt = db.prepare(query);
			const rows = stmt.all(...args).map((row) => Object.fromEntries(Object.entries(row).map(([k,v]) => [k, v instanceof Uint8Array ? v.buffer : v])));
			return { [Symbol.iterator]: () => rows.values(), one: () => rows[0], toArray: () => rows, rowsWritten: db.prepare("SELECT changes() AS n").get().n };
		} },
		transactionSync(task) {
			const before = new Map(records);
			db.exec("BEGIN");
			try {
				const value = task();
				db.exec("COMMIT");
				return value;
			} catch (error) {
				db.exec("ROLLBACK");
				records.clear();
				for (const [key, value] of before) records.set(key, value);
				throw error;
			}
		},
		setAlarm(at) { this.alarm = at; },
		deleteAlarm() { delete this.alarm; },
		deleteAll() { records.clear(); if (db.isOpen) db.close(); this.deleted = true; },
	};
}
