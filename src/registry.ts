// The one Durable Object that knows which sessions exist and which MCP servers the owner connected.
import { DurableObject } from "cloudflare:workers";
import type { McpServerInfo, McpServerInput } from "./mcp";
import { seal, unseal } from "./vault";

export type SessionInfo = { id: string; title: string; createdAt: number; updatedAt: number };

type Row = { id: string; title: string; created_at: number; updated_at: number };
type McpRow = { name: string; url: string; header_names: string; tools: string | null };

const TITLE_LENGTH = 80;

export class Registry extends DurableObject<Env> {
	private readonly sql: SqlStorage;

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
	}

	list(): SessionInfo[] {
		return this.sql
			.exec<Row>("SELECT id, title, created_at, updated_at FROM sessions ORDER BY updated_at DESC")
			.toArray()
			.map((row) => ({ id: row.id, title: row.title, createdAt: row.created_at, updatedAt: row.updated_at }));
	}

	create(): SessionInfo {
		const session = { id: crypto.randomUUID(), title: "", createdAt: Date.now(), updatedAt: Date.now() };
		this.sql.exec("INSERT INTO sessions (id, title, created_at, updated_at) VALUES (?, '', ?, ?)", session.id, session.createdAt, session.updatedAt);
		return session;
	}

	has(id: string): boolean {
		return this.sql.exec("SELECT 1 FROM sessions WHERE id = ?", id).toArray().length === 1;
	}

	// Records activity. A session takes its title from its first message.
	touch(id: string, message: string): void {
		const title = message.trim().replace(/\s+/g, " ").slice(0, TITLE_LENGTH);
		this.sql.exec("UPDATE sessions SET updated_at = ?, title = CASE WHEN title = '' THEN ? ELSE title END WHERE id = ?", Date.now(), title, id);
	}

	remove(id: string): void {
		this.sql.exec("DELETE FROM sessions WHERE id = ?", id);
	}

	// ---- MCP servers ----

	mcpList(): McpServerInfo[] {
		return this.sql
			.exec<McpRow>("SELECT name, url, header_names, tools FROM mcp_servers ORDER BY name")
			.toArray()
			.map((row) => ({ name: row.name, url: row.url, headerNames: JSON.parse(row.header_names), tools: row.tools === null ? null : JSON.parse(row.tools) }));
	}

	// Stores a server, replacing one of the same name. `server` has passed validateServer().
	async mcpPut(name: string, server: McpServerInput): Promise<void> {
		const sealed = await seal(this.env.MCP_KEY, name, JSON.stringify(server.headers));
		this.sql.exec(
			"INSERT OR REPLACE INTO mcp_servers (name, url, sealed, header_names, tools) VALUES (?, ?, ?, ?, ?)",
			name,
			server.url,
			sealed,
			JSON.stringify(Object.keys(server.headers)),
			server.tools === null ? null : JSON.stringify(server.tools),
		);
	}

	mcpRemove(name: string): void {
		this.sql.exec("DELETE FROM mcp_servers WHERE name = ?", name);
	}

	// Returns a server with its headers readable. Only the MCP gateway calls this; no route of the Worker does.
	async mcpOpen(name: string): Promise<McpServerInput | undefined> {
		const [row] = this.sql.exec<McpRow & { sealed: string }>("SELECT name, url, sealed, header_names, tools FROM mcp_servers WHERE name = ?", name).toArray();
		if (!row) return undefined;
		return { url: row.url, headers: JSON.parse(await unseal(this.env.MCP_KEY, name, row.sealed)), tools: row.tools === null ? null : JSON.parse(row.tools) };
	}
}
