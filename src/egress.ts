// Outbound handlers: code in the Worker that receives requests a session container sends to a placeholder host.
// They keep connection credentials outside the container.
import { WorkerEntrypoint } from "cloudflare:workers";
import { Client, SdkHttpError, StreamableHTTPClientTransport, UnauthorizedError, type AuthProvider } from "@modelcontextprotocol/client";
import { MAX_PAGE, MAX_PREVIEW, artifactTitle } from "./artifacts";
import { appsOf, catalogEntry } from "./catalog";
import { chartPage, parseChart } from "./chart";
import { targetOf } from "./connect";
import { githubToken } from "./checkout";
import { MAC_LIMIT } from "./mac";
import { MCP_HOST, parseRoute, redact, summary, toKey } from "./mcp";
import { parsePreview } from "./preview";
import { parseStart, parseWeb } from "./webPreview";
import { connectionRegistry } from "./projects";
import { modelChoices, plansFor } from "./providers";
import type { ScheduleInfo } from "./registry";
import { MAX_PROMPT_CHARS, localLabel, nextAfter, parseSchedule, starts } from "./schedules";
import { written } from "./workflows";
import { SECRET_LOOKAHEAD, parseSecretProposal } from "./secrets";
import { canWork } from "./signin";
import type { Session } from "./session";
import { parseTool } from "./tools";
import { MAX_THREAD_PROMPT_CHARS, parseThread, parseThreadMessage, threadChoices, waitSeconds, type NewThread } from "./threads";
import { TITLE_LENGTH, fallbackTitle } from "./title";

export const MAC_HOST = "mac.internal";
export class MacEgress extends WorkerEntrypoint<Env, { user: string; session: string }> {
	async fetch(request: Request): Promise<Response> {
		const { user, session } = this.ctx.props;
		if (!await canWork(this.env, user)) return new Response(null, { status: 403 });
		const target = this.env.SESSION.get(this.env.SESSION.idFromString(session));
		const url = new URL(request.url);
		if (request.method === "POST" && url.pathname === "/request") return target.macCommand(user, "request");
		if (request.method === "POST" && url.pathname === "/stop") return target.macCommand(user, "stop");
		const run = request.method === "GET" && url.pathname.match(/^\/run\/([0-9a-f-]{36})$/)?.[1];
		if (run) return target.macCommand(user, "wait", run);
		if (request.method === "POST" && url.pathname === "/preview") {
			const choice = await request.text();
			if (parsePreview(choice)) return target.macCommand(user, "preview", choice);
		}
		if (request.method === "GET" && url.pathname === "/preview") return target.macCommand(user, "shown");
		if (request.method === "GET" && url.pathname === "/file") {
			const path = url.searchParams.get("path");
			if (path && path.length <= 4096 && !path.includes("\0")) return target.macCommand(user, "file", path);
		}
		if (request.method === "POST" && url.pathname === "/run" && request.body) {
			if (Number(request.headers.get("content-length")) > MAC_LIMIT) return new Response("Compressed workspace exceeds 32 MiB.", { status: 413 });
			let command: string;
			try {
				const bytes = atob(request.headers.get("x-mac-command") ?? "");
				command = bytes.length <= 8192 ? new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(bytes, c => c.charCodeAt(0))) : "";
			} catch {
				command = "";
			}
			if (command.trim() && !command.includes("\0")) return target.macCommand(user, "run", command, request.body);
		}
		return new Response("See tiny mac --help.", { status: url.pathname === "/" ? 200 : 400 });
	}
}

export class WebEgress extends WorkerEntrypoint<Env, { user: string; session: string }> {
	async fetch(request: Request): Promise<Response> {
		const { user, session } = this.ctx.props;
		if (!await canWork(this.env, user)) return new Response(null, { status: 403 });
		const target = this.env.SESSION.get(this.env.SESSION.idFromString(session));
		const { pathname } = new URL(request.url), key = request.headers.get("x-tiny-turn") ?? "";
		if (request.method === "GET" && pathname === "/status") return Response.json(await target.webShown(user) ?? {});
		if (request.method === "POST" && pathname === "/stop") return target.webCommand(user, key);
		const start = request.method === "POST" && pathname === "/start" ? parseStart(await request.text()) : undefined;
		if (start) return target.webStarts(user, key, start);
		const choice = request.method === "POST" && pathname === "/preview" ? parseWeb(await request.text()) : undefined;
		if (choice) return target.webCommand(user, key, choice);
		return new Response("See tiny web --help.", { status: 400 });
	}
}

// The GitHub hosts whose HTTPS the session's container sends here: git, the API, and release uploads.
export const GITHUB_HOSTS = ["github.com", "api.github.com", "uploads.github.com"];

// Receives the container's HTTPS requests to GitHub. When the session may use the GitHub connection, the
// handler adds its token, so `gh` and `git push` work while the container holds only a placeholder. Otherwise
// the request goes on without a credential, as it would have without this handler.
export class GitHubEgress extends WorkerEntrypoint<Env, { session?: string; user?: string }> {
	async fetch(request: Request): Promise<Response> {
		const { hostname: host, pathname, search } = new URL(request.url);
		if (!GITHUB_HOSTS.includes(host)) return new Response(null, { status: 403 });
		const headers = new Headers(request.headers);
		headers.delete("host");
		headers.delete("authorization");
		const token = await this.token();
		// Git sends a token as a password; the API takes it as a bearer token.
		if (token) headers.set("authorization", host === "github.com" ? `Basic ${btoa(`x-access-token:${token}`)}` : `Bearer ${token}`);
		// Redirects go back to the container, so the token never follows one to another host.
		return fetch(`https://${host}${pathname}${search}`, { method: request.method, headers, body: request.body, redirect: "manual" });
	}

