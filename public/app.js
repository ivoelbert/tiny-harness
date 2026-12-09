// The page: sign in with the key, list sessions, show one session's events as they arrive, and send messages.
// Everything shown comes from the session's event log, so a reload or a second device shows the same thing.
import { render } from "./markdown.js";

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
};

let key = localStorage.getItem("key") ?? "";
let sessions = [];
let servers = [];
// The open session: its ID, the last stored event shown, and the request that carries its event stream.
let current = { id: null, lastSeq: 0, stream: null, running: false, mcp: [] };
// Tool calls waiting for their result, by tool_use ID.
const pendingTools = new Map();
let liveText = "";
let liveKind = "";
// True from pressing Send until the Worker has answered, so an older "nothing is running" does not hide the Stop button.
let sending = false;

// ---- Talking to the Worker ----

async function api(method, path, body) {
	const response = await fetch(`/api${path}`, {
		method,
		headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (response.status === 401) {
		signOut("That key was not accepted.");
		throw new Error("Unauthorized");
	}
	const data = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(data.error ?? `The request failed (${response.status}).`);
	return data;
}

// Reads the session's server-sent events with fetch, because EventSource cannot send the key in a header.
// When the connection ends it opens a new one after the last stored event it received.
async function follow(session) {
	let delay = 500;
	while (current === session) {
		const abort = new AbortController();
		session.stream = abort;
		try {
			const response = await fetch(`/api/sessions/${session.id}/stream?after=${session.lastSeq}`, { headers: { authorization: `Bearer ${key}` }, signal: abort.signal });
			if (response.status === 401) return signOut("That key was not accepted.");
			if (response.status === 404) return openSession(null);
			if (!response.ok) throw new Error(String(response.status));
			delay = 500;
			const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
			let buffer = "";
			for (;;) {
				const { value, done } = await reader.read();
				if (done) break;
				buffer += value;
				const frames = buffer.split("\n\n");
				buffer = frames.pop();
				for (const frame of frames) {
					if (current !== session) return;
					const id = /^id: (\d+)$/m.exec(frame)?.[1];
					const data = /^data: (.*)$/m.exec(frame)?.[1];
					if (data === undefined) continue;
					if (id) session.lastSeq = Number(id);
					show(JSON.parse(data));
				}
			}
		} catch (error) {
			if (abort.signal.aborted) return;
		}
		await new Promise((resolve) => setTimeout(resolve, delay));
		delay = Math.min(delay * 2, 8000);
	}
}

// ---- Sign in ----

function signOut(message = "") {
	localStorage.removeItem("key");
	key = "";
	current.stream?.abort();
	current = { id: null, lastSeq: 0, stream: null, running: false, mcp: [] };
	$("app").hidden = true;
	$("signin").hidden = false;
	$("signin-error").textContent = message;
	$("key").focus();
}

$("signin").addEventListener("submit", async (event) => {
	event.preventDefault();
	key = $("key").value.trim();
	$("key").value = "";
	await start();
});
$("signout").addEventListener("click", () => signOut());

async function start() {
	if (!key) return signOut();
	try {
		[sessions, servers] = await Promise.all([api("GET", "/sessions"), api("GET", "/mcp")]);
	} catch {
		return;
	}
	localStorage.setItem("key", key);
	$("signin").hidden = true;
	$("app").hidden = false;
	renderSessions();
	await openSession(sessions.some((session) => session.id === location.hash.slice(1)) ? location.hash.slice(1) : null);
	// Coming back from a provider's sign-in page: show the result where the sign-in started.
	const notice = sessionStorage.getItem("mcpNotice");
	if (notice) {
		sessionStorage.removeItem("mcpNotice");
		renderServers();
		$("mcp-notice").textContent = notice;
		$("mcp").showModal();
	}
}

// A link to a session that is followed while the page is open changes only the part of the address after "#".
window.addEventListener("hashchange", () => {
	const id = location.hash.slice(1);
	if (!$("app").hidden && id !== (current.id ?? "") && sessions.some((session) => session.id === id)) void openSession(id);
});

// ---- Sessions ----

function renderSessions() {
	$("sessions").replaceChildren(
		...sessions.map((session) => {
			const button = el("button", "session", session.title || "New session");
			button.type = "button";
			button.setAttribute("aria-current", String(session.id === current.id));
			button.append(el("small", "", new Date(session.updatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })));
			button.addEventListener("click", () => openSession(session.id));
			return button;
		}),
	);
}

async function openSession(id) {
	current.stream?.abort();
	const session = (current = { id, lastSeq: 0, stream: null, running: false, mcp: [] });
	pendingTools.clear();
	$("transcript").replaceChildren();
	setLive("", "");
	$("app").classList.remove("menu-open");
	history.replaceState(null, "", id ? `#${id}` : location.pathname);
	$("title").textContent = sessions.find((candidate) => candidate.id === id)?.title || "New session";
	$("delete").hidden = !id;
	if (!id) $("transcript").append(el("p", "empty", "Send a message to start a session. Each session gets its own Linux container."));
	setRunning(false);
	renderSessions();
	renderSessionMcp();
	$("input").focus();
	if (!id) return;
	try {
		const view = await api("GET", `/sessions/${id}`);
		if (current !== session) return;
		session.mcp = view.mcp ?? [];
		renderSessionMcp();
	} catch {}
	void follow(session);
}

$("new").addEventListener("click", () => openSession(null));
$("menu").addEventListener("click", () => $("app").classList.toggle("menu-open"));
$("delete").addEventListener("click", async () => {
	if (!current.id || !confirm("Delete this session, its container, and its files?")) return;
	const id = current.id;
	await api("DELETE", `/sessions/${id}`);
	sessions = sessions.filter((session) => session.id !== id);
	await openSession(null);
});

// ---- Composer ----

const input = $("input");
for (const name of ["model", "effort"]) {
	$(name).value = localStorage.getItem(name) ?? $(name).value;
	$(name).addEventListener("change", () => localStorage.setItem(name, $(name).value));
}
input.addEventListener("input", () => {
	input.style.height = "auto";
	input.style.height = `${input.scrollHeight + 2}px`;
});
input.addEventListener("keydown", (event) => {
	if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
		event.preventDefault();
		$("composer").requestSubmit();
	}
});

