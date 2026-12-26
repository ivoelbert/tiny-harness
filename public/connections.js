// MCP servers: the Connections dialog, the chip in the composer with its menu of switches for the open session, and
// the marks that show a server wherever the page names it.
import { api } from "./api.js";
import { openPlan, planHooks } from "./plans.js";
import { state, hostOf, isTeam, providers, serviceConnected } from "./state.js";
import { $, el, icon, toast, confirmAction, anchorPopover, showPage } from "./ui.js";

export const titleOf = (server) => server.builtin?.title ?? server.title ?? server.name;

// The built-in servers that have a mark in the sprite. Others show their first letter.
export const MARKS = { github: "github", slack: "slack" };

// A server's mark: its logo when the sprite has one, otherwise its first letter.
export function markOf(server, className = "mark") {
	const mark = el("span", className);
	mark.append(MARKS[server.name] ? icon(MARKS[server.name]) : titleOf(server).slice(0, 1).toUpperCase());
	return mark;
}

export const domainOf = (address) => {
	try {
		return new URL(address).host;
	} catch {
		return "the provider";
	}
};

const byProject = new Map();
const pathFor = (scope) => scope ? `?project=${encodeURIComponent(scope)}` : "";
const serversFor = (scope) => scope ? byProject.get(scope) ?? [] : state.servers ?? [];
// Undefined until loaded.
export const projectServers = (scope) => byProject.get(scope);
export const serverHooks = { changed: () => {} };
export const sessionServers = () => serversFor(state.current.setup?.scope);
const usableServers = () => sessionServers().filter((server) => (!server.builtin && !server.requiresOAuth) || server.oauth.signedIn);
export const enabledServers = (choice) => usableServers().filter(({ name }) => choice.on ? choice.on.includes(name) : !choice.off.includes(name));

// Standalone sessions opt out. Project sessions start with just the connections explicitly chosen.
export function renderSessionMcp() {
	const { current } = state;
	const usable = usableServers();
	const on = enabledServers(current.connections);
	const button = $("mcp-button");
	button.hidden = usable.length === 0 || current.loadingSetup || !!hostOf();
	button.disabled = current.sending;
	const source = state.projects.find((p) => p.id === current.setup?.scope);
	serverHooks.changed();
	$("add-connection").hidden = !source || !byProject.has(source.id) || usable.length > 0 || !!current.id || current.sending || !$("ready").hidden || !$("ready-chip").hidden;
	$("add-connection").onclick = () => openConnections(null, source);
	$("mcp-menu").firstElementChild.textContent = `${source?.name ?? "Account"} connections in this session`;
	button.classList.toggle("none", on.length === 0);
	$("mcp-label").textContent =
		on.length === 0 ? "Connections off" : on.length === usable.length ? (usable.length === 1 ? titleOf(usable[0]) : `${usable.length} connections`) : `${on.length} of ${usable.length} connections`;
	button.title = on.length === 0 ? "The agent can use no connections in this session" : `The agent can use ${on.map(titleOf).join(", ")} in this session`;

	$("mcp-options").replaceChildren(
		...usable.map((server) => {
			const enabled = on.includes(server);
			const item = el("button", `menu-item${enabled ? "" : " off"}`);
			item.type = "button";
			item.setAttribute("role", "switch");
			item.setAttribute("aria-checked", String(enabled));
			const text = el("span", "option-text");
			text.append(el("span", "", titleOf(server)));
			item.append(markOf(server), text, el("span", "switch"));
			item.addEventListener("click", () => {
				const key = current.connections.on ? "on" : "off";
				const names = new Set(current.connections[key]);
				if (names.has(server.name)) names.delete(server.name);
				else names.add(server.name);
				setConnections({ [key]: [...names] });
			});
			return item;
		}),
	);
	const count = state.servers?.filter((s) => (!s.builtin && !s.requiresOAuth) || s.oauth.signedIn).length ?? 0;
	$("mcp-count").hidden = !count;
	$("mcp-count").textContent = String(count);
}

const say = (node, text, iconName) => node.replaceChildren(...(text ? [icon(iconName), el("span", "", text)] : []));
const clearMessages = () => {
	say($("mcp-error"), "");
	say($("mcp-notice"), "");
};

