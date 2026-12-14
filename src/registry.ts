// One account's Durable Object, named after the account's ID: who the person is, their browser sign-ins, their
// Claude connection, their sessions, and the MCP servers they connected.
import { DurableObject } from "cloudflare:workers";
import { auth } from "@modelcontextprotocol/client";
import { CATALOG, catalogEntry, ready, urlFor, urlsOf, type OAuthApp, type OAuthApps } from "./catalog";
import type { McpServerInfo, McpServerInput, McpServerOpen } from "./mcp";
import { NeedsSignIn, StoredProvider, challengeOf, describeFailure, guardedFetch, pendingMatches, serverOfState, type OAuthRecord } from "./oauth";
import { startingPoint, type Project, type NewSession, type Preferences } from "./projects";
import { SESSION_MS, mayJoin, randomToken, sha256, type Identity } from "./signin";
import { seal, unseal } from "./vault";

export type SessionInfo = Partial<Preferences> & { id: string; title: string; createdAt: number; updatedAt: number; projectId: string | null; running: boolean };
export type Profile = { name: string; email: string; provider: Identity["provider"]; avatar: string | null };
// The account's Claude connection, as the page may see it. `endedAt` is set once Anthropic refused the token,
// such as after the person revoked it, so the page asks them to connect again.
export type ClaudeInfo = { connectedAt: number; expiresAt: number; endedAt?: number };
type StoredClaude = ClaudeInfo & { sealed: string };

type Row = { id: string; title: string; created_at: number; updated_at: number; project_id: string | null; preferences: string | null; running: number };
type McpRow = { name: string; title: string | null; url: string; header_names: string; tools: string | null };
// `app` and `scope` are set for a built-in server. Every method that may use the deployment's OAuth apps
// takes them from its caller as `apps`; see appsOf() for why the Registry does not read them itself.
type OAuthLoaded = { url: string; app: OAuthApp | undefined; scope: string | undefined; record: OAuthRecord };

// An access token this close to its end is renewed before it is used.
const RENEW_BEFORE_MS = 60_000;