$("composer").addEventListener("submit", async (event) => {
	event.preventDefault();
	const text = input.value;
	if (!text.trim() || current.running) return;
	sending = true;
	setRunning(true, "Starting");
	try {
		if (!current.id) {
			const session = await api("POST", "/sessions");
			sessions.unshift(session);
			await openSession(session.id);
			setRunning(true, "Starting the container");
		}
		const sent = await api("POST", `/sessions/${current.id}/messages`, { text, model: $("model").value, effort: $("effort").value });
		if (!sent.accepted) throw new Error(sent.reason);
		input.value = "";
		input.dispatchEvent(new Event("input"));
		const session = sessions.find((candidate) => candidate.id === current.id);
		if (session && !session.title) session.title = text.trim().replace(/\s+/g, " ").slice(0, 80);
		if (session) session.updatedAt = Date.now();
		sessions.sort((a, b) => b.updatedAt - a.updatedAt);
		$("title").textContent = session?.title ?? "";
		renderSessions();
	} catch (error) {
		setRunning(false);
		$("status").textContent = error.message;
	} finally {
		sending = false;
	}
});

$("stop").addEventListener("click", async () => {
	$("stop").disabled = true;
	$("status").textContent = "Stopping";
	await api("POST", `/sessions/${current.id}/stop`).catch(() => {});
});

function setRunning(running, label = "Working") {
	current.running = running;
	$("send").hidden = running;
	$("stop").hidden = !running;
	$("stop").disabled = false;
	$("status").textContent = running ? label : "";
	$("status").classList.toggle("working", running);
}

// ---- Showing events ----

const scroller = $("scroll");
// Keeps the newest output in view unless the reader has scrolled up.
function append(parent, ...nodes) {
	const pinned = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
	parent.append(...nodes);
	if (pinned) scroller.scrollTop = scroller.scrollHeight;
}

function note(text, className = "") {
	append($("transcript"), el("p", `note ${className}`, text));
}

function setLive(kind, text) {
	liveKind = kind;
	liveText = text;
	const live = $("live");
	if (kind === "text") render(live, text);
	else live.replaceChildren();
	if (kind && current.running) $("status").textContent = { text: "Writing", thinking: "Thinking", tool_use: "Writing a command" }[kind] ?? "Working";
	if (kind === "text") scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight < scroller.scrollTop + 200 ? scroller.scrollHeight : scroller.scrollTop;
}

const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((block) => block.text ?? `[${block.type}]`).join("\n"));

function showAssistantBlock(block) {
	if (block.type === "text" && block.text.trim()) {
		const message = el("div", "assistant");
		render(message, block.text);
		append($("transcript"), message);
	} else if (block.type === "thinking" && block.thinking?.trim()) {
		const details = el("details", "thinking");
		details.append(el("summary", "", "Thought"), el("div", "", block.thinking));
		append($("transcript"), details);
	} else if (block.type === "tool_use") {
		const tool = el("div", "tool");
		const command = block.input?.command;
		if (block.input?.description) tool.append(el("div", "label", block.input.description + (block.input.run_in_background ? " (in the background)" : "")));
		tool.append(el("pre", command === undefined ? "" : "command", command ?? `${block.name} ${JSON.stringify(block.input)}`));
		pendingTools.set(block.id, tool);
		append($("transcript"), tool);
	}
}