// Switches a connection on or off for the open session. A new session applies its choice when it is created.
// Saves run one at a time and each sends the latest choice, so quick changes reach the Worker in order.
function setConnections(choice) {
	const session = state.current;
	session.connections = choice;
	renderSessionMcp();
	if (!session.id) return;
	session.saving = (session.saving ?? Promise.resolve()).then(async () => {
		try {
			const saved = await api("PUT", `/sessions/${session.id}/mcp`, choice);
			if (session.connections === choice) session.connections = saved;
			session.saved = saved;
			return true;
		} catch (error) {
			if (session.connections === choice) session.connections = session.saved;
			toast(error.message, "alert");
			if (state.current === session) renderSessionMcp();
			return false;
		}
	});
}

function signButton(server, labels) {
	const signedIn = server.oauth.signedIn;
	const button = el("button", `btn ${signedIn ? "btn-ghost" : "btn-secondary"}`, signedIn ? labels.out : labels.in);
	button.type = "button";
	button.addEventListener("click", () => signInOrOut(server, button, labels));
	return button;
}

export async function startOAuth(button, name, scope, picker, card) {
	const { url } = await api("POST", `/mcp/${name}/signin${pathFor(scope)}`);
	if (new URL(url).protocol !== "https:") throw new Error("The provider did not return a secure sign-in page.");
	const ready = !!button.closest("#ready");
	if (card?.answered || !button.isConnected || (button !== card?.foot && !ready && !button.closest("dialog[open]"))) return;
	// The browser leaves for the provider. A first message being written comes back with it.
	const { id, draft, projectId } = state.current;
	if (!id && draft?.text) sessionStorage.setItem("draftReturn", JSON.stringify({ projectId, text: draft.text }));
	if (ready) sessionStorage.setItem("mcpFrom", "ready");
	else sessionStorage.removeItem("mcpFrom");
	if (card) sessionStorage.setItem("mcpCard", JSON.stringify({ id: card.session.id, request: card.event.request, name }));
	else sessionStorage.removeItem("mcpCard");
	sessionStorage.setItem("mcpScope", scope ?? "");
	sessionStorage.setItem("mcpReturn", location.pathname);
	// Coming back shows Connections where the person left it.
	if ($("settings").open) sessionStorage.setItem("mcpSettings", "1");
	else sessionStorage.removeItem("mcpSettings");
	if (picker) sessionStorage.setItem("repoReturn", JSON.stringify(picker));
	else sessionStorage.removeItem("repoReturn");
	location.assign(url);
}

async function signInOrOut(server, button, labels) {
	const scope = managing;
	const signedIn = server.oauth.signedIn;
	clearMessages();
	button.disabled = true;
	try {
		if (signedIn) {
			await api("POST", `/mcp/${server.name}/signout${pathFor(scope)}`);
			await loadServers(scope);
			// GitHub is one connection, which every project shows.
			if (server.name === "github") for (const other of [undefined, ...byProject.keys()]) if (other !== scope) await loadServers(other).catch(() => {});
			if (scope === managing) say($("mcp-notice"), `${titleOf(server)} disconnected`, "check");
		} else {
			// The Worker answers with the provider's sign-in page. The provider sends the browser back to /oauth/callback.
			button.replaceChildren(el("span", "spinner"), el("span", "", "Opening"));
			await startOAuth(button, server.name, scope, undefined, connecting);
		}
	} catch (error) {
		button.disabled = false;
		button.textContent = signedIn ? labels.out : labels.in;
		say($("mcp-error"), error.message, "alert");
	}
}