	// The rule of every connection: connected, and switched on for this session.
	private async token(): Promise<string | undefined> {
		const { session: sessionId, user } = this.ctx.props ?? {};
		if (!sessionId || !user || !await canWork(this.env, user)) return;
		const { scope, choice } = await this.env.SESSION.get(this.env.SESSION.idFromString(sessionId)).mcpAccess();
		if ("on" in choice ? !choice.on.includes("github") : choice.off.includes("github")) return;
		return githubToken(this.env, user, scope);
	}
}

const MAX_ARGUMENT_BYTES = 5_000_000;
const CALL_TIMEOUT_MS = 110_000;

// Receives what a session's container sends to http://mcp.internal. This handler is the MCP client:
// it holds the credentials, and the container sees only the three plain operations described in mcp.ts.
// Nothing from the container's request reaches an MCP server except a tool name and its JSON arguments.
export class McpEgress extends WorkerEntrypoint<Env, { session?: string; user?: string }> {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (url.protocol !== "http:" || url.hostname !== MCP_HOST) return reply(404, { error: "Use tiny mcp list." });
		const sessionId = this.ctx.props?.session;
		const user = this.ctx.props?.user;
		if (!sessionId || !user) return reply(503, { error: "The MCP gateway lost track of this session. It works again after the container restarts." });
		if (!await canWork(this.env, user)) return new Response(null, { status: 403 });
		const session = this.env.SESSION.get(this.env.SESSION.idFromString(sessionId));
		if (url.pathname === "/-/connect" && ["GET", "POST"].includes(request.method)) {
			const post = request.method === "POST";
			const target = post ? targetOf(await request.json().catch(() => null)) : undefined;
			if (post && !target) return reply(400, { error: "See tiny connect --help." });
			const result = await session.requestConnection(user, target);
			return reply("error" in result ? 409 : post ? 202 : 200, result);
		}
		if (request.method === "GET" && url.pathname === "/-/slack") {
			const [before, replies] = ["before", "thread"].map(key => url.searchParams.get(key) ?? undefined);
			if ([before, replies].some(ts => ts !== undefined && !/^\d+\.\d+$/.test(ts))) return reply(400, { error: "Expected a Slack message timestamp, such as 1798586894.681469." });
			const read = await session.slackRead(user, { before, replies });
			if (!read) return reply(409, { error: "Only a request from Slack can read its channel, while the thread is linked." });
			return reply("error" in read ? 502 : 200, read);
		}
		if (request.method === "POST" && (url.pathname === "/-/keep" || url.pathname === "/-/report")) {
			const report = url.pathname === "/-/report" ? (await request.text()).trim() : undefined;
			if (report !== undefined && (!report || report.length > 3600)) return reply(400, { error: "Send 1–3600 characters of Markdown." });
			if (!await session.slackAction(user, report)) return reply(409, { error: "This action is unavailable for this turn or the Slack thread is no longer linked." });
			return reply(200, { message: report ? "Posted to the original Slack thread." : "Session kept in the project." });
		}
		// Checks a chart and draws its page, which `tiny chart` takes a picture of. Nothing is stored or published.
		if (request.method === "POST" && url.pathname === "/-/chart") {
			const parsed = parseChart(await request.json().catch(() => null));
			return "chart" in parsed ? chartPage(this.env, parsed.chart) : reply(400, parsed);
		}
		const route = parseRoute(url.pathname);
		const method = request.method;
		if (!route || (method !== "GET" && method !== "POST")) return reply(404, { error: "See tiny mcp --help." });

		// A session's choices never grant access to a server the account disconnected.
		const { scope, choice } = await session.mcpAccess();
		const registry = this.env.REGISTRY.getByName(connectionRegistry(user, scope));
		const usable = await this.env.REGISTRY.getByName(user).usableIn(user, scope, appsOf(this.env));
		const enabled = usable.filter((name) => catalogEntry(name)?.mcp !== false && ("on" in choice ? choice.on.includes(name) : !choice.off.includes(name)));
		if (!route.server) {
			return reply(200, {
				servers: enabled.map((name) => ({ name })),
				...(enabled.length === 0 ? { note: "No MCP server is available in this session. The user connects servers in the harness's Connections, and can switch them off per session." } : {}),
			});
		}

		// A server answers to the name its owner gave it in any spelling, such as GlideOS for glideos.
		const name = toKey(route.server);
		if (catalogEntry(name)?.mcp === false) {
			return reply(404, { error: `${catalogEntry(name)?.title} is not an MCP server here. Use gh and git, which reach it as the user when this session may; install gh if this machine lacks it. No sign-in is needed.` });
		}
		const found = enabled.includes(name) ? await registry.mcpOpen(name) : undefined;
		if (!found) return reply(404, { error: `No MCP server named ${JSON.stringify(name)} is available in this session. Available: ${enabled.join(", ") || "none"}.` });
		const allowed = (tool: string) => found.tools === null || found.tools.includes(tool);

		// Everything that must not reach the container: the stored header values, and each OAuth token this request used.
		const secrets: Record<string, string> = { ...found.headers };
		let token: string | undefined;
		const server: Connection = { url: found.url, headers: found.headers };
		if (found.signedIn) {
			server.auth = {
				token: async () => {
					token = await registry.oauthToken(name, appsOf(this.env));
					if (token) secrets[`oauth token ${Object.keys(secrets).length}`] = token;
					return token;
				},
				// The server refused the token. The request is sent once more when the registry could renew it.
				onUnauthorized: async () => {
					if (!(await registry.oauthRenew(name, token, appsOf(this.env)))) throw new UnauthorizedError();
				},
			};
		}