export class Registry extends DurableObject<Env> {
	private readonly sql: SqlStorage;
	// The last task of each MCP server's queue. Tasks that read and then write a server's record run one at a time.
	private readonly queues = new Map<string, Promise<unknown>>();

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.sql.exec(
			`CREATE TABLE IF NOT EXISTS sessions (
				id TEXT PRIMARY KEY,
				title TEXT NOT NULL,
				created_at INTEGER NOT NULL,
				updated_at INTEGER NOT NULL
			)`,
		);
		this.sql.exec("CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, settings TEXT NOT NULL)");
		const columns = this.sql.exec<{ name: string }>("PRAGMA table_info(sessions)").toArray().map((column) => column.name);
		if (!columns.includes("project_id")) this.sql.exec("ALTER TABLE sessions ADD COLUMN project_id TEXT REFERENCES projects(id)");
		if (!columns.includes("preferences")) this.sql.exec("ALTER TABLE sessions ADD COLUMN preferences TEXT");
		if (!columns.includes("running")) this.sql.exec("ALTER TABLE sessions ADD COLUMN running INTEGER NOT NULL DEFAULT 0");
		// `sealed` is the server's headers, encrypted. `header_names` repeats their names so the page can show them.
		this.sql.exec(
			`CREATE TABLE IF NOT EXISTS mcp_servers (
				name TEXT PRIMARY KEY,
				url TEXT NOT NULL,
				sealed TEXT NOT NULL,
				header_names TEXT NOT NULL,
				tools TEXT
			)`,
		);
		// The name the owner gave a server, as they typed it. `name` is the key derived from it. Older rows have none.
		if (!this.sql.exec<{ name: string }>("PRAGMA table_info(mcp_servers)").toArray().some((column) => column.name === "title")) {
			this.sql.exec("ALTER TABLE mcp_servers ADD COLUMN title TEXT");
		}
		// A server's OAuth state. `sealed` is an OAuthRecord, encrypted: tokens and the clients the harness registered.
		this.sql.exec(
			`CREATE TABLE IF NOT EXISTS mcp_oauth (
				name TEXT PRIMARY KEY,
				sealed TEXT NOT NULL
			)`,
		);
		// The browsers signed in to this account, by the hash of the secret in their cookie.
		this.sql.exec(
			`CREATE TABLE IF NOT EXISTS logins (
				hash TEXT PRIMARY KEY,
				created_at INTEGER NOT NULL
			)`,
		);
	}

	// ---- The account ----

	// Records who signed in and returns the secret for the browser's cookie.
	async signedIn(identity: Identity): Promise<string> {
		const profile: Profile = { name: identity.name, email: identity.email, provider: identity.provider, avatar: identity.avatar };
		this.ctx.storage.kv.put("profile", profile);
		const secret = randomToken();
		this.sql.exec("DELETE FROM logins WHERE created_at < ?", Date.now() - SESSION_MS);
		this.sql.exec("INSERT INTO logins (hash, created_at) VALUES (?, ?)", await sha256(secret), Date.now());
		return secret;
	}

	// A sign-in counts while it is fresh and the account is still invited, so taking someone off the invite list
	// ends their sign-ins at once instead of when their cookie runs out.
	async authenticate(secret: string, allowed: string | undefined): Promise<boolean> {
		const [login] = this.sql.exec<{ created_at: number }>("SELECT created_at FROM logins WHERE hash = ?", await sha256(secret)).toArray();
		const email = this.profile()?.email;
		return Boolean(login) && Date.now() - login.created_at < SESSION_MS && email !== undefined && mayJoin(email, allowed);
	}

	async signOut(secret: string): Promise<void> {
		this.sql.exec("DELETE FROM logins WHERE hash = ?", await sha256(secret));
	}

	profile(): Profile | undefined {
		return this.ctx.storage.kv.get<Profile>("profile");
	}

	claudeInfo(): ClaudeInfo | undefined {
		const stored = this.ctx.storage.kv.get<StoredClaude>("claude");
		return stored && { connectedAt: stored.connectedAt, expiresAt: stored.expiresAt, ...(stored.endedAt ? { endedAt: stored.endedAt } : {}) };
	}

	// `token` came from Claude Code's setup-token, through ClaudeLogin.
	async claudeSet(token: string, expiresAt: number): Promise<ClaudeInfo> {
		const info = { connectedAt: Date.now(), expiresAt };
		this.ctx.storage.kv.put<StoredClaude>("claude", { ...info, sealed: await seal(this.env.MCP_KEY, "claude", token) });
		return info;
	}

	// The token, readable, while it works. Only the Worker's model gateway and the session namer call this;
	// no route returns it.
	async claudeToken(): Promise<string | undefined> {
		const stored = this.ctx.storage.kv.get<StoredClaude>("claude");
		if (!stored || stored.endedAt || stored.expiresAt <= Date.now()) return undefined;
		return unseal(this.env.MCP_KEY, "claude", stored.sealed);
	}

	// Anthropic refused the token. It stays ended until the person connects again.
	claudeEnded(): void {
		const stored = this.ctx.storage.kv.get<StoredClaude>("claude");
		if (stored && !stored.endedAt) this.ctx.storage.kv.put<StoredClaude>("claude", { ...stored, endedAt: Date.now() });
	}

	claudeRemove(): void {
		this.ctx.storage.kv.delete("claude");
	}

	// ---- Projects ----

	projects(): Project[] {
		return this.sql.exec<{ settings: string }>("SELECT settings FROM projects ORDER BY rowid").toArray().map((row) => {
			// Only projects that already opted into GitHub keep authenticated checkout on upgrade.
			const { id, name, repo, branch, archived, connections, accountCheckout = connections?.includes("github") ?? false } = JSON.parse(row.settings);
			return { id, name, repo, branch, archived, accountCheckout };
		});
	}

	saveProject(id: string | null, settings: Omit<Project, "id">): Project | { error: string } {
		const projects = this.projects();
		if (id && !projects.some((project) => project.id === id)) return { error: "No such project." };
		const others = projects.filter((project) => project.id !== id);
		if (others.some((project) => project.name.toLowerCase() === settings.name.toLowerCase())) return { error: "You already have a project with that name." };
		const project = { ...settings, id: id ?? crypto.randomUUID() };
		this.sql.exec("INSERT INTO projects VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET settings = excluded.settings", project.id, JSON.stringify(project));
		return project;
	}

	private activeProject(id: string): Project | undefined {
		return this.projects().find((project) => project.id === id && !project.archived);
	}

	move(id: string, projectId: string | null): boolean {
		if (projectId !== null && !this.activeProject(projectId)) return false;
		return this.sql.exec("UPDATE sessions SET project_id = ? WHERE id = ?", projectId, id).rowsWritten > 0;
	}

	// ---- Sessions ----

	list(): SessionInfo[] {
		return this.sql
			.exec<Row>("SELECT * FROM sessions ORDER BY updated_at DESC")
			.toArray()
			.map((row) => ({ id: row.id, title: row.title, createdAt: row.created_at, updatedAt: row.updated_at, projectId: row.project_id, running: Boolean(row.running), ...(row.preferences && JSON.parse(row.preferences)) }));
	}

	create(options: NewSession) {
		const { projectId } = options;
		const project = projectId ? this.activeProject(projectId) : undefined;
		if (projectId && !project) return;
		const choice = { model: options.model, effort: options.effort };
		const session: SessionInfo = { id: crypto.randomUUID(), title: "", createdAt: Date.now(), updatedAt: Date.now(), projectId, running: false, ...choice };
		this.sql.exec("INSERT INTO sessions (id, title, created_at, updated_at, project_id, preferences) VALUES (?, '', ?, ?, ?, ?)", session.id, session.createdAt, session.updatedAt, projectId, JSON.stringify(choice));
		return { session, setup: project && startingPoint(project, options) };
	}

	setPreferences(id: string, { model, effort }: Preferences): void {
		this.sql.exec("UPDATE sessions SET preferences = ? WHERE id = ?", JSON.stringify({ model, effort }), id);
	}

	setRunning(id: string, running: boolean): void {
		this.sql.exec("UPDATE sessions SET running = ? WHERE id = ?", Number(running), id);
	}

	// An older session may have no saved choices. Only a missing row means this isn't our session.
	preferencesFor(id: string): Partial<Preferences> | undefined {
		const [row] = this.sql.exec<{ preferences: string | null }>("SELECT preferences FROM sessions WHERE id = ?", id).toArray();
		return row && JSON.parse(row.preferences ?? "{}");
	}

	// Records activity, and says whether the session still needs a name.
	touch(id: string): boolean {
		const [row] = this.sql.exec<{ title: string }>("UPDATE sessions SET updated_at = ? WHERE id = ? RETURNING title", Date.now(), id).toArray();
		return row?.title === "";
	}

	rename(id: string, title: string): void {
		this.sql.exec("UPDATE sessions SET title = ? WHERE id = ?", title, id);
	}

	// Names a session that has no name yet, and says whether it did.
	setTitle(id: string, title: string): boolean {
		return this.sql.exec("UPDATE sessions SET title = ? WHERE id = ? AND title = ''", title, id).rowsWritten > 0;
	}

	remove(id: string): void {
		this.sql.exec("DELETE FROM sessions WHERE id = ?", id);
	}

	// ---- MCP servers ----

	// The servers a session can use: the user's own, and the built-in ones the user connected.
	async mcpUsable(apps: OAuthApps): Promise<string[]> {
		return (await this.mcpList(apps)).filter((server) => !server.builtin || server.oauth.signedIn).map((server) => server.name);
	}

	// The built-in servers, whether or not anyone connected them, then the user's own servers by name.
	async mcpList(apps: OAuthApps): Promise<McpServerInfo[]> {
		const rows = this.sql.exec<McpRow>("SELECT name, title, url, header_names, tools FROM mcp_servers ORDER BY name").toArray();
		const stored = await Promise.all(
			rows.map(async (row) => {
				const tokens = (await this.oauthLoad(row.name, apps))?.record.tokens;
				return {
					name: row.name,
					title: row.title ?? row.name,
					url: row.url,
					headerNames: JSON.parse(row.header_names) as string[],
					tools: row.tools === null ? null : (JSON.parse(row.tools) as string[]),
					oauth: { signedIn: Boolean(tokens), issuer: tokens?.issuer ?? null },
				};
			}),
		);
		const builtin = CATALOG.map((entry) => ({
			...(stored.find((server) => server.name === entry.name) ?? { name: entry.name, url: entry.url ?? "", headerNames: [], tools: null, oauth: { signedIn: false, issuer: null } }),
			title: entry.title,
			builtin: { title: entry.title, ready: ready(entry, apps), regions: entry.regions ?? null },
		}));
		return [...builtin, ...stored.filter((server) => !catalogEntry(server.name)).map((server) => ({ ...server, builtin: null }))];
	}

	// Stores a server under its key, replacing one with the same key and signing it out. `server` has passed validateServer().
	async mcpPut(name: string, title: string, server: McpServerInput): Promise<void> {
		await this.exclusive(name, async () => {
			const record: OAuthRecord = { clients: {} };
			const [headers, oauth] = await Promise.all([seal(this.env.MCP_KEY, name, JSON.stringify(server.headers)), seal(this.env.MCP_KEY, `oauth:${name}`, JSON.stringify(record))]);
			this.sql.exec(
				"INSERT OR REPLACE INTO mcp_servers (name, title, url, sealed, header_names, tools) VALUES (?, ?, ?, ?, ?, ?)",
				name,
				title,
				server.url,
				headers,
				JSON.stringify(Object.keys(server.headers)),
				server.tools === null ? null : JSON.stringify(server.tools),
			);
			this.sql.exec("INSERT OR REPLACE INTO mcp_oauth (name, sealed) VALUES (?, ?)", name, oauth);
		});
	}

	async mcpRemove(name: string): Promise<void> {
		await this.exclusive(name, async () => {
			this.sql.exec("DELETE FROM mcp_servers WHERE name = ?", name);
			this.sql.exec("DELETE FROM mcp_oauth WHERE name = ?", name);
		});
	}

	// Returns a server with its headers readable. Only the MCP gateway calls this; no route of the Worker does.
	async mcpOpen(name: string): Promise<McpServerOpen | undefined> {
		const [row] = this.sql.exec<McpRow & { sealed: string }>("SELECT name, url, sealed, header_names, tools FROM mcp_servers WHERE name = ?", name).toArray();
		if (!row) return undefined;
		const oauth = await this.oauthLoad(name, {});
		return {
			url: row.url,
			headers: JSON.parse(await unseal(this.env.MCP_KEY, name, row.sealed)),
			tools: row.tools === null ? null : JSON.parse(row.tools),
			signedIn: Boolean(oauth?.record.tokens),
		};
	}

	// ---- OAuth sign-in for MCP servers ----

	// Starts a sign-in and returns the address of the provider's page for the owner's browser.
	// `origin` is the harness's own public address, where the provider sends the browser back to.
	// `region` picks the server of a built-in provider that runs one per region. `native` is set when the Mac app
	// started the sign-in, so its state sends the provider's answer on to the app (newState() in oauth.ts).
	async oauthStart(name: string, origin: string, apps: OAuthApps, region?: string, native = false): Promise<{ url: string } | { error: string }> {
		return this.exclusive(name, async () => {
			const entry = catalogEntry(name);
			if (entry) {
				if (!ready(entry, apps)) {
					return { error: `${entry.title} is not set up on this tiny-harness yet. Whoever runs it has to register an OAuth app with ${entry.title} and store it with: npm run oauth-app ${name}` };
				}
				const url = urlFor(entry, region);
				if (!url) return { error: `Choose where you use ${entry.title}, then connect again.` };
				await this.builtinPut(entry.name, url);
			}
			const loaded = await this.oauthLoad(name, apps);
			if (!loaded) return { error: `No MCP server is named ${name}.` };
			const { record } = loaded;
			// A client registered for another address of the harness has the wrong redirect address.
			if (record.origin !== origin) record.clients = {};
			record.origin = origin;
			// A new sign-in replaces the old one and asks the server again which authorization server it uses.
			delete record.tokens;
			delete record.discovery;
			delete record.pending;
			const provider = new StoredProvider(name, record, { app: loaded.app, interactive: true, native });
			try {
				const challenge = await challengeOf(loaded.url);
				const scope = loaded.scope ?? challenge.scope;
				await auth(provider, { serverUrl: loaded.url, fetchFn: guardedFetch, ...(scope ? { scope } : {}), ...(challenge.resourceMetadataUrl ? { resourceMetadataUrl: challenge.resourceMetadataUrl } : {}) });
			} catch (error) {
				return { error: `The sign-in could not start: ${describeFailure(error)}.` };
			} finally {
				await this.oauthSave(name, record);
			}
			const url = provider.authorizationUrl;
			if (url?.protocol !== "https:") return { error: "The sign-in could not start: the server gave no HTTPS sign-in page." };
			return { url: url.toString() };
		});
	}

	// Finishes a sign-in with the query string the provider sent the browser back with.
	async oauthFinish(query: string, apps: OAuthApps): Promise<{ server: string; title: string } | { error: string }> {
		const params = new URLSearchParams(query);
		const state = params.get("state") ?? "";
		const stale = { error: "This sign-in is not valid any more. Start it again from Connections." };
		const name = serverOfState(state);
		if (!name) return stale;
		return this.exclusive(name, async () => {
			const loaded = await this.oauthLoad(name, apps);
			if (!loaded || !pendingMatches(loaded.record, state, Date.now())) return stale;
			const { record } = loaded;
			const provider = new StoredProvider(name, record, { app: loaded.app, interactive: true });
			try {
				// The error text in the query is not shown: anyone can put text into a link to the callback page.
				if (params.has("error")) return { error: params.get("error") === "access_denied" ? "Access was not granted." : "The provider answered with an error instead of signing in." };
				const code = params.get("code");
				const iss = params.get("iss");
				if (!code) return stale;
				await auth(provider, { serverUrl: loaded.url, authorizationCode: code, fetchFn: guardedFetch, ...(iss ? { iss } : {}), ...(loaded.scope ? { scope: loaded.scope } : {}) });
				const [row] = this.sql.exec<{ title: string | null }>("SELECT title FROM mcp_servers WHERE name = ?", name).toArray();
				return { server: name, title: catalogEntry(name)?.title ?? row?.title ?? name };
			} catch (error) {
				return { error: `The sign-in could not be finished: ${describeFailure(error)}.` };
			} finally {
				// A state and its code verifier are used once.
				delete record.pending;
				await this.oauthSave(name, record);
			}
		});
	}

	async oauthSignOut(name: string): Promise<void> {
		await this.exclusive(name, async () => {
			const loaded = await this.oauthLoad(name, {});
			if (!loaded) return;
			delete loaded.record.tokens;
			delete loaded.record.discovery;
			delete loaded.record.pending;
			await this.oauthSave(name, loaded.record);
		});
	}

	// The access token for a request to the server, renewed first when it is about to end.
	// Only the MCP gateway calls this and oauthRenew; no route of the Worker does.
	async oauthToken(name: string, apps: OAuthApps): Promise<string | undefined> {
		return this.exclusive(name, async () => {
			const loaded = await this.oauthLoad(name, apps);
			const tokens = loaded?.record.tokens;
			if (!loaded || !tokens) return undefined;
			const life = tokens.expires_in === undefined ? Infinity : tokens.expires_in * 1000;
			const left = (loaded.record.obtainedAt ?? 0) + life - Date.now();
			// At most half the token's life, or a token that lives less than the margin would be renewed on every request.
			if (tokens.refresh_token && left < Math.min(RENEW_BEFORE_MS, life / 2)) await this.renew(name, loaded);
			return loaded.record.tokens?.access_token ?? tokens.access_token;
		});
	}

	// Called when the server refused `refused` as an access token. Returns true when a different token is now stored.
	async oauthRenew(name: string, refused: string | undefined, apps: OAuthApps): Promise<boolean> {
		return this.exclusive(name, async () => {
			const loaded = await this.oauthLoad(name, apps);
			const tokens = loaded?.record.tokens;
			if (!loaded || !tokens) return false;
			// Another request renewed the token while this one was waiting.
			if (tokens.access_token !== refused) return true;
			if (tokens.refresh_token) return this.renew(name, loaded);
			// A refused token that cannot be renewed is of no use. The page then shows the server as signed out.
			delete loaded.record.tokens;
			await this.oauthSave(name, loaded.record);
			return false;
		});
	}

	// Exchanges the refresh token for new tokens. Call it inside exclusive().
	private async renew(name: string, loaded: OAuthLoaded): Promise<boolean> {
		const provider = new StoredProvider(name, loaded.record, { app: loaded.app, interactive: false });
		try {
			return (await auth(provider, { serverUrl: loaded.url, fetchFn: guardedFetch })) === "AUTHORIZED";
		} catch (error) {
			if (!(error instanceof NeedsSignIn)) console.error(JSON.stringify({ oauth: "renewing failed", server: name, error: describeFailure(error) }));
			return false;
		} finally {
			await this.oauthSave(name, loaded.record);
		}
	}

	private async oauthLoad(name: string, apps: OAuthApps): Promise<OAuthLoaded | undefined> {
		const [server] = this.sql.exec<{ url: string }>("SELECT url FROM mcp_servers WHERE name = ?", name).toArray();
		if (!server) return undefined;
		const [row] = this.sql.exec<{ sealed: string }>("SELECT sealed FROM mcp_oauth WHERE name = ?", name).toArray();
		const record: OAuthRecord = row ? JSON.parse(await unseal(this.env.MCP_KEY, `oauth:${name}`, row.sealed)) : { clients: {} };
		// The deployment's OAuth app is used only at an address the catalog gives its server.
		const entry = catalogEntry(name);
		const builtin = entry && urlsOf(entry).includes(server.url) ? entry : undefined;
		return { url: server.url, app: builtin && apps[builtin.name], scope: builtin?.scope, record };
	}

	// A built-in server is stored when a user first connects it, at the address of the catalog the user chose.
	// Choosing another region starts over. Call it inside exclusive().
	private async builtinPut(name: string, url: string): Promise<void> {
		const [row] = this.sql.exec<{ url: string }>("SELECT url FROM mcp_servers WHERE name = ?", name).toArray();
		if (row?.url === url) return;
		const headers = await seal(this.env.MCP_KEY, name, "{}");
		this.sql.exec("INSERT OR REPLACE INTO mcp_servers (name, url, sealed, header_names, tools) VALUES (?, ?, ?, '[]', NULL)", name, url, headers);
		this.sql.exec("DELETE FROM mcp_oauth WHERE name = ?", name);
	}

	private async oauthSave(name: string, record: OAuthRecord): Promise<void> {
		const sealed = await seal(this.env.MCP_KEY, `oauth:${name}`, JSON.stringify(record));
		this.sql.exec("INSERT INTO mcp_oauth (name, sealed) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET sealed = excluded.sealed", name, sealed);
	}

	// Runs the tasks of one MCP server one at a time, in the order they were requested.
	private exclusive<T>(name: string, task: () => Promise<T>): Promise<T> {
		const result = (this.queues.get(name) ?? Promise.resolve()).then(task, task);
		this.queues.set(name, result.catch(() => undefined));
		return result;
	}
}