// A server of the person's own that nobody else in the project is asked to connect yet.
const declaredIn = (project) => project?.suggested ?? [];
const declares = (project, server) => declaredIn(project).some((item) => item.name === server.name || item.url === server.url);
const canDeclare = (project, server) => server.name !== "github" && !project.archived && !declares(project, server) && !!server.url && !/[?#]|\/\/[^/]*@/.test(server.url);
const suggestionOf = (server) => ({ title: titleOf(server), url: server.url });
export async function undeclared(project) {
	if (!byProject.has(project.id)) await loadServers(project.id);
	return serversFor(project.id).filter((server) => serviceConnected(server) && canDeclare(project, server));
}

function row(server, facts, badge, ...actions) {
	const item = el("li");
	const text = el("div", "server-text");
	const name = el("div", "server-name", titleOf(server));
	if (badge) name.append(el("span", "badge badge-ok", badge));
	text.append(name, ...facts);
	const foot = el("div", "server-actions");
	foot.append(...actions.filter(Boolean));
	item.append(markOf(server, "server-mark"), text, foot);
	return item;
}
const small = (text, className = "server-sub") => el("span", className, text);
function action(label, run, className = "btn-secondary") {
	const button = el("button", `btn ${className}`, label);
	button.type = "button";
	button.onclick = () => run(button);
	return button;
}
function mini(name, label, run) {
	const button = el("button", "icon-btn");
	button.type = "button";
	button.title = label;
	button.setAttribute("aria-label", label);
	button.append(icon(name));
	button.onclick = () => run(button);
	return button;
}

// The facts under a server of the person's own.
function factsOf(server) {
	const address = el("span", "server-sub wrap");
	address.append(el("code", "", `tiny mcp list ${server.name}`), ` · ${domainOf(server.url)}`);
	return [address, small([
		server.oauth.signedIn ? `Signed in through ${domainOf(server.oauth.issuer)}` : server.headerNames.length ? `Token in ${server.headerNames.join(", ")}` : server.oauth.open ? "No sign-in needed" : "Not signed in",
		server.tools ? `Tools: ${server.tools.join(", ")}` : "All tools",
	].join(" · "))];
}

const removeButton = (server) => mini("trash", `Remove ${titleOf(server)}`, async () => {
	const scope = managing;
	const ok = await confirmAction({ title: `Remove ${titleOf(server)}?`, text: "Your stored credential is deleted, and your sessions can no longer use it.", ok: "Remove" });
	if (!ok) return;
	try {
		await api("DELETE", `/mcp/${server.name}${pathFor(scope)}`);
		await loadServers(scope);
		if (scope === managing) say($("mcp-notice"), `${titleOf(server)} removed`, "check");
	} catch (error) {
		say($("mcp-error"), error.message, "alert");
	}
});

// GitHub is the person's one connection. A project only says whether its sessions may use it.
function githubRow(server) {
	const scope = managing;
	const { account } = server;
	if (!account) return row(server, [small("Clone, push and open pull requests as you, in every project")], "", signButton(server, { in: "Connect", out: "Disconnect" }));
	const use = async (button, on) => {
		clearMessages();
		button.disabled = true;
		try {
			await api("PUT", `/mcp/github${pathFor(scope)}`, { use: on });
			await loadServers(scope);
		} catch (error) {
			button.disabled = false;
			say($("mcp-error"), error.message, "alert");
		}
	};
	if (account === "separate") return row(server, [small("Signed in just for this project", "server-sub wrap")], "Connected",
		state.servers?.find((item) => item.name === "github")?.oauth.signedIn ? action("Use your account", (button) => use(button, true)) : action("Disconnect", (button) => use(button, false), "btn-ghost"));
	const on = server.oauth.signedIn;
	const toggle = el("button", "server-switch");
	toggle.type = "button";
	toggle.setAttribute("role", "switch");
	toggle.setAttribute("aria-checked", String(on));
	toggle.setAttribute("aria-label", "Let sessions in this project use GitHub as you");
	toggle.append(el("span", "switch"));
	toggle.onclick = () => use(toggle, !on);
	return row(server, [small(on ? "New sessions here push and open pull requests as you" : "Sessions here can’t push or open pull requests", "server-sub wrap")], "", toggle);
}

function renderServers() {
	const scope = managing, project = managed();
	const all = serversFor(scope).filter((server) => !server.builtin || server.builtin.ready || server.oauth.signedIn);
	const parts = !!project && !connecting;
	const github = parts && all.find((server) => server.name === "github");
	const declared = parts ? declaredIn(project).filter((item) => all.some((server) => server.name === item.name) || !serversFor(scope).some((server) => server.name === item.name)) : [];
	$("mcp-project").hidden = !github && !declared.length;
	$("mcp-declared").replaceChildren(...(github ? [githubRow(github)] : []), ...declared.map((item) => {
		const mine = all.find((server) => server.name === item.name);
		const ready = serviceConnected(mine);
		const drop = !project.archived && mini("x", `Remove ${item.title} from the project`, (button) => declare(button, declaredIn(project).filter((other) => other !== item)));
		const connect = ready ? signedOut(mine) : action("Connect", (button) => void connectHere(button, item));
		return row(mine ?? item, [small(ready && !mine.builtin ? `tiny mcp list ${mine.name}` : domainOf(item.url))], ready ? "Connected" : "", connect, drop);
	}));
	const rest = all.filter((server) => connecting ? server.name === connecting.event.name : !parts || (server !== github && !declared.some((item) => item.name === server.name)));
	$("mcp-own").hidden = !parts || !rest.length;
	$("mcp-own").textContent = rest.some(serviceConnected) ? "Only you" : "Also available";
	$("mcp-list").replaceChildren(...rest.map((server) => {
		const ready = serviceConnected(server);
		const add = parts && ready && canDeclare(project, server) && action("Add to project", (button) => declare(button, [...declaredIn(project), suggestionOf(server)]), "btn-ghost");
		if (add) add.title = "Ask everyone in this project to connect their own account";
		if (server.builtin) return row(server, [], server.oauth.signedIn ? "Connected" : "", add, signButton(server, { in: "Connect", out: "Disconnect" }));
		const use = connecting && !server.requiresOAuth && action("Use without OAuth", () => respond(connecting, false, true));
		const item = row(server, factsOf(server), server.oauth.signedIn ? "Connected" : "", add, server.oauth.open || (server.headerNames.length && !connecting) ? null : signButton(server, { in: "Sign in", out: "Sign out" }), use, !connecting && removeButton(server));
		item.className = "custom-server";
		return item;
	}));
}

// Disconnecting a declared service forgets the person's own credential. The project goes on asking for it.
const signedOut = (server) => server.builtin ? signButton(server, { in: "Connect", out: "Disconnect" }) : action("Disconnect", async (button) => {
	const scope = managing;
	button.disabled = true;
	try {
		await api("DELETE", `/mcp/${server.name}${pathFor(scope)}`);
		await loadServers(scope);
	} catch (error) {
		button.disabled = false;
		say($("mcp-error"), error.message, "alert");
	}
}, "btn-ghost");

// ---- Connections a project uses ----

// The project lists a name and an address. Each person connects their own account.
const managed = () => state.projects.find((project) => project.id === managing);

export async function declareIn(project, suggested) {
	// The default model is each person's own, so leave it out of what everyone shares.
	const { defaultModel: _model, ...settings } = project;
	Object.assign(project, await api("PUT", `/projects/${project.id}`, { ...settings, suggested: suggested.map(({ title, url }) => ({ title, url })) }));
	if (managing === project.id && $("mcp").open) renderServers();
	serverHooks.changed();
}
export const declareOwn = (project, servers) => declareIn(project, [...declaredIn(project), ...servers.map(suggestionOf)]);

async function declare(button, suggested) {
	clearMessages();
	button.disabled = true;
	try {
		await declareIn(managed(), suggested);
	} catch (error) {
		button.disabled = false;
		say($("mcp-error"), error.message, "alert");
	}
}

// Leaves for the provider's sign-in. Throws when there is none, as for a server that takes a token.
export async function connectService(button, { title, url, name }, project) {
	const mine = serversFor(project.id).find((server) => server.name === name);
	if (!mine?.builtin && mine?.url !== url) await api("PUT", `/mcp/${encodeURIComponent(title)}${pathFor(project.id)}`, { url, headers: {}, tools: null });
	try {
		await startOAuth(button, name, project.id);
	} catch (error) {
		await loadServers(project.id).catch(() => {});
		if (serviceConnected(serversFor(project.id).find((server) => server.name === name))) return;
		if (mine?.builtin) throw error;
		// It needs this person's own token, so open the form with the rest filled in.
		if (managing !== project.id || !$("mcp").open) openConnections(null, project);
		$("mcp-add").open = true;
		form.elements.url.value = url;
		nameInput.value = title;
		nameTyped = true;
		showAddress();
		$("mcp-token").open = true;
		form.elements.value.focus();
		throw new Error(`${title} has no sign-in to open. If it uses a token, add yours.`);
	}
}

async function connectHere(button, item) {
	clearMessages();
	button.disabled = true;
	button.replaceChildren(el("span", "spinner"), el("span", "", "Opening"));
	try {
		await connectService(button, item, managed());
	} catch (error) {
		renderServers();
		say($("mcp-error"), error.message, "alert");
	}
}

let managing;
const requests = new Map();
async function loadServers(scope) {
	const pending = api("GET", `/mcp${pathFor(scope)}`);
	requests.set(scope, pending);
	const servers = await pending;
	if (requests.get(scope) !== pending) return;
	if (scope) byProject.set(scope, servers);
	else state.servers = servers;
	if (managing === scope && $("mcp").open) renderServers();
	renderSessionMcp();
}

export function loadSessionServers() {
	const scope = state.current.setup?.scope;
	if (scope && !hostOf() && !byProject.has(scope)) void loadServers(scope).catch((error) => toast(error.message, "alert"));
}

export function openConnections(notice, project = null, card) {
	connecting = card;
	if (!project && !state.servers) return toast("Retry loading account connections first.", "alert");
	managing = project?.id;
	form.reset();
	nameTyped = false;
	showAddress();
	nameInput.readOnly = !!card;
	$("mcp-add").hidden = !!card && serversFor(managing).some(s => s.name === card.event.name);
	$("mcp-add").open = !!card && !$("mcp-add").hidden;
	$("mcp-token").open = false;
	$("mcp-declare").hidden = !project || !!card;
	$("mcp-declare").setAttribute("aria-checked", "true");
	if (card) {
		nameTyped = true;
		nameInput.value = card.event.name;
		showAddress();
	}
	$("mcp-title").textContent = project ? `${project.name} · connections` : $("settings").open ? "Connections" : "Account connections";
	$("mcp-description").textContent = project ? isTeam(project) ? "New sessions you start here can use these. Everyone connects their own accounts." : "New sessions here can use these. Anyone you invite connects their own accounts." : "GitHub works in all your projects. The others are for sessions without a project.";
	renderServers();
	clearMessages();
	if (notice) say($("mcp-notice"), notice, "check");
	showPage($("mcp"));
	if (project && !byProject.has(managing)) {
		$("mcp-list").append(el("li", "pending", "Loading connections…"));
		void loadServers(managing).catch((error) => {
			if (managing !== project.id) return;
			renderServers();
			say($("mcp-error"), error.message, "alert");
		});
	}
}

anchorPopover($("mcp-menu"), $("mcp-button"));
$("manage-mcp").addEventListener("click", () => {
	$("mcp-menu").hidePopover();
	openConnections(null, state.projects.find((p) => p.id === state.current.setup?.scope));
});

// Adding a server. Its name fills in from its address until the person types one, and the command
// follows the name, as toKey() in src/mcp.ts derives it: "GlideOS" becomes glideos.
export const toKey = (title) =>
	title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 32).replace(/-+$/, "");