		try {
			if (!route.tool) {
				if (method !== "GET") return reply(405, { error: `Use tiny mcp list ${name} or tiny mcp call ${name} TOOL JSON.` });
				const { tools } = await withClient(server, (client) => client.listTools());
				return reply(200, { server: name, tools: tools.filter((tool) => allowed(tool.name)).map((tool) => ({ name: tool.name, summary: summary(tool.description) })) }, secrets);
			}

			const toolName = route.tool;
			if (!allowed(toolName)) return reply(404, { error: `The tool ${JSON.stringify(toolName)} is not available on ${name}. Run tiny mcp list ${name} for available tools.` });
			if (method === "GET") {
				const { tools } = await withClient(server, (client) => client.listTools());
				const tool = tools.find((candidate) => candidate.name === toolName);
				if (!tool) return reply(404, { error: `${name} has no tool named ${JSON.stringify(toolName)}. Run tiny mcp list ${name} for available tools.` });
				return reply(200, { name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations }, secrets);
			}

			const text = await request.text();
			if (text.length > MAX_ARGUMENT_BYTES) return reply(413, { error: `The arguments are larger than ${MAX_ARGUMENT_BYTES} bytes.` });
			let args: unknown;
			try {
				args = text.trim() === "" ? {} : JSON.parse(text);
			} catch {
				args = undefined;
			}
			if (typeof args !== "object" || args === null || Array.isArray(args)) {
				return reply(400, { error: "Pass one JSON object to tiny mcp call." });
			}

			const started = Date.now();
			const record = (ok: boolean, error?: string) =>
				this.ctx.waitUntil(
					session
						.recordMcp({ server: name, tool: toolName, ok, ms: Date.now() - started,
							arguments: redact(text, secrets).slice(0, 2000 + SECRET_LOOKAHEAD), error: error && redact(error, secrets).slice(0, 300 + SECRET_LOOKAHEAD) })
						.catch((failure: unknown) => console.error("recording an MCP call failed", String(failure))),
				);
			try {
				const result = await withClient(server, (client) => client.callTool({ name: toolName, arguments: args as Record<string, unknown> }, { timeout: CALL_TIMEOUT_MS }));
				// A tool that failed says why in its text, such as a 502 from the API behind it. The transcript shows the first line.
				const why = result.isError ? (result.content as { type?: string; text?: string }[] | undefined)?.find((block) => block.type === "text")?.text?.split("\n")[0] : undefined;
				record(!result.isError, why);
				return reply(result.isError ? 422 : 200, { isError: Boolean(result.isError), content: result.content, structuredContent: result.structuredContent }, secrets);
			} catch (error) {
				// The transcript shows this line to the user.
				record(false, refusedSignIn(error) ? `Not signed in to ${name}` : String(error));
				throw error;
			}
		} catch (error) {
			console.error(JSON.stringify({ egress: "mcp", server: name, failed: error instanceof Error ? error.name : "unknown" }));
			if (refusedSignIn(error)) {
				const entry = catalogEntry(name);
				const how = entry ? `press Connect next to ${entry.title}` : `sign in to ${name}`;
				return reply(401, { error: `The MCP server ${name} needs the user to sign in. Only the user can do that: offer a card with tiny connect request mcp ${name} so they can ${how}. Nothing in this container can.` }, secrets);
			}
			return reply(502, { error: `The MCP server ${name} did not answer the request: ${String(error)}` }, secrets);
		}
	}
}

export const SECRETS_HOST = "secrets.internal";

export class SecretsEgress extends WorkerEntrypoint<Env, { session: string; user: string }> {
	async fetch(request: Request) {
		const url = new URL(request.url);
		const { session: id, user } = this.ctx.props;
		if (!id || !user || !await canWork(this.env, user) || url.host !== SECRETS_HOST || url.protocol !== "http:") return new Response(null, { status: 404 });
		const session = this.env.SESSION.get(this.env.SESSION.idFromString(id));
		if (url.pathname !== "/" || !["GET", "POST"].includes(request.method)) return new Response(null, { status: 404 });
		const proposal = request.method === "POST" ? parseSecretProposal(await request.json().catch(() => null)) : undefined;
		if (proposal && "error" in proposal) return reply(400, proposal);
		const result = await session.requestSecret(user, proposal);
		if ("error" in result) return reply(409, result);
		if (proposal) return reply(202, { message: "The user can answer on the card. No change yet. End the turn. Saving can continue the conversation." });
		return reply(200, { names: result.names, ephemeral: result.ephemeral });
	}
}

export const TOOLS_HOST = "tools.internal";

// Reads the project's tools and proposes new ones. Everything in the container can reach this, so a proposal only
// ever runs on a machine of its own, and the person sees the script before the project's machines run it.
export class ToolsEgress extends WorkerEntrypoint<Env, { session: string; user: string }> {
	async fetch(request: Request) {
		const url = new URL(request.url);
		const { session: id, user } = this.ctx.props;
		if (!id || !user || !await canWork(this.env, user) || url.host !== TOOLS_HOST || url.protocol !== "http:") return new Response(null, { status: 404 });
		const session = this.env.SESSION.get(this.env.SESSION.idFromString(id));
		if (url.pathname === "/test" && request.method === "GET") return reply(200, await session.toolTest(user));
		if (url.pathname !== "/" || !["GET", "POST"].includes(request.method)) return new Response(null, { status: 404 });
		if (request.method === "GET") {
			const result = await session.projectTools(user);
			return reply("error" in result ? 409 : 200, result);
		}
		const tool = parseTool(await request.json().catch(() => null));
		if ("error" in tool) return reply(400, tool);
		const result = await session.proposeTool(user, tool);
		return reply("error" in result ? 409 : 202, result);
	}
}

export const SCHEDULES_HOST = "schedules.internal";
// A workflow has steps instead of a prompt, and says when it starts in "start".
const WORKFLOW_FIELDS = ["name", "start", "steps", "timezone", "model", "effort", "shared"];
// What the agent may set on a schedule. The project is the session's, and only the person switches one on or off.
const SCHEDULE_FIELDS = ["name", "prompt", "repeat", "timezone", "model", "effort", "shared"];