// A picture a command returned to the agent. Only the formats Claude Code produces are drawn, as data in the page.
const PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const isPicture = (part) =>
	part?.type === "image" && part.source?.type === "base64" && PICTURE_TYPES.includes(part.source.media_type) && typeof part.source.data === "string" && /^[A-Za-z0-9+/]+=*$/.test(part.source.data);

function showToolResult(block) {
	const tool = pendingTools.get(block.tool_use_id);
	if (!tool) return;
	pendingTools.delete(block.tool_use_id);
	const parts = Array.isArray(block.content) ? block.content : [];
	const pictures = parts.filter(isPicture);
	const output = (typeof block.content === "string" ? block.content : textOf(parts.filter((part) => !pictures.includes(part)))).replace(/\n+$/, "");
	const lines = output === "" ? 0 : output.split("\n").length;
	const sizes = [
		...(pictures.length > 0 ? [`${pictures.length} ${pictures.length === 1 ? "picture" : "pictures"}`] : []),
		...(lines > 0 ? [`${lines} ${lines === 1 ? "line" : "lines"}`] : []),
	];
	const details = el("details");
	details.open = pictures.length > 0 || (lines > 0 && lines <= 12);
	details.append(el("summary", "", `${block.is_error ? "Failed" : "Output"}: ${sizes.join(", ") || "none"}`));
	for (const picture of pictures) {
		const image = el("img");
		image.alt = "Picture the agent received from this command";
		image.src = `data:${picture.source.media_type};base64,${picture.source.data}`;
		details.append(image);
	}
	if (lines > 0) details.append(el("pre", "", output));
	if (block.is_error) tool.classList.add("failed");
	append(tool, details);
}

const WINDOW_NAMES = { five_hour: "5 h", seven_day: "7 d", seven_day_opus: "7 d Opus", seven_day_sonnet: "7 d Sonnet" };
function showUsage(info) {
	const windows = Object.entries(info?.unifiedWindows ?? {}).filter(([, window]) => typeof window.utilization === "number");
	if (windows.length === 0) return;
	$("usage").textContent = "Plan used: " + windows.map(([name, window]) => `${WINDOW_NAMES[name] ?? name} ${Math.round(window.utilization * 100)}%`).join(" · ");
}

function show(event) {
	switch (event.type) {
		case "harness.user":
			$("transcript").querySelector(".empty")?.remove();
			append($("transcript"), el("div", "user", event.text));
			scroller.scrollTop = scroller.scrollHeight;
			// A turn runs from the user's message to its turn_end event.
			setRunning(true);
			break;
		case "assistant":
			setLive("", "");
			for (const block of event.message?.content ?? []) showAssistantBlock(block);
			if (current.running) $("status").textContent = "Working";
			break;
		case "user":
			for (const block of Array.isArray(event.message?.content) ? event.message.content : []) if (block.type === "tool_result") showToolResult(block);
			break;
		case "stream_event": {
			const inner = event.event ?? {};
			if (inner.type === "content_block_start") setLive(inner.content_block?.type ?? "", "");
			else if (inner.type === "content_block_delta" && inner.delta?.type === "text_delta") setLive("text", liveText + inner.delta.text);
			break;
		}
		case "rate_limit_event":
			showUsage(event.rate_limit_info);
			break;
		case "system":
			if (event.subtype === "compact_boundary") note("The conversation grew long, so Claude Code summarized the earlier part of it.");
			else if (event.subtype === "status" && event.status === "compacting" && current.running) $("status").textContent = "Summarizing the conversation so far";
			break;
		case "result":
			if (event.is_error && event.result) note(String(event.result), "problem");
			break;
		case "harness.mcp":
			note(`MCP ${event.server} · ${event.tool} · ${event.ok ? "ok" : "failed"} · ${event.ms} ms`, "mcp");
			break;
		case "harness.notice":
			note(event.message);
			break;
		case "harness.turn_end":
			setLive("", "");
			setRunning(false);
			if (event.stopped) note("Stopped.");
			else if (event.error) note(event.error, "problem");
			else if (event.exitCode !== 0) note(`The turn ended with exit code ${event.exitCode}.`, "problem");
			break;
		case "harness.caught_up":
			if (!sending) setRunning(event.running);
			break;
	}
}

// ---- MCP servers ----

