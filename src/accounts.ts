// The one Durable Object that knows which accounts exist and which Google and GitHub sign-ins reach each.
// Everything else about an account, its sessions included, is in the registry named after the account's ID.
import { DurableObject } from "cloudflare:workers";
import type { CleanupReport } from "./snapshots";
import { addressOf, invitations, type Identity } from "./signin";

export type InvitationChange = { action?: unknown; email?: unknown; revision?: unknown };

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
		this.sql.exec(`CREATE TABLE IF NOT EXISTS access_log (
			id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL,
			email TEXT NOT NULL, at INTEGER NOT NULL, completed_at INTEGER
		)`);
		this.sql.exec("CREATE INDEX IF NOT EXISTS changes_by_address ON access_log(email, id)");
		const initial = (env as { INITIAL_OWNER_EMAIL?: string }).INITIAL_OWNER_EMAIL;
		if (initial !== undefined) this.initializeOwner(initial);
	}

	// An operator can designate an existing invitee at deployment time. The
	// directory owns both the verified identities and the synchronous write.
	private initializeOwner(value: string) {
		const email = addressOf(value);
		const kv = this.ctx.storage.kv;
		if (kv.get("owner") !== undefined || kv.get("invitations") !== undefined || this.imported()) return;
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
		this.setOwner(email);
		console.log("Initial owner registered.");
	}

	// One authority for sign-in, existing credentials and unattended work. A
	// failed lookup throws. Only a definite denial may trigger revocation.
	access(value: string, generation?: number): "admin" | "invited" | "denied" {
		const email = addressOf(value);
		if (!email || (generation !== undefined && generation !== this.generation(email))) return "denied";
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

	private imported() {
		return this.sql.exec("SELECT 1 FROM access_log WHERE action = 'migrate' LIMIT 1").toArray().length > 0;
	}

	private managed() {
		const list = this.ctx.storage.kv.get<string[]>("invitations");
		// Loss of the managed list must never reactivate the deployment secret.
		if (list === undefined && this.imported()) {
			throw new Error("Missing invitations.");
		}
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
		if (this.pending(owner)) return "pending";
		const previous = this.ctx.storage.kv.get<string>("owner");
		if (owner === previous) return true;
		const managed = this.ctx.storage.kv.get<string[]>("invitations");
		if (previous && Array.isArray(managed) && !managed.includes(previous)) this.remove("operator", previous);
		this.record("operator", "owner", owner);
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
		this.record(user, "migrate", this.ctx.storage.kv.get<string>("owner")!);
		for (const email of emails) this.record(user, "import", email);
		for (const { email } of this.sql.exec<{ email: string }>("SELECT email FROM users").toArray()) {
			if (!emails.has(email) && email !== this.ctx.storage.kv.get("owner")) this.remove(user, email);
		}
		this.ctx.storage.kv.put("invitations", [...emails]);
		return { count: emails.size };
	}

	private record(actor: string, action: string, email: string) {
		this.sql.exec("INSERT INTO access_log (actor, action, email, at) VALUES (?, ?, ?, ?)", actor, action, email, Date.now());
	}

	private remove(actor: string, email: string) {
		const known = this.sql.exec("SELECT 1 FROM users WHERE email = ?", email).toArray().length;
		this.record(actor, known ? "revoke" : "cancel", email);
	}

	private pending(email: string) {
		return this.sql.exec<{ id: number }>("SELECT id FROM access_log WHERE email = ? AND action = 'revoke' AND completed_at IS NULL", email).toArray()[0];
	}

	private generation(email: string) {
		return this.sql.exec<{ generation: number }>("SELECT coalesce(max(id), 0) AS generation FROM access_log WHERE email = ? AND action = 'revoke'", email).one().generation;
	}

	private revision() {
		return this.sql.exec<{ revision: number }>("SELECT coalesce(max(id), 0) AS revision FROM access_log").one().revision;
	}

	// Only expose the directory. No account IDs, identities or workspace data leave this object.
	invitationList(user: string) {
		if (!this.isAdmin(user)) return { error: "Administrator access required.", status: 403 };
		const managed = this.managed();
		const legacy = managed === undefined ? this.legacy() : undefined;
		if (legacy?.domains.size) return { error: "Replace domain rules with individual addresses.", status: 409 };
		const owner = this.ctx.storage.kv.get<string>("owner")!;
		const grants = new Set(managed ?? legacy?.emails);
		const known = new Set(this.sql.exec<{ email: string }>("SELECT email FROM users").toArray().map(row => row.email));
		const latest = this.sql.exec<{ email: string; action: string }>(
			"SELECT email, action FROM access_log WHERE id IN (SELECT max(id) FROM access_log GROUP BY email)",
		).toArray();
		const changes = new Map(latest.map(row => [row.email, row.action]));
		const pending = new Set(this.sql.exec<{ email: string }>(
			"SELECT email FROM access_log WHERE action = 'revoke' AND completed_at IS NULL",
		).toArray().map(row => row.email));
		const addresses = new Set([owner, ...grants, ...known, ...changes.keys()]);
		const accounts = [...addresses].sort((a, b) => a === owner ? -1 : b === owner ? 1 : a.localeCompare(b)).map(email => ({
			email, pending: pending.has(email),
			state: email === owner ? "owner" : !grants.has(email) ? "revoked"
				: known.has(email) && changes.get(email) !== "invite" ? "active" : "invited",
		}));
		return { accounts, managed: managed !== undefined, revision: this.revision() };
	}

	async changeInvitation(user: string, change: InvitationChange | null) {
		if (!this.isAdmin(user)) return { error: "Administrator access required.", status: 403 };
		if (!change || change.revision !== this.revision()) return { error: "Invitations changed. Refresh and try again.", status: 409 };
		const { action } = change;
		if (action === "migrate") {
			if (this.managed() !== undefined) return this.invitationList(user);
			const result = this.migrateAccess(user);
			if (result.error) return { error: result.error, status: 409 };
			await Promise.allSettled(this.users().map(id => this.reconcile(id)));
			return this.invitationList(user);
		}
		const grants = this.managed();
		if (!grants) return { error: "Import existing invitations first.", status: 409 };
		const email = addressOf(change.email);
		if (!email || (action === "invite" && email.length > 254)) return { error: "Enter one email address.", status: 400 };
		if (email === this.ctx.storage.kv.get("owner")) return { error: "The owner must keep access.", status: 409 };
		const pending = this.pending(email);
		if (action === "retry" && pending) {
			this.record(user, "retry", email);
		} else if (pending) {
			return { error: "Retry cleanup before inviting this person.", status: 409 };
		} else if (action === "invite" && !grants.includes(email)) {
			this.record(user, "invite", email);
			this.ctx.storage.kv.put("invitations", [...grants, email]);
		} else if (action === "revoke" && grants.includes(email)) {
			this.remove(user, email);
			this.ctx.storage.kv.put("invitations", grants.filter(entry => entry !== email));
		} else {
			return { error: "Check the invitation and try again.", status: 409 };
		}
		// Deny and record the outstanding work synchronously, before the first RPC.
		// A lost reply leaves a retry button and the cron can finish the same operation.
		if (this.pending(email)) {
			const { id } = this.sql.exec<{ id: string }>("SELECT id FROM users WHERE email = ?", email).one();
			await this.reconcile(id).catch(() => {});
		}
		return this.invitationList(user);
	}

	async reconcile(user: string) {
		const [account] = this.sql.exec<{ email: string }>("SELECT email FROM users WHERE id = ?", user).toArray();
		const pending = account && this.pending(account.email);
		const done = await this.env.REGISTRY.getByName(user).reconcileAccess(user, pending?.id);
		if (pending && done) {
			this.sql.exec("UPDATE access_log SET completed_at = ? WHERE id = ? AND completed_at IS NULL", Date.now(), pending.id);
		}
	}

	private signed(user: string, email: string, first = false) {
		const [last] = this.sql.exec("SELECT action FROM access_log WHERE email = ? ORDER BY id DESC LIMIT 1", email).toArray();
		// Bump the revision when an invitation becomes active. A stale Cancel
		// button must never revoke someone who has since signed in.
		if (last?.action === "invite" || (first && last?.action === "import")) this.record(user, "active", email);
		return { user, generation: this.generation(email) };
	}

	// A linked provider changing its address must never transfer another
	// invitation or administrator privileges to the old account and its tokens.
	signIn(identity: Identity): { user: string; generation: number } | { refused: "not-invited" } {
		const email = addressOf(identity.email);
		if (!email || this.access(email) === "denied") return { refused: "not-invited" };
		const [known] = this.sql.exec<{ user_id: string; email: string }>("SELECT user_id, email FROM identities JOIN users ON users.id = user_id WHERE provider = ? AND subject = ?", identity.provider, identity.subject).toArray();
		if (known) return known.email === email ? this.signed(known.user_id, email) : { refused: "not-invited" };
		let [user] = this.sql.exec<{ id: string }>("SELECT id FROM users WHERE email = ?", email).toArray();
		const first = !user;
		if (!user) {
			user = { id: crypto.randomUUID() };
			this.sql.exec("INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)", user.id, email, Date.now());
		}
		this.sql.exec("INSERT INTO identities (provider, subject, user_id) VALUES (?, ?, ?)", identity.provider, identity.subject, user.id);
		return this.signed(user.id, email, first);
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