// Receives what a session's container sends to http://schedules.internal, where the agent reads its project's
// schedules and proposes new ones, changes and deletions. A proposal changes nothing by itself. It shows the person a
// card in the conversation, and takes effect when they say so, because anything running in the container can reach
// this handler, including a command steered by a page the agent read, and a schedule keeps using the person's
// plan and connections long after that session. An approved schedule can run now without another card, because
// it sends only the message the person approved, one run at a time, with no connection this session lacks.
export class SchedulesEgress extends WorkerEntrypoint<Env, { session?: string; user?: string }> {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const { session: sessionId, user } = this.ctx.props ?? {};
		if (!sessionId || !user) return reply(503, { error: "The schedules gateway lost track of this session. It works again after the container restarts." });
		if (!await canWork(this.env, user)) return new Response(null, { status: 403 });
		// Workflows are schedules with steps, and have the same routes under /workflows.
		const route = url.pathname.split("/").filter(Boolean), flows = route[0] === "workflows";
		const [id, action, extra] = flows ? route.slice(1) : route, kind = flows ? "workflow" : "schedule";
		const method = request.method;
		// What the current step of a run says about itself.
		if (flows && id === "-" && (action === "choose" || action === "result") && !extra && method === "POST") {
			const said = await request.text(), session = this.env.SESSION.get(this.env.SESSION.idFromString(sessionId));
			const result = said.length > 1000 ? { error: "Keep it short." } : action === "choose" ? await session.chooseStep(user, said) : await session.nameResult(user, said);
			return reply("error" in result ? 409 : 200, result);
		}
		if (url.hostname !== SCHEDULES_HOST || extra || (action && ((action !== "run" && action !== "delete") || method !== "POST")) || (method !== "GET" && method !== "POST")) return reply(404, { error: `See tiny ${kind}s --help.` });

		const session = this.env.SESSION.get(this.env.SESSION.idFromString(sessionId));
		const registry = this.env.REGISTRY.getByName(user);
		const [defaults, all, projects, known] = await Promise.all([session.scheduleDefaults(), registry.schedules(), registry.projects(), registry.timezone()]);
		if (!defaults) return reply(403, { error: "A reader can only read its assigned conversation." });
		const plans = plansFor(this.env, user);
		// A session reads and proposes only its own project's schedules, or the ones without a project.
		const projectId = defaults.scope ?? null;
		const timezone = known ?? "UTC";
		// Others direct a shared session, so it sees only what the project shares.
		const { id: self } = await session.threadBase();
		const open = !!self && await registry.sharedScope(self) !== undefined;
		const mine = all.filter((schedule) => {
			const settings = schedule.settings ?? schedule.proposal?.settings;
			return !!settings?.steps === flows && settings?.projectId === projectId && (!open || settings?.shared);
		});
		const existing = id ? mine.find((schedule) => schedule.id === id) : undefined;
		if (id && !existing) return reply(404, { error: `No ${kind} ${JSON.stringify(id)} in this project. Run tiny ${kind}s list.` });

		if (existing && action === "run") {
			if (!existing.settings) return reply(409, { error: `The user has not started this ${kind} yet. They can do that on its card.` });
			const { id: caller } = await session.threadBase();
			if (!caller) return reply(503, { error: "The schedules gateway does not know this session yet. It works from the session's next message." });
			const run = await registry.scheduleRunFrom(caller, existing.id);
			if ("error" in run) return reply(409, run);
			return reply(202, {
				id: existing.id, name: existing.settings.name, state: run.state,
				...(run.session ? { session: run.session } : {}),
				...(run.reason ? { reason: run.reason } : {}),
				...(existing.proposal ? { note: "This run uses the approved settings. What you proposed still waits for the user." } : {}),
			});
		}

		if (existing && action === "delete") {
			if (!existing.settings) return reply(409, { error: `The user has not started this ${kind}, so there is nothing to delete. They can dismiss it on its card.` });
			const { when, ...settings } = existing.settings;
			const proposed = await registry.schedulePropose(user, existing.id, settings, sessionId, true);
			if ("error" in proposed) return reply(409, proposed);
			const { name, model, effort, prompt } = settings;
			await session.recordSchedule({ shared: settings.shared ?? false, projectId, schedule: existing.id, proposal: proposed.proposal, change: true, remove: true, name, when: settings.steps ? starts(settings.repeat).text : when, prompt, model, effort });
			return reply(200, {
				id: existing.id, name,
				state: "waiting for the user to delete it",
				note: `Nothing is deleted yet, and the ${kind} keeps running. The user now sees this as a card in the conversation, and deletes the ${kind} or dismisses the card there. Deleting it also deletes its runs and their sessions, except the ones the user wrote in or kept.`,
			});
		}

		if (method === "GET" && existing) {
			const current = (existing.settings ?? existing.proposal?.settings)!;
			const runs = await registry.runsOf(existing.id, Number.MAX_SAFE_INTEGER, 10);
			return reply(200, {
				...view(existing),
				...(current.steps ? { steps: written(current.steps) } : { prompt: current.prompt }),
				model: current.model,
				effort: current.effort,
				"latest runs": runs.map((run) => ({ at: localLabel(run.at, current.timezone), state: run.waits ? `waiting: ${run.waits}` : run.state,
					...(run.title ? { for: run.title } : {}), ...(run.out ? { result: run.out } : {}),
					...(run.session ? { session: run.session } : {}),
					...(run.reason ? { reason: run.reason } : {}) })),
			});
		}
		if (method === "GET") {
			return reply(200, {
				project: projects.find((project) => project.id === projectId)?.name ?? null,
				timezone,
				now: localLabel(Date.now(), timezone),
				[`${kind}s`]: mine.map(view),
				models: modelChoices(plans),
				...(!known ? { note: `Timezone unknown. Ask for an IANA timezone before proposing a ${kind}.` } : {}),
			});
		}