// A name from a server's address: its most specific part that is not a generic word, as "Glideapps" for mcp.glideapps.dev.
function nameFromUrl(address) {
	try {
		const label = new URL(address).hostname.split(".").slice(0, -1).filter((part) => !["mcp", "www", "api"].includes(part)).at(-1) ?? "";
		return label.charAt(0).toUpperCase() + label.slice(1);
	} catch {
		return "";
	}
}
const form = $("mcp-form");
const nameInput = form.elements.name;
let nameTyped = false;
const showAddress = () => {
	$("mcp-address-name").textContent = toKey(nameInput.value) || "example";
};
nameInput.addEventListener("input", () => {
	nameTyped = nameInput.value !== "";
	showAddress();
});
form.elements.url.addEventListener("input", () => {
	if (nameTyped) return;
	nameInput.value = nameFromUrl(form.elements.url.value);
	showAddress();
});
form.addEventListener("submit", async (event) => {
	event.preventDefault();
	const scope = managing, card = connecting;
	const data = new FormData(form);
	const project = managed();
	const everyone = !card && project && $("mcp-declare").ariaChecked === "true";
	const tools = String(data.get("tools")).split(",").map((tool) => tool.trim()).filter(Boolean);
	const value = String(data.get("value"));
	const button = form.querySelector("button:not([type])");
	button.disabled = true;
	try {
		const title = String(data.get("name")).trim();
		await api("PUT", `/mcp/${encodeURIComponent(title)}${pathFor(scope)}`, {
			url: data.get("url"),
			headers: value ? { [String(data.get("header")).trim() || "Authorization"]: value } : {},
			tools: tools.length ? tools : null,
		});
		await loadServers(scope);
		const saved = serversFor(scope).find((server) => server.name === toKey(title));
		if (everyone && saved && canDeclare(project, saved)) await declareIn(project, [...declaredIn(project), suggestionOf(saved)]);
		if (scope !== managing || card !== connecting) return;
		form.reset();
		nameTyped = false;
		showAddress();
		$("mcp-add").open = false;
		clearMessages();
		say($("mcp-notice"), `${title} saved`, "check");
		if (card && card.event.name === toKey(title)) {
			$("mcp-add").hidden = true;
			if (value) await respond(card, false, true);
		}
	} catch (error) {
		say($("mcp-error"), error.message, "alert");
	} finally {
		button.disabled = false;
	}
});

