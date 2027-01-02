// The one Durable Object that knows which accounts exist and which Google and GitHub sign-ins reach each.
// Everything else about an account, its sessions included, is in the registry named after the account's ID.
import { DurableObject } from "cloudflare:workers";
import { pushKey, signToken, TOKEN_MS } from "./push";
import type { CleanupReport } from "./snapshots";
import type { Role } from "./sharing";
import { addressOf, invitations, type Identity } from "./signin";
import { seal, unseal } from "./vault";

export type DeletionRequest = { email?: unknown; user?: unknown; confirm?: unknown };
// An invitation to one project, for whoever proves they own its address. Its ID is what a link carries. `host` owns
// the project, and `sender` is the admin who invited them, when that is known.
export type ProjectInvite = { id: string; project: string; host: string; email: string; at: number; role: Role; sender: string | null };
const INVITE = "id, project, host, email, at, role, sender";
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
		// `granted` marks an invitation that also let a new address in, so taking it back takes that back too.
		this.sql.exec(`CREATE TABLE IF NOT EXISTS project_invites (
			id TEXT PRIMARY KEY, project TEXT NOT NULL, host TEXT NOT NULL, email TEXT NOT NULL,
			at INTEGER NOT NULL, granted INTEGER NOT NULL DEFAULT 0, UNIQUE (project, email)
		)`);
		const columns = this.sql.exec<{ name: string }>("PRAGMA table_info(project_invites)").toArray().map(column => column.name);
		if (!columns.includes("role")) this.sql.exec("ALTER TABLE project_invites ADD COLUMN role TEXT NOT NULL DEFAULT 'developer'");
		if (!columns.includes("sender")) this.sql.exec("ALTER TABLE project_invites ADD COLUMN sender TEXT");
		this.initializeInvitations();
	}

	// Upgrade before serving any requests. Never seed again, including after
	// the last invitation is removed or the directory becomes unreadable.
	private initializeInvitations() {
		const kv = this.ctx.storage.kv;
		if (kv.get("invitations") !== undefined || this.sql.exec("SELECT 1 FROM access_log WHERE action = 'migrate' LIMIT 1").toArray().length) return;
		const { emails } = invitations((this.env as { ALLOWED_EMAILS?: string }).ALLOWED_EMAILS);
		const owner = kv.get<string>("owner");
		this.record("system", "migrate", owner ?? "");
		for (const email of emails) this.record("system", "import", email);
		const removed = this.sql.exec<{ id: string; email: string }>("SELECT id, email FROM users").toArray()
			.filter(row => !emails.has(row.email) && row.email !== owner);
		for (const { email } of removed) this.record("system", "revoke", email);
		kv.put("invitations", [...emails]);
		if (owner || emails.size || removed.length) console.log("Invitation directory initialized.");
		// Finish any outstanding removal before a reinvitation. Cron retries failures.
		for (const { id } of removed) this.ctx.waitUntil(this.reconcile(id));
	}

	// One authority for sign-in, existing credentials and unattended work. A
	// failed lookup throws. Only a definite denial may trigger revocation.
	access(value: string, generation?: number, user?: string): "admin" | "invited" | "denied" {
		const email = addressOf(value);
		if (!email || (generation !== undefined && generation !== this.generation(email))) return "denied";
		// An OAuth callback for a deleted ID must not complete after the same address is invited again.
		if (user && !this.sql.exec("SELECT 1 FROM users WHERE id = ? AND email = ?", user, email).toArray().length) return "denied";
		if (email === this.ctx.storage.kv.get<string>("owner")) return "admin";
		return this.grants().includes(email) ? "invited" : "denied";
	}

	private grants() {
		const list = this.ctx.storage.kv.get<string[]>("invitations");
		if (list === undefined) throw new Error("Missing invitations.");
		if (!Array.isArray(list) || !list.every(entry => typeof entry === "string" && addressOf(entry) === entry)) {
			throw new Error("Unreadable invitations.");
		}
		return list;
	}

	// Bootstrap and recovery are explicit operator actions, independent of
	// the invitation source. The address still has to pass provider verification.
	setOwner(value: string) {
		const owner = addressOf(value);
		if (!owner) return false;
		if (this.deletion(owner)) return "deleting";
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

	private record(actor: string, action: string, email: string) {
		this.sql.exec("INSERT INTO access_log (actor, action, email, at) VALUES (?, ?, ?, ?)", actor, action, email, Date.now());
	}

	private remove(actor: string, email: string) {
		this.record(actor, this.userOf(email) ? "revoke" : "cancel", email);
		// Letting someone back in later must not revive what they were invited to before.
		this.sql.exec("DELETE FROM project_invites WHERE email = ?", email);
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
		const owner = this.ctx.storage.kv.get<string>("owner")!;
		const grants = new Set(this.grants());
		const known = new Set(this.sql.exec<{ email: string }>("SELECT email FROM users").toArray().map(row => row.email));
		const latest = this.sql.exec<{ email: string; action: string }>(
			"SELECT email, action FROM access_log WHERE id IN (SELECT max(id) FROM access_log GROUP BY email)",
		).toArray();
		const changes = new Map(latest.map(row => [row.email, row.action]));
		const pending = new Set(this.sql.exec<{ email: string }>(
			"SELECT email FROM access_log WHERE action = 'revoke' AND completed_at IS NULL",
		).toArray().map(row => row.email));
		// A historical sign-in or a canceled invitation is not a revoked grant.
		const revoked = this.sql.exec<{ email: string }>(
			"SELECT DISTINCT email FROM access_log WHERE action = 'revoke' AND actor <> 'system'",
		).toArray().map(row => row.email);
		const addresses = new Set([owner, ...grants, ...pending, ...revoked]);
		// A confirmed deletion cannot be retried or reversed from Invitations.
		for (const [email, action] of changes) if (action === "delete") addresses.delete(email);
		const accounts = [...addresses].sort((a, b) => a === owner ? -1 : b === owner ? 1 : a.localeCompare(b)).map(email => ({
			email, pending: pending.has(email),
			state: email === owner ? "owner" : !grants.has(email) ? "revoked"
				: known.has(email) && changes.get(email) !== "invite" ? "active" : "invited",
		}));
		// Older native clients require this flag to display the invite form.
		return { accounts, managed: true, revision: this.revision() };
	}

	async changeInvitation(user: string, change: InvitationChange | null) {
		if (!this.isAdmin(user)) return { error: "Administrator access required.", status: 403 };
		if (!change || change.revision !== this.revision()) return { error: "Invitations changed. Refresh and try again.", status: 409 };
		const { action } = change;
		const grants = this.grants();
		const email = addressOf(change.email);
		if (!email || (action === "invite" && email.length > 254)) return { error: "Enter one email address.", status: 400 };
		if (email === this.ctx.storage.kv.get("owner")) return { error: "The owner must keep access.", status: 409 };
		if (this.deletion(email)) return { error: "This account is being deleted.", status: 409 };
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
			return { error: action === "invite" ? "This address already has access." : "Refresh invitations and try again.", status: 409 };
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
		// Cron may retry shutdown. Only an explicit operator retry can resume erasure.
		const pending = account && (this.deletion(account.email) ?? this.pending(account.email));
		const done = await this.env.REGISTRY.getByName(user).reconcileAccess(user, pending?.id);
		if (pending && done) {
			this.sql.exec("UPDATE access_log SET completed_at = ? WHERE id = ? AND completed_at IS NULL", Date.now(), pending.id);
		}
	}

	private deletion(email: string) {
		return this.sql.exec<{ id: number }>("SELECT id FROM access_log WHERE email = ? AND action = 'delete'", email).toArray()[0];
	}

	private readonly deleting = new Set<string>();

	// Only the operator route calls this. No work starts from an address alone, even on retry.
	async accountDeletion(request: DeletionRequest | null, execute: boolean) {
		const email = addressOf(request?.email);
		if (!email) return { error: "Enter one verified email address.", status: 400 };
		const [account] = this.sql.exec<{ id: string }>("SELECT id FROM users WHERE email = ?", email).toArray();
		if (!account) return { error: "Account not found.", status: 404 };
		const user = account.id;
		if (this.isAdmin(user)) return { error: "Transfer ownership before deleting the owner.", status: 409 };
		const registry = this.env.REGISTRY.getByName(user);
		let deletion = this.deletion(email);
		if (!execute) {
			const identities = this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM identities WHERE user_id = ?", user).one().n;
			return { user, identities, pending: !!deletion, inventory: await registry.inventory() };
		}
		if (request?.user !== user || request.confirm !== "DELETE " + user) return { error: "Confirm the exact account ID.", status: 409 };
		if (this.deleting.has(user)) return { error: "Deletion already running.", status: 409 };
		if (!deletion) {
			const remaining = this.grants().filter(entry => entry !== email);
			this.ctx.storage.transactionSync(() => {
				this.ctx.storage.kv.put("invitations", remaining);
				this.sql.exec("DELETE FROM project_invites WHERE email = ? OR host = ?", email, user);
				this.record("operator", "delete", email);
			});
			deletion = this.deletion(email)!;
		}
		this.deleting.add(user);
		try {
			// Keep the account reachable by cleanup until every child acknowledges erasure.
			await registry.eraseAccount(user, deletion.id);
			this.ctx.storage.transactionSync(() => {
				// Preserve the migration barrier and a monotonically increasing directory revision.
				this.record("operator", "deleted", "");
				this.sql.exec("UPDATE access_log SET email = '' WHERE email = ? AND action = 'migrate'", email);
				this.sql.exec("DELETE FROM access_log WHERE email = ?", email);
				this.sql.exec("UPDATE access_log SET actor = 'deleted' WHERE actor = ?", user);
				this.sql.exec("DELETE FROM identities WHERE user_id = ?", user);
				this.sql.exec("DELETE FROM users WHERE id = ?", user);
			});
			return { deleted: true };
		} finally {
			this.deleting.delete(user);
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

	// What signs the deployment's notifications to Apple. One is made for all accounts, because Apple refuses a provider
	// that makes them often.
	async pushToken(): Promise<string | undefined> {
		const key = pushKey(this.env), kv = this.ctx.storage.kv;
		if (!key) return;
		const label = "push:" + key.id, last = kv.get<{ id: string; at: number; sealed: string }>("pushToken");
		if (last?.id === key.id && Date.now() - last.at < TOKEN_MS) return unseal(this.env.MCP_KEY, label, last.sealed);
		const at = Date.now(), token = await signToken(key, at);
		kv.put("pushToken", { id: key.id, at, sealed: await seal(this.env.MCP_KEY, label, token) });
		return token;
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

	// ---- Invitations to a project ----

	private userOf(email: string) {
		return this.sql.exec<{ id: string }>("SELECT id FROM users WHERE email = ?", email).toArray()[0]?.id;
	}

	private emailOf(user: string) {
		return this.sql.exec<{ email: string }>("SELECT email FROM users WHERE id = ?", user).toArray()[0]?.email;
	}

	// `host` owns the project and `sender` manages it, which the caller has checked. Only the owner of this tiny-harness
	// lets new people in, so an invitation from anyone else reaches people who already have access, also when it is to
	// a project of that owner's.
	inviteToProject(host: string, project: string, value: unknown, role?: Role, sender = host): { id: string } | { error: string } {
		const email = addressOf(value);
		if (!email || email.length > 254) return { error: "Enter one email address." };
		if (email === this.emailOf(host)) return { error: sender === host ? "You’re already in this project." : "This person is already in the project." };
		const [known] = this.sql.exec<{ id: string }>("SELECT id FROM project_invites WHERE project = ? AND email = ?", project, email).toArray();
		if (known) {
			// Inviting someone again can change what they join as. Older clients name no role.
			if (role) this.sql.exec("UPDATE project_invites SET role = ? WHERE id = ?", role, known.id);
			return known;
		}
		if (this.projectInvites(host, project).length >= 50) return { error: "Up to 50 invitations can wait at a time." };
		const granted = this.access(email) === "denied";
		if (granted) {
			if (!this.isAdmin(sender)) return { error: "This person can’t sign in to tiny-harness yet. Ask its owner to invite them first." };
			if (this.pending(email) || this.deletion(email) || this.generation(email)) return { error: "This person’s access was revoked. Reinvite them in Settings, under Invitations, first." };
		}
		const id = crypto.randomUUID();
		this.ctx.storage.transactionSync(() => {
			if (granted) {
				this.record(sender, "invite", email);
				this.ctx.storage.kv.put("invitations", [...this.grants(), email]);
			}
			this.sql.exec("INSERT INTO project_invites (id, project, host, email, at, granted, role, sender) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, project, host, email, Date.now(), Number(granted), role ?? "developer", sender);
		});
		return { id };
	}

	projectInvites(host: string, project?: string): ProjectInvite[] {
		return this.sql.exec<ProjectInvite>(`SELECT ${INVITE} FROM project_invites WHERE host = ? AND (? IS NULL OR project = ?) ORDER BY at`, host, project ?? null, project ?? null).toArray();
	}

	// The invitations waiting for this account, by its verified address.
	invitesFor(user: string): ProjectInvite[] {
		return this.sql.exec<ProjectInvite>(`SELECT ${INVITE} FROM project_invites WHERE email = (SELECT email FROM users WHERE id = ?) ORDER BY at`, user).toArray();
	}

	projectInvite(id: string): ProjectInvite | undefined {
		const [invite] = this.sql.exec<ProjectInvite>(`SELECT ${INVITE} FROM project_invites WHERE id = ?`, id).toArray();
		// Whoever sent it may have lost access since.
		const from = invite && this.emailOf(invite.host);
		return from && this.access(from) !== "denied" ? invite : undefined;
	}

	// Answered, by the person it is for.
	settleInvite(user: string, id: string): boolean {
		return this.invitesFor(user).some(invite => invite.id === id) && this.sql.exec("DELETE FROM project_invites WHERE id = ?", id).rowsWritten > 0;
	}

	// Taken back. Access given only for this invitation goes with it, unless the person has signed in since.
	withdrawInvite(host: string, project: string, id: string, by = host): boolean {
		const [invite] = this.sql.exec<{ email: string; granted: number }>("SELECT email, granted FROM project_invites WHERE id = ? AND project = ? AND host = ?", id, project, host).toArray();
		if (!invite) return false;
		const { email, granted } = invite;
		this.ctx.storage.transactionSync(() => {
			this.sql.exec("DELETE FROM project_invites WHERE id = ?", id);
			if (!granted || !(this.isAdmin(host) || this.isAdmin(by)) || this.userOf(email)) return;
			const [other] = this.sql.exec<{ id: string }>("SELECT id FROM project_invites WHERE email = ? LIMIT 1", email).toArray();
			if (other) {
				this.sql.exec("UPDATE project_invites SET granted = 1 WHERE id = ?", other.id);
				return;
			}
			this.remove(by, email);
			this.ctx.storage.kv.put("invitations", this.grants().filter(entry => entry !== email));
		});
		return true;
	}

	// Every account, for the snapshot cleanup, which must know every session's current snapshot.
	users(): string[] {
		return this.sql.exec<{ id: string }>("SELECT id FROM users").toArray().map((row) => row.id);
	}
}
