// Artifacts: pages an agent publishes for the person to open, each at one address that always shows its latest version.
// The owner's registry says what exists, what each version is and who can open it. This object, one per artifact, only
// holds the bytes, so an artifact outlives the session and the machine that made it.
import { DurableObject } from "cloudflare:workers";
import { openSignedLink, signedLink } from "./chart";
import { guardPage, pageHeaders } from "./page";
import { artifactAccess, sharedArtifacts, type Person } from "./sharing";
import { TITLE_LENGTH } from "./title";

// `session` is the one that published the latest version, while it exists and the reader can open it. `shared` is the
// artifact's own setting; `withSession` says its session is shared, which shares it too. `link` names its public
// address while it has one. A version's `content` names its bytes here.
export type ArtifactInfo = { id: string; title: string; version: number; createdAt: number; updatedAt: number; projectId: string | null; session: string | null; shared: boolean; withSession: boolean; link: string | null };
export type ArtifactVersion = { version: number; at: number; title: string };

export const MAX_PAGE = 8 << 20;
export const MAX_PREVIEW = 500_000;
const CHUNK = 512 * 1024;
type Kind = "page" | "preview";

export class Artifact extends DurableObject<Env> {
	private get sql() { return this.ctx.storage.sql; }

	// Only a page to keep makes the table, so an address nobody uses, or no longer uses, stores nothing.
	save(owner: string, content: string, files: Record<Kind, ArrayBuffer>) {
		this.ctx.storage.transactionSync(() => {
			this.sql.exec("CREATE TABLE IF NOT EXISTS parts (content TEXT, kind TEXT, part INTEGER, data BLOB NOT NULL, PRIMARY KEY (content, kind, part))");
			this.ctx.storage.kv.put("owner", owner);
			for (const [kind, data] of Object.entries(files)) {
				for (let part = 0; part * CHUNK < data.byteLength; part++) {
					this.sql.exec("INSERT INTO parts VALUES (?, ?, ?, ?)", content, kind, part, data.slice(part * CHUNK, (part + 1) * CHUNK));
				}
			}
		});
	}

	// A public link names only the artifact. Whose it is, and whether the link still works, its owner's registry says.
	owner(): string | undefined {
		return this.ctx.storage.kv.get<string>("owner");
	}

	read(content: string, kind: Kind): ArrayBuffer | undefined {
		if (!this.owner()) return;
		const parts = this.sql.exec<{ data: ArrayBuffer }>("SELECT data FROM parts WHERE content = ? AND kind = ? ORDER BY part", content, kind).toArray().map(row => new Uint8Array(row.data));
		if (!parts.length) return;
		const whole = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
		let at = 0;
		for (const part of parts) {
			whole.set(part, at);
			at += part.length;
		}
		return whole.buffer;
	}

	async drop(contents: string[]) {
		if (!this.owner()) return;
		for (const content of contents) this.sql.exec("DELETE FROM parts WHERE content = ?", content);
		if (!this.sql.exec("SELECT 1 FROM parts LIMIT 1").toArray().length) await this.erase();
	}

	async erase() {
		await this.ctx.storage.deleteAll();
	}
}

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });
const gone = () => json({ error: "This artifact is no longer available." }, 404);

// The link is signed so that a made-up one is refused without looking anything up. Turning it off forgets its ID, and
// turning it on again makes another, so an address that was taken back never works again.
const PURPOSE = "artifact-link/v1";
async function present<T extends ArtifactInfo & { owner?: Person }>(env: Env, origin: string, { link, ...artifact }: T) {
	return { ...artifact, url: `${origin}/a/${artifact.id}`, publicUrl: link && `${origin}/pub/${await signedLink(env.MCP_KEY, PURPOSE, artifact.id, link)}` };
}

async function file(env: Env, id: string, content: string | undefined, kind: Kind) {
	return content === undefined ? undefined : await env.ARTIFACT.getByName(id).read(content, kind);
}