$("mcp-declare").onclick = ({ currentTarget }) => { currentTarget.ariaChecked = String(currentTarget.ariaChecked !== "true"); };

// Only the card that opened the form can continue the session. A normal settings
// change, reconnect, or replay on another device must never submit an answer.
let connecting;
$("mcp").addEventListener("close", () => { if (!$("mcp").open) connecting = undefined; });

export function connectionCard(session, event) {
	const { request, kind, name, title, projectName } = event;
	const requests = session.connectionRequests ??= new Map();
	if (!request || !name || requests.has(request)) return;
	const card = el("div", "proposal");
	const foot = el("div", "proposal-foot");
	foot.setAttribute("aria-live", "polite");
	const provider = kind === "provider";
	const scope = provider ? "Account" : projectName ?? "Account";
	const label = provider ? "AI provider" : kind === "github" ? "GitHub access" : "MCP server";
	const description = provider ? "Use this plan across devices. This session keeps its current model."
		: kind === "github" ? "Give this session access to gh and git push as you."
		: "Allow this session to call this server’s tools.";
	const use = el("button", "btn btn-primary", "Connect and continue");
	const dismiss = el("button", "btn btn-ghost", "Dismiss");
	const info = { session, event, foot };
	requests.set(request, info);
	use.onclick = () => respond(info, false);
	dismiss.onclick = () => respond(info, true);
	foot.append(use, dismiss);
	card.append(el("p", "proposal-kind", label + " · " + scope), el("p", "proposal-name", title),
		el("p", "proposal-prompt", description), foot);
	return card;
}