		const text = await request.text();
		if (text.length > (flows ? 200_000 : 2 * MAX_PROMPT_CHARS)) return reply(413, { error: flows ? "These steps are too long. Put long scripts and instructions in the repository." : `A schedule's prompt holds up to ${MAX_PROMPT_CHARS} characters.` });
		let body: unknown;
		try {
			body = JSON.parse(text);
		} catch {
			body = undefined;
		}
		if (typeof body !== "object" || body === null || Array.isArray(body)) return reply(400, { error: `Pass one JSON object. See tiny ${kind}s --help.` });
		const fields = flows ? WORKFLOW_FIELDS : SCHEDULE_FIELDS, unknown = Object.keys(body).filter((key) => !fields.includes(key));
		if (unknown.length > 0) return reply(400, { error: `A ${kind} has no ${unknown.map((key) => JSON.stringify(key)).join(", ")}. Its fields are ${fields.join(", ")}.` });

		const { when: _when, ...base } = existing?.settings ?? existing?.proposal?.settings ?? { when: "", timezone, model: defaults.model, effort: defaults.effort };
		const approved = "steps" in base ? base.steps : undefined;
		if (flows && !approved && !("steps" in body)) return reply(400, { error: `A workflow needs "steps". See tiny workflows --help.` });
		const { start, ...given } = body as { start?: { event?: unknown; repo?: unknown } }, repo = projects.find((project) => project.id === projectId)?.repo;
		// The project's own repository, unless the agent names another.
		const repeat = start && (start.event !== undefined && start.repo === undefined && repo ? { ...start, repo } : start);
		const settings = parseSchedule({ ...base, ...given, ...(repeat !== undefined && { repeat }), projectId, on: existing?.settings?.on ?? true }, plans, undefined, approved);
		if ("error" in settings) return reply(400, settings);
		const proposed = await registry.schedulePropose(user, existing?.id ?? null, settings, sessionId);
		if ("error" in proposed) return reply(409, proposed);
		const proposal = proposed.schedule.proposal!;
		const change = Boolean(existing?.settings);
		const { name, model, effort } = settings, { prompt } = proposal.settings;
		await session.recordSchedule({ shared: settings.shared ?? false, projectId, schedule: proposed.schedule.id, proposal: proposal.id, change, name, when: proposal.settings.starts?.text ?? proposal.settings.when, prompt, model, effort,
			...(settings.steps && { steps: settings.steps, starts: proposal.settings.starts, marks: proposal.marks }) });
		const runs: number[] = [];
		for (let after = proposal.at; runs.length < 3;) {
			const next = nextAfter(settings.repeat, settings.timezone, after);
			if (next === null) break;
			runs.push(next);
			after = next;
		}
		return reply(existing ? 200 : 201, {
			id: proposed.schedule.id,
			state: change ? "waiting for the user to apply the change" : "waiting for the user to start it",
			name, model, effort,
			when: proposal.settings.when,
			timezone: settings.timezone,
			...(settings.steps && !runs.length ? { starts: proposal.settings.starts?.text } : { "first runs once started": runs.map((run) => localLabel(run, settings.timezone)) }),
			note: `Nothing ${change ? "changed" : "runs"} yet. The user now sees this as a card in the conversation, with ${flows ? "a map of its steps" : "its prompt"}, and ${change ? "applies" : "starts"} or dismisses it there.${"event" in settings.repeat ? " GitHub tells the harness when it happens, for which the user must be an admin of the repository. Only what people who can write to the repository do starts a run." : ""}`,
		});
	}
}

// A schedule as the agent reads it.
function view({ id, settings, proposal, next, elapsed }: ScheduleInfo) {
	const current = (settings ?? proposal?.settings)!;
	return {
		id,
		name: current.name,
		...(current.steps ? { start: current.repeat } : { repeat: current.repeat }),
		when: current.when,
		timezone: current.timezone,
		...(current.projectId && { shared: !!current.shared }),
		state: !settings ? "waiting for the user to start it" : elapsed ? "ended" : settings.on ? "on" : "off",
		...(settings && next !== null ? { next: localLabel(next, settings.timezone) } : {}),
		...(settings && proposal ? { change: `${proposal.remove ? "the deletion" : "a change"} you proposed waits for the user` } : {}),
	};
}

export const ARTIFACTS_HOST = "artifacts.internal";