function renderSessionMcp() {
	$("session-mcp").replaceChildren(
		// A built-in server appears here once it is connected.
		...(current.id ? servers.filter((server) => !server.builtin || server.oauth.signedIn) : []).map((server) => {
			const title = server.builtin?.title ?? server.name;
			const label = el("label");
			label.title = `Let the agent in this session use the MCP server ${title}`;
			const box = el("input");
			box.type = "checkbox";
			box.checked = current.mcp.includes(server.name);
			box.addEventListener("change", async () => {
				const names = box.checked ? [...current.mcp, server.name] : current.mcp.filter((name) => name !== server.name);
				try {
					current.mcp = (await api("PUT", `/sessions/${current.id}/mcp`, { servers: names })).mcp;
				} catch {
					box.checked = !box.checked;
				}
			});
			label.append(box, title);
			return label;
		}),
	);
}

// A button that starts a sign-in at the server's provider, or forgets the sign-in.
function signButton(server, labels) {
	const signedIn = server.oauth.signedIn;
	const button = el("button", signedIn || !labels.primary ? "quiet" : "", signedIn ? labels.out : labels.in);
	button.type = "button";
	button.addEventListener("click", async () => {
		$("mcp-error").textContent = "";
		$("mcp-notice").textContent = "";
		button.disabled = true;
		try {
			if (signedIn) {
				await api("POST", `/mcp/${server.name}/signout`);
				await loadServers();
			} else {
				// The Worker answers with the provider's sign-in page. The provider sends the browser back to /oauth/callback.
				const { url } = await api("POST", `/mcp/${server.name}/signin`);
				if (new URL(url).protocol === "https:") location.assign(url);
			}
		} catch (error) {
			button.disabled = false;
			$("mcp-error").textContent = error.message;
		}
	});
	return button;
}

function renderServers() {
	$("mcp-list").replaceChildren(
		...servers.map((server) => {
			const item = el("li");
			const text = el("div");
			const signedIn = server.oauth.signedIn;
			if (server.builtin) {
				// A built-in server: one button, and nothing to fill in.
				const { title, ready } = server.builtin;
				item.className = "builtin";
				text.append(el("strong", "", title));
				if (signedIn) text.append(el("small", "", "Connected"));
				else if (ready) text.append(el("small", "", "Not connected"));
				else text.append(el("small", "wrap", `Not available yet. Whoever runs this tiny-harness sets ${title} up once, in a terminal: npm run oauth-app ${server.name}`));
				const connect = signButton(server, { in: "Connect", out: "Disconnect", primary: true });
				connect.disabled = !signedIn && !ready;
				item.append(text, connect);
				return item;
			}
			text.append(el("strong", "", server.name), el("small", "", server.url));
			const facts = [
				signedIn ? `Signed in through ${hostOf(server.oauth.issuer)}` : server.headerNames.length ? `Credential in ${server.headerNames.join(", ")}` : "Not signed in",
				server.tools ? `Tools: ${server.tools.join(", ")}` : "All tools",
			];
			text.append(el("small", "", facts.join(" · ")));
			const remove = el("button", "quiet", "Remove");
			remove.type = "button";
			remove.addEventListener("click", async () => {
				if (!confirm(`Remove ${server.name} and its stored credential?`)) return;
				await api("DELETE", `/mcp/${server.name}`);
				await loadServers();
			});
			item.append(text, signButton(server, { in: "Sign in", out: "Sign out", primary: false }), remove);
			return item;
		}),
	);
}

const hostOf = (address) => {
	try {
		return new URL(address).host;
	} catch {
		return "the provider";
	}
};

async function loadServers() {
	servers = await api("GET", "/mcp");
	renderServers();
	renderSessionMcp();
}

$("open-mcp").addEventListener("click", () => {
	renderServers();
	$("mcp-error").textContent = "";
	$("mcp-notice").textContent = "";
	$("mcp").showModal();
});
$("close-mcp").addEventListener("click", () => $("mcp").close());
$("mcp-form").addEventListener("submit", async (event) => {
	event.preventDefault();
	const form = new FormData(event.target);
	const tools = String(form.get("tools")).split(",").map((tool) => tool.trim()).filter(Boolean);
	const value = String(form.get("value"));
	try {
		await api("PUT", `/mcp/${form.get("name")}`, {
			url: form.get("url"),
			headers: value ? { [String(form.get("header")).trim() || "Authorization"]: value } : {},
			tools: tools.length ? tools : null,
		});
		event.target.reset();
		$("mcp-error").textContent = "";
		await loadServers();
	} catch (error) {
		$("mcp-error").textContent = error.message;
	}
});

void start();