// /api/artifacts for a signed-in person. Anyone who can open an artifact reads it; only its owner changes it, and only
// here: an agent has no way to share, open to the public, rename or delete one.
export async function artifactApi(request: Request, env: Env, user: string, id?: string, action?: string): Promise<Response> {
	const url = new URL(request.url), { method } = request;
	const registry = env.REGISTRY.getByName(user);
	if (!id) {
		if (method !== "GET") return json({ error: "Method not allowed" }, 405);
		const list = url.searchParams.has("shared") ? await sharedArtifacts(env, user) : await registry.artifacts();
		return json(await Promise.all(list.map(artifact => present(env, url.origin, artifact))));
	}
	const access = await artifactAccess(env, user, id);
	if (!access) return gone();
	const { artifact, projects } = access, holder = env.REGISTRY.getByName(artifact.owner?.id ?? user);
	if (method === "GET" && (action === "page" || action === "preview")) {
		const wanted = url.searchParams.get("version");
		if (wanted !== null && !/^[1-9]\d{0,8}$/.test(wanted)) return gone();
		const data = await file(env, id, await holder.artifactContent(id, wanted === null ? artifact.version : Number(wanted), projects), action);
		if (!data) return gone();
		if (action === "page") return new Response(guardPage(new Uint8Array(data)), { headers: pageHeaders("'self'") });
		return new Response(data, { headers: { "content-type": "image/jpeg", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin",
			"cache-control": wanted === null ? "no-store" : "private, max-age=86400" } });
	}
	if (action) return json({ error: "Not found" }, 404);
	if (method === "GET") return json({ ...await present(env, url.origin, artifact), versions: await holder.artifactVersions(id, projects) });
	if (artifact.owner) return json({ error: `Only ${artifact.owner.name} can change this artifact.` }, 403);
	if (method === "DELETE") {
		await registry.artifactRemove(id);
		return json({ deleted: id });
	}
	if (method !== "PATCH") return json({ error: "Method not allowed" }, 405);
	const { title, shared, public: open } = (await request.json().catch(() => null) ?? {}) as { title?: unknown; shared?: unknown; public?: unknown };
	const name = title === undefined ? undefined : artifactTitle(title);
	if (name === null || (shared !== undefined && typeof shared !== "boolean") || (open !== undefined && typeof open !== "boolean") || [title, shared, open].every(value => value === undefined)) {
		return json({ error: `Send a title of 1 to ${TITLE_LENGTH} characters, or choose shared or public.` }, 400);
	}
	const result = await registry.artifactEdit(id, { title: name, shared, open });
	return "error" in result ? json(result, 409) : json(await present(env, url.origin, result));
}

export function artifactTitle(value: unknown): string | null {
	const title = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
	return title && title.length <= TITLE_LENGTH && !/\p{Cc}/u.test(title) ? title : null;
}

// Anyone with the link, signed in or not: the page itself, or the picture that previews the link elsewhere.
export async function publicArtifact(env: Env, url: URL, name: string): Promise<Response> {
	const missing = () => new Response("This page is no longer available.\n", { status: 404, headers: { "cache-control": "no-store" } });
	const [, token, picture] = /^([\w-]{64})(\.jpg)?$/.exec(name) ?? [];
	const ids = token ? await openSignedLink(env.MCP_KEY, PURPOSE, token) : undefined;
	if (!ids) return missing();
	const [id, link] = ids;
	const owner = await env.ARTIFACT.getByName(id).owner();
	const found = owner && await env.REGISTRY.getByName(owner).artifactOpened(id, link);
	const data = found ? await file(env, id, found.content, picture ? "preview" : "page") : undefined;
	if (!found || !data) return missing();
	// The apps that preview a link fetch its picture from their own servers. A link that was turned off soon stops too.
	if (picture) return new Response(data, { headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=300", "x-content-type-options": "nosniff", "x-robots-tag": "noindex" } });
	return new Response(guardPage(new Uint8Array(data), { title: found.title, picture: `${url.origin}/pub/${token}.jpg` }), { headers: pageHeaders("'none'") });
}