// Receives what a session's container sends to http://artifacts.internal, where the agent publishes pages, reads back
// their source and lists the ones it can reach. Who else can open one is the person's choice, so nothing here changes
// that: the agent is only told, because its next version reaches the same people at once.
export class ArtifactsEgress extends WorkerEntrypoint<Env, { session?: string; user?: string }> {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url), { method } = request;
		const { session: sessionId, user } = this.ctx.props ?? {};
		if (!sessionId || !user) return reply(503, { error: "The artifacts gateway lost track of this session. It works again after the container restarts." });
		if (!await canWork(this.env, user)) return new Response(null, { status: 403 });
		const [id, extra] = url.pathname.split("/").filter(Boolean);
		if (url.hostname !== ARTIFACTS_HOST || extra || (method !== "GET" && method !== "POST")) return reply(404, { error: "See tiny artifacts --help." });
		const session = this.env.SESSION.get(this.env.SESSION.idFromString(sessionId));
		const registry = this.env.REGISTRY.getByName(user);
		const { id: caller, setup } = await session.threadBase();
		if (setup?.reader) return reply(403, { error: "A reader can only read its assigned conversation." });
		if (!caller) return reply(503, { error: "The artifacts gateway does not know this session yet. It works from the session's next message." });

		if (method === "GET") {
			const found = await registry.artifactPeers(user, caller, id);
			if (!id) {
				return reply(200, { artifacts: found.slice(0, 100).map(artifact => ({
					id: artifact.id, title: artifact.title, version: artifact.version, updated: new Date(artifact.updatedAt).toISOString(),
					"open to": audience(artifact), ...(artifact.owner && { owner: artifact.owner.name }), "can update": artifact.mine,
				})) });
			}
			const [artifact] = found;
			const holder = artifact && this.env.REGISTRY.getByName(artifact.owner?.id ?? user);
			const content = await holder?.artifactContent(id, artifact.version, artifact.owner && artifact.projectId ? [artifact.projectId] : undefined);
			const page = content && await this.env.ARTIFACT.getByName(id).read(content, "page");
			if (!page) return reply(404, { error: "No artifact this session can read has that ID. Run tiny artifacts list." });
			return new Response(page, { headers: { "content-type": "application/octet-stream", "cache-control": "no-store" } });
		}

		// The body is the page followed by its picture, and `page` is where one ends.
		const length = Number(request.headers.get("content-length") ?? -1), size = Number(url.searchParams.get("page"));
		if (!Number.isSafeInteger(size) || size < 1 || length <= size) return reply(400, { error: "See tiny artifacts --help." });
		if (size > MAX_PAGE) return reply(413, { error: `A page holds up to ${MAX_PAGE >> 20} MiB with everything in it. Scale down or compress its pictures.` });
		if (length - size > MAX_PREVIEW) return reply(413, { error: "The preview is too large." });
		const given = url.searchParams.get("title"), title = given === null ? null : artifactTitle(given);
		if (given !== null && !title) return reply(400, { error: `A title is one line of up to ${TITLE_LENGTH} characters.` });
		const bytes = await request.arrayBuffer();
		const page = bytes.slice(0, size), preview = bytes.slice(size);
		if (bytes.byteLength !== length || new Uint8Array(preview, 0, Math.min(3, preview.byteLength)).join() !== "255,216,255") return reply(400, { error: "See tiny artifacts --help." });
		try {
			new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(page);
		} catch {
			return reply(400, { error: "Save the page as UTF-8." });
		}
		const reserved = await registry.artifactReserve(caller, id ?? null, title);
		if ("error" in reserved) return reply(409, reserved);
		const store = this.env.ARTIFACT.getByName(reserved.id);
		await store.save(user, reserved.content, { page, preview });
		const saved = await registry.artifactCommit(caller, reserved.id, reserved.content, title);
		if ("error" in saved) {
			await store.drop([reserved.content]);
			return reply(409, saved);
		}
		if (saved.dropped.length) await store.drop(saved.dropped);
		const { artifact, origin } = saved;
		await session.recordArtifact({ artifact: artifact.id, version: artifact.version, title: artifact.title });
		return reply(id ? 200 : 201, {
			id: artifact.id, title: artifact.title, version: artifact.version, link: `${origin ?? ""}/a/${artifact.id}`, "open to": audience(artifact),
			note: "The user sees this version as a card with its preview in the conversation. The link always opens the latest version."
				+ (artifact.link ? " It has a public link, so anyone with that link can already see this version. Tell the user." : ""),
		});
	}
}

const audience = ({ link, shared, withSession }: { link: string | null; shared: boolean; withSession: boolean }) =>
	link ? "anyone with its public link" : shared || withSession ? "the project's members" : "the user only";

export const THREADS_HOST = "threads.internal";
const WAIT_STEP_MS = 2000;

// The agent sees whose session it is by name.
const shown = <T extends { owner?: { name: string } }>({ owner, ...peer }: T) => ({ ...peer, ...(owner && { owner: owner.name }) });

async function otherSessions(env: Env, user: string, session: DurableObjectStub<Session>, base: ReturnType<Session["threadBase"]>, request: Request, url: URL) {
	const [, id, action, extra] = url.pathname.split("/").filter(Boolean);
	const get = request.method === "GET";
	if (extra || !(get && (!action || action === "history") || request.method === "POST" && (action === "ask" || action === "message"))) {
		return reply(404, { error: "See tiny sessions --help." });
	}
	const caller = base.id!;
	const unavailable = () => reply(404, { error: "No session you can read has that ID." });
	const registry = env.REGISTRY.getByName(user);
	const cursor = url.searchParams.get("cursor");
	if (!id) {
		const q = url.searchParams.get("q")?.trim() ?? "";
		if (q.length > 200) return reply(400, { error: "Use up to 200 search characters." });
		if (cursor && !/^\d{1,15}:[\da-f-]{36}$/.test(cursor)) return reply(400, { error: "Use --cursor with the next token from the previous search." });
		const before = cursor ? cursor.split(":") : undefined;
		const page = await registry.peers(user, caller, undefined, before ? { at: Number(before[0]), id: before[1] } : undefined);
		const more = page.length > 20;
		if (more) page.pop();
		const last = page.at(-1);
		const terms = q ? q.toLowerCase().split(/\s+/) : [];
		const sessions = (await Promise.all(page.map(async peer => {
			const preview = await env.SESSION.getByName(peer.id).conversationPreview(peer.owner?.id ?? user, terms);
			if (!preview || (!preview.match && !terms.every(term => peer.title.toLowerCase().includes(term)))) return;
			return { ...shown(peer), ...preview };
		}))).filter(Boolean);
		return reply(200, { sessions, next: more && last ? `${last.updatedAt}:${last.id}` : undefined });
	}
	const [peer] = await registry.peers(user, caller, id);
	if (!peer) return unavailable();
	const owner = peer.owner?.id ?? user;
	const target = env.SESSION.getByName(id);
	if (action === "history") {
		if (cursor && !/^\d{1,15}:\d{1,7}$/.test(cursor)) return reply(400, { error: "Use --cursor with the next token from the previous page." });
		const [seq, offset] = (cursor || "0:0").split(":").map(Number);
		const page = await target.conversationHistory(owner, seq, offset);
		if (!page) return unavailable();
		return reply(200, { ...shown(peer), messages: page.messages, next: page.next });
	}
	if (!get) {
		if (base.thread || !base.active) return reply(403, { error: "Only an active parent can start a reader or message another session. Use tiny sessions history ID to read it." });
		const prompt = (await request.text()).trim();
		if (!prompt || prompt.length > 4000) return reply(400, { error: "Send 1 to 4,000 characters as plain text." });
		if (action === "message") {
			const sent = await registry.messagePeer(user, caller, id, prompt);
			if ("error" in sent) return reply(409, sent);
			if (!sent.duplicate) await session.recordThread({ thread: id, name: peer.title || id, again: true });
			const status = await target.peerReply(user, sent.receipt);
			return reply(202, { id, ...status, receipt: sent.receipt });
		}
		const { model, effort } = base.preferences;
		if (!model || !effort || !await target.conversationPreview(owner)) return unavailable();
		const name = fallbackTitle(`Read: ${peer.title || prompt}`);
		const setup = { scope: base.setup?.scope, reader: id, repo: "", branch: "main", accountCheckout: false, connections: [] };
		const started = await registry.threadStart(user, caller, { name, prompt, model, effort }, setup, { on: [] });
		if ("error" in started) return reply(409, started);
		const reader = started.thread.id;
		await session.recordThread({ thread: reader, name, again: false });
		return reply(201, { id: reader, state: started.failed ? "failed" : "running" });
	}
	const receipt = url.searchParams.get("receipt");
	if (receipt !== null) {
		if (!/^[\w-]{43}$/.test(receipt)) return reply(400, { error: "Use the receipt from tiny sessions message." });
		const until = Date.now() + waitSeconds(url.searchParams.get("wait")) * 1000;
		for (;;) {
			const status = await target.peerReply(user, receipt);
			if (!status) return unavailable();
			if (Date.now() >= until || status.state !== "running") return reply(200, { id, ...status });
			await scheduler.wait(Math.min(WAIT_STEP_MS, Math.max(0, until - Date.now())));
			if (!(await registry.peers(user, caller, id)).length) return unavailable();
		}
	}
	const turn = url.searchParams.has("turn") ? Number(url.searchParams.get("turn")) : undefined;
	if (turn !== undefined && (!Number.isSafeInteger(turn) || turn < 1)) return reply(400, { error: "Turn numbers start at 1." });
	const conversation = await target.conversation(owner, turn);
	return conversation ? reply(200, { ...shown(peer), ...conversation }) : reply(404, { error: "No such turn." });
}

