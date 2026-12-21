// The one Durable Object that knows which accounts exist and which Google and GitHub sign-ins reach each.
// Everything else about an account, its sessions included, is in the registry named after the account's ID.
import { DurableObject } from "cloudflare:workers";
import type { CleanupReport } from "./snapshots";
import { addressOf, invitations, type Identity } from "./signin";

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
		const initial = (env as { INITIAL_OWNER_EMAIL?: string }).INITIAL_OWNER_EMAIL;
		if (initial !== undefined) this.initializeOwner(initial);
	}

	// An operator can designate an existing invitee at deployment time. The
	// directory owns both the verified identities and the synchronous write.
	private initializeOwner(value: string) {
		const email = addressOf(value);
		const kv = this.ctx.storage.kv;
		if (kv.get("owner") !== undefined || kv.get("invitations") !== undefined) return;
		try {
			if (!email || !this.legacy().emails.has(email)) {
				console.warn("Initial owner setup requires an individual invitation.");
				return;
			}
		} catch {
			console.warn("Initial owner setup could not read invitations.");
			return;
		}
		const [account] = this.sql.exec<{ id: string }>(
			"SELECT users.id FROM users JOIN identities ON users.id = identities.user_id WHERE users.email = ? LIMIT 1", email,
		).toArray();
		if (!account) {
			console.warn("Initial owner setup requires an existing verified account.");
			return;
		}
		kv.put("owner", email);
		console.log("Initial owner registered.");
	}

	// One authority for sign-in, existing credentials and unattended work. A
	// failed lookup throws. Only a definite denial may trigger revocation.
	access(value: string): "admin" | "invited" | "denied" {
		const email = addressOf(value);
		if (!email) return "denied";
		if (email === this.ctx.storage.kv.get<string>("owner")) return "admin";
		const managed = this.managed();
		if (managed !== undefined) return managed.includes(email) ? "invited" : "denied";
		const { emails, domains } = this.legacy();
		if (emails.has(email)) return "invited";
		// Never turn a domain into a permanent invitation. Keep affected
		// accounts frozen until the operator has reviewed individual addresses.
		if (domains.has(email.slice(email.indexOf("@")))) throw new Error("Replace domain rules with individual addresses.");
		return "denied";
	}

	private managed() {
		const list = this.ctx.storage.kv.get<string[]>("invitations");
		if (list !== undefined && (!Array.isArray(list) || !list.every(entry => typeof entry === "string" && addressOf(entry) === entry))) {
			throw new Error("Unreadable invitations.");
		}
		return list;
	}

	private legacy() {
		return invitations((this.env as { ALLOWED_EMAILS?: string }).ALLOWED_EMAILS);
	}

	// Bootstrap and recovery are explicit operator actions, independent of
	// the invitation source. The address still has to pass provider verification.
	setOwner(value: string) {
		const owner = addressOf(value);
		if (!owner) return false;
		this.ctx.storage.kv.put("owner", owner);
		return true;
	}

	// Admin operations receive the authenticated account ID, never an email
	// from the request body. Check it inside the same object as the mutation.
	isAdmin(user: string) {
		const [row] = this.sql.exec<{ email: string }>("SELECT email FROM users WHERE id = ?", user).toArray();
		return !!row && row.email === this.ctx.storage.kv.get<string>("owner");
	}

	// Called once when enabling administrator-managed invitations. Keep the
	// secret live until then. An empty managed list is authoritative forever.
	migrateAccess(user: string) {
		if (!this.isAdmin(user)) return { error: "Administrator access required." };
		const managed = this.managed();
		if (managed !== undefined) return { count: managed.length };
		const { emails, domains } = this.legacy();
		if (domains.size) return { error: "Replace domain rules with individual addresses." };
		this.ctx.storage.kv.put("invitations", [...emails]);
		return { count: emails.size };
	}

	// A linked provider changing its address must never transfer another
	// invitation or administrator privileges to the old account and its tokens.
	signIn(identity: Identity): { user: string } | { refused: "not-invited" } {
		const email = addressOf(identity.email);
		if (!email || this.access(email) === "denied") return { refused: "not-invited" };
		const [known] = this.sql.exec<{ user_id: string; email: string }>("SELECT user_id, email FROM identities JOIN users ON users.id = user_id WHERE provider = ? AND subject = ?", identity.provider, identity.subject).toArray();
		if (known) return known.email === email ? { user: known.user_id } : { refused: "not-invited" };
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