async function respond(info, dismiss, confirmed = false) {
	const { session, event, foot } = info;
	const { request, kind, name, projectId } = event;
	if (info.answered || info.busy) return;
	info.busy = true;
	foot.inert = true;
	try {
		if (!dismiss && !confirmed) {
			if (kind === "provider") {
				if (!providers().some(p => p.id === name)) throw new Error("This provider is unavailable.");
				if (state.me[name]?.state !== "connected") {
					openPlan(name, () => respond(info, false, true));
					return;
				}
			} else {
				const project = state.projects.find(p => p.id === projectId);
				if (projectId && (!project || project.archived || project.name !== event.projectName)) throw new Error("This project has changed.");
				await loadServers(projectId);
				if (state.current !== session || info.answered) return;
				const server = serversFor(projectId).find(s => s.name === name);
				if (server?.account === "connected" && !server.oauth.signedIn) {
					await api("PUT", `/mcp/github${pathFor(projectId)}`, { use: true });
				} else if (!server?.oauth.signedIn && !server?.headerNames.length) {
					if (server?.builtin) {
						await startOAuth(foot, name, projectId, undefined, info);
					} else {
						openConnections(null, project, info);
					}
					return;
				}
			}
		}
		await session.saving;
		const result = await api("POST", `/sessions/${session.id}/connection`, { request, action: dismiss ? "dismiss" : "use" });
		settleConnection(session, result, true);
	} catch (error) {
		if (!info.answered) toast(error.message, "alert");
	} finally {
		foot.inert = false;
		info.busy = false;
	}
}

export function settleConnection(session, event, live) {
	const info = session.connectionRequests?.get(event.request);
	if (!info || info.answered) return;
	info.answered = true;
	const used = event.action === "use";
	info.foot.replaceChildren(used ? el("span", "badge badge-ok", info.event.kind === "provider" ? "Connected" : "Enabled")
		: event.action === "dismiss" ? "Dismissed" : "No longer waiting");
	if (connecting === info) $("mcp").close();
	if (!live || !used || hostOf(session)) return;
	if (event.connections) {
		if (session.connections === session.saved || !session.saving) {
			session.connections = session.saved = event.connections;
			if (state.current === session) renderSessionMcp();
		}
		void loadServers(info.event.projectId).catch(error => toast(error.message, "alert"));
	} else planHooks.refresh();
}