// Receives what a session's container sends to http://threads.internal, where the agent starts threads, waits
// for them, and reads what they replied. A thread is a new session of the same account, with the repository,
// branch, and connections of the session that started it, so it reaches nothing that session could not. It
// starts at once, without a card to approve, because the person sees it start and it is over when its turn is:
// unlike a schedule, it does nothing later. A session starts as many as its agent asks for, and a thread
// starts none, so threads stay one level deep.
export class ThreadsEgress extends WorkerEntrypoint<Env, { session?: string; user?: string }> {
	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const { session: sessionId, user } = this.ctx.props ?? {};
		if (!sessionId || !user) return reply(503, { error: "The threads gateway lost track of this session. It works again after the container restarts." });
		if (!await canWork(this.env, user)) return new Response(null, { status: 403 });
		const [id, extra, tail] = url.pathname.split("/").filter(Boolean);
		const method = request.method;
		const archiveThread = extra === "archive" && method === "POST" && /^[a-f0-9-]{36}$/.test(id);
		const allowed = extra
			? archiveThread || (extra === "file" && (method === "GET" || method === "PUT"))
			: method === "GET" || method === "POST" || (method === "DELETE" && id);
		if (url.hostname !== THREADS_HOST || (id !== "sessions" && (tail || !allowed))) return reply(404, { error: "See tiny threads --help." });

		const session = this.env.SESSION.get(this.env.SESSION.idFromString(sessionId));
		const registry = this.env.REGISTRY.getByName(user);
		const base = await session.threadBase();
		const parent = base.id;
		if (!parent) return reply(503, { error: "The threads gateway does not know this session yet. It works from the session's next message." });
		if (base.setup?.reader && !(id === "sessions" && extra === base.setup.reader && tail === "history" && method === "GET")) return reply(403, { error: "A reader can only read its assigned conversation." });
		if (id === "sessions") return otherSessions(this.env, user, session, base, request, url);
		if (method === "POST" && id === "archive") {
			const result = await session.archiveAfterTurn();
			return reply("error" in result ? 409 : 202, result);
		}
		// Before the check for a thread below: its own jobs are no business of its parent's.
		if (method === "POST" && id === "wake-job") {
			const { job } = ((await request.json().catch(() => null)) ?? {}) as { job?: unknown };
			if (typeof job !== "string" || !/^[0-9a-f]{12}$/.test(job)) return reply(400, { error: "Expected a job ID." });
			if (!await session.watchJob(job)) return reply(409, { error: "Only an active turn can wait." });
			return reply(200, { waiting: true, job, note: "End your turn with a progress update. The harness resumes this conversation once when the job ends." });
		}
		if (extra === "file") {
			if (method === "PUT") {
				const length = Number(request.headers.get("content-length") ?? -1);
				if (!(length >= 0 && length <= 1_048_576)) return reply(413, { error: "Upload a file up to 1 MiB with tiny threads put." });
				const bytes = await request.arrayBuffer();
				if (await registry.threadFile(parent, id, bytes)) return reply(200, { bytes: bytes.byteLength });
			} else {
				const data = await registry.threadFile(parent, id);
				if (data instanceof ArrayBuffer) return new Response(data, { headers: { "content-type": "application/octet-stream", "cache-control": "no-store" } });
			}
			return reply(404, { error: "No such thread or file." });
		}
		if (base.thread) {
			if (method === "GET" && !id) return reply(200, { note: "Use tiny threads note, put or get-file to contact the parent." });
			if (method !== "POST" || id !== "parent") return reply(403, { error: "A thread can contact only its parent." });
			const note = (await request.text()).trim();
			if (!note || note.length > 4000) return reply(400, { error: "Send a note of 1 to 4,000 characters." });
			const result = await registry.tellParent(parent, note);
			return reply("error" in result ? 409 : 202, result);
		}

		if (archiveThread) {
			const result = await registry.threadArchive(parent, id);
			if (!result) return reply(404, { error: "No such thread. Run tiny threads list." });
			return reply("error" in result ? 409 : 200, result);
		}

