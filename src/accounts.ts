// The one Durable Object that knows which accounts exist and which Google and GitHub sign-ins reach each.
// Everything else about an account, its sessions included, is in the registry named after the account's ID.
import { DurableObject } from "cloudflare:workers";
import type { CleanupReport } from "./snapshots";
import { mayJoin, type Identity } from "./signin";

export class Accounts extends DurableObject<Env> {
	private readonly sql: SqlStorage;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.sql.exec(
			`CREATE TABLE IF NOT EXISTS users (
				id TEXT PRIMARY KEY,
				email TEXT NOT NULL UNIQUE,
				created_at INTEGER NOT NULL
			)`,
		);
		this.sql.exec(
			`CREATE TABLE IF NOT EXISTS identities (
				provider TEXT NOT NULL,
				subject TEXT NOT NULL,
				user_id TEXT NOT NULL,
				PRIMARY KEY (provider, subject)
			)`,
		);
	}

	// The account a sign-in reaches, created on first sign-in. A Google and a GitHub sign-in with the same verified
	// email reach the same account.
	signIn(identity: Identity, allowed: string | undefined): { user: string } | { refused: "not-invited" } {
		const email = identity.email.toLowerCase();
		if (!mayJoin(email, allowed)) return { refused: "not-invited" };
		const [known] = this.sql.exec<{ user_id: string }>("SELECT user_id FROM identities WHERE provider = ? AND subject = ?", identity.provider, identity.subject).toArray();
		if (known) {
			// The provider's email can change. The account keeps the first one unless no other account has the new one.
			this.sql.exec("UPDATE OR IGNORE users SET email = ? WHERE id = ?", email, known.user_id);
			return { user: known.user_id };
		}
		let [user] = this.sql.exec<{ id: string }>("SELECT id FROM users WHERE email = ?", email).toArray();
		if (!user) {
			user = { id: crypto.randomUUID() };
			this.sql.exec("INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)", user.id, email, Date.now());
		}
		this.sql.exec("INSERT INTO identities (provider, subject, user_id) VALUES (?, ?, ?)", identity.provider, identity.subject, user.id);
		return { user: user.id };
	}

	// Workers AI's allowance is shared by the deployment. Reserve whole seconds
	// before inference, in one synchronous operation even across simultaneous users.
	reserveDictation(seconds: number) {
		const day = Math.floor(Date.now() / 86_400_000);
		const last = this.ctx.storage.kv.get<{ day: number; used: number }>("dictation");
		const used = (last?.day === day ? last.used : 0) + seconds;
		if (used > 180 * 60) return false;
		this.ctx.storage.kv.put("dictation", { day, used });
		return true;
	}

	// Reach dormant registries too, independently of optional snapshot cleanup.
	// Advance only after the whole batch succeeds. Deletion is idempotent.
	async retireClaudeLogins() {
		const cursor = this.ctx.storage.kv.get<string>("legacyClaude");
		if (cursor === "done") return;
		const batch = this.sql.exec<{ id: string }>("SELECT id FROM users WHERE id > ? ORDER BY id LIMIT 50", cursor ?? "").toArray();
		await Promise.all(batch.map(({ id }) => this.env.REGISTRY.getByName(id).retireClaudeLogin()));
		this.ctx.storage.kv.put("legacyClaude", batch.length < 50 ? "done" : batch.at(-1)!.id);
	}

	// Keep just the latest scheduled report. A slow run must not overwrite a newer one.
	recordCleanup(report: CleanupReport) {
		if ((this.lastCleanup()?.startedAt ?? 0) <= report.startedAt) this.ctx.storage.kv.put("snapshotCleanup", report);
	}

	lastCleanup() {
		return this.ctx.storage.kv.get<CleanupReport>("snapshotCleanup");
	}

	// Every account, for the snapshot cleanup, which must know every session's current snapshot.
	users(): string[] {
		return this.sql.exec<{ id: string }>("SELECT id FROM users").toArray().map((row) => row.id);
	}
}