		// Waits until none of `ids` runs, and returns this session's threads as they are then.
		const settled = async (ids: (id: string) => boolean) => {
			const until = Date.now() + waitSeconds(url.searchParams.get("wait")) * 1000;
			for (;;) {
				const threads = await registry.threads(parent);
				if (Date.now() >= until || !threads.some((thread) => thread.running && ids(thread.id))) return threads;
				await scheduler.wait(Math.min(WAIT_STEP_MS, Math.max(0, until - Date.now())));
			}
		};

		if (method === "GET" && id) {
			const turn = url.searchParams.has("turn") ? Number(url.searchParams.get("turn")) : undefined;
			if (turn !== undefined && (!Number.isSafeInteger(turn) || turn < 1)) return reply(400, { error: "Turn numbers start at 1." });
			const thread = (await settled((other) => other === id && !turn)).find((other) => other.id === id);
			if (!thread) return reply(404, { error: `This session has no thread ${JSON.stringify(id)}. Run tiny threads list.` });
			return reply(200, { id, name: thread.title, deleteAt: thread.deleteAt, ...await this.env.SESSION.getByName(id).reply(turn) });
		}
		if (method === "GET") {
			const threads = await settled(() => true);
			return reply(200, {
				threads: threads.map(({ id, title, deleteAt, running }) => ({
					id, name: title, deleteAt, state: deleteAt ? "archived" : running ? "running" : "not running",
				})),
				models: threadChoices(base.preferences.model),
			});
		}

		if (method === "DELETE") {
			const thread = (await registry.threads(parent)).find((other) => other.id === id);
			if (!thread) return reply(404, { error: `This session has no thread ${JSON.stringify(id)}. Run tiny threads list.` });
			const deleted = await registry.threadDelete(parent, id);
			if ("error" in deleted) return reply(409, deleted);
			await session.recordThread({ thread: id, name: thread.title, again: false, deleted: true });
			return reply(200, { id, name: thread.title, state: "deleted" });
		}

		const text = await request.text();
		// A batch can hold any number of threads. parseThread checks the length of each prompt.
		if (id !== "batch" && text.length > 2 * MAX_THREAD_PROMPT_CHARS) return reply(413, { error: `A thread's prompt holds up to ${MAX_THREAD_PROMPT_CHARS} characters.` });
		let body: unknown;
		try {
			body = JSON.parse(text);
		} catch {
			body = undefined;
		}
		if (id === "wake") {
			const mode = (body as { mode?: unknown } | null)?.mode;
			if (mode !== "all" && mode !== "next") return reply(400, { error: "Choose mode all or next." });
			const ids = (await registry.threads(parent)).filter((t) => t.running).map((t) => t.id);
			if (!ids.length) return reply(200, { waiting: false, note: "No threads still running. Read their replies now." });
			if (!await session.watchThreads({ ids, mode })) return reply(409, { error: "Only an active parent turn can wait." });
			return reply(200, { waiting: true, mode, ids, note: "The harness resumes this session once after your progress update." });
		}
		const start = async (thread: NewThread) => {
			const started = await registry.threadStart(user, parent, thread, base.setup, base.connections);
			if ("error" in started) return started;
			const id = started.thread.id;
			await session.recordThread({ thread: id, name: thread.name, again: false });
			return { id, name: thread.name, state: started.failed ? "failed" : "running" };
		};
		if (id === "batch") {
			if (!Array.isArray(body) || body.length < 1) return reply(400, { error: "Send an array of one or more threads." });
			const threads: NewThread[] = [];
			for (const item of body) {
				const thread = parseThread(item, base.preferences);
				if ("error" in thread) return reply(400, { error: `Thread ${threads.length + 1}: ${thread.error} Nothing started.` });
				threads.push(thread);
			}
			const results = await Promise.allSettled(threads.map(start));
			return reply(200, { threads: results.map((r) => r.status === "fulfilled" ? r.value : { error: "Launch uncertain. List threads before retrying." }) });
		}
		if (id) {
			const thread = (await registry.threads(parent)).find((other) => other.id === id);
			if (!thread) return reply(404, { error: `This session has no thread ${JSON.stringify(id)}. Run tiny threads list.` });
			const message = parseThreadMessage(body, { model: thread.model, effort: thread.effort });
			if ("error" in message) return reply(400, message);
			const sent = await registry.threadSend(user, parent, id, message);
			if ("error" in sent) return reply(409, sent);
			await session.recordThread({ thread: id, name: thread.title, again: true });
			return reply(200, { id, name: thread.title, state: sent.failed ? "failed" : "running", delivery: sent.delivery });
		}
		const thread = parseThread(body, base.preferences);
		if ("error" in thread) return reply(400, thread);
		const result = await start(thread);
		return reply("error" in result ? 409 : 201, result);
	}
}

type Connection = { url: string; headers: Record<string, string>; auth?: AuthProvider };

// True when the server answered 401: there is no sign-in, or it has ended and could not be renewed.
const refusedSignIn = (error: unknown) => UnauthorizedError.isInstance(error) || (SdkHttpError.isInstance(error) && error.status === 401);

// One connection per request. The client first tries the protocol of 2026-07-28, which has no handshake,
// and falls back to the older handshake when the server does not speak it.
async function withClient<T>(server: Connection, use: (client: Client) => Promise<T>): Promise<T> {
	const client = new Client({ name: "tiny-harness", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
	// The credential is sent only to the stored URL: a redirect is returned as it is, which the client treats as a failure.
	// An OAuth token, when the owner signed in, takes the place of a stored Authorization header.
	const transport = new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers, redirect: "manual" }, ...(server.auth ? { authProvider: server.auth } : {}) });
	await client.connect(transport);
	try {
		return await use(client);
	} finally {
		await client.close().catch(() => undefined);
	}
}

// Every answer to the container passes through here, so every answer has the server's secrets removed.
function reply(status: number, body: unknown, secrets: Record<string, string> = {}): Response {
	return new Response(redact(JSON.stringify(body, null, 1), secrets) + "\n", { status, headers: { "content-type": "application/json" } });
}
