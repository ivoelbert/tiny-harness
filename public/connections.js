// MCP servers: the Connections dialog, the chip in the composer with its menu of switches for the open session, and
// the marks that show a server wherever the page names it.
import { api } from "./api.js";
import { openPlan, planHooks } from "./plans.js";
import { state, hostOf, isTeam, providers } from "./state.js";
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

const domainOf = (address) => {
	try {
		return new URL(address).host;
	} catch {
		return "the provider";
	}
};

const byProject = new Map();
const pathFor = (scope) => scope ? `?project=${encodeURIComponent(scope)}` : "";
const serversFor = (scope) => scope ? byProject.get(scope) ?? [] : state.servers ?? [];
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
	$("add-connection").hidden = !source || !byProject.has(source.id) || usable.length > 0 || !!current.id || current.sending;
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
	if (card?.answered || !button.isConnected || (button !== card?.foot && !button.closest("dialog[open]"))) return;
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

function renderServers() {
	const scope = managing;
	$("mcp-list").replaceChildren(
		...serversFor(scope).filter(s => !connecting || s.name === connecting.event.name).filter(server => !server.builtin || server.builtin.ready || server.oauth.signedIn).map((server) => {
			const item = el("li");
			const signedIn = server.oauth.signedIn;
			const mark = markOf(server, "server-mark");
			const text = el("div", "server-text");
			const name = el("div", "server-name", titleOf(server));
			if (signedIn) name.append(el("span", "badge badge-ok", "Connected"));
			text.append(name);
			const actions = el("div", "server-actions");
			if (server.builtin) {
				// A built-in server: one button, and nothing to fill in.
				const connect = signButton(server, { in: "Connect", out: "Disconnect" });
				actions.append(connect);
				item.append(mark, text, actions);
				return item;
			}
			const facts = [
				signedIn ? `Signed in through ${domainOf(server.oauth.issuer)}` : server.headerNames.length ? `Token in ${server.headerNames.join(", ")}` : "Not signed in",
				server.tools ? `Tools: ${server.tools.join(", ")}` : "All tools",
			];
			item.className = "custom-server";
			const address = el("span", "server-sub wrap");
			address.append(el("code", "", `tiny mcp list ${server.name}`), ` · ${domainOf(server.url)}`);
			text.append(address, el("span", "server-sub", facts.join(" · ")));
			const remove = el("button", "icon-btn");
			remove.type = "button";
			remove.setAttribute("aria-label", `Remove ${titleOf(server)}`);
			remove.title = "Remove";
			remove.append(icon("trash"));
			remove.addEventListener("click", async () => {
				const ok = await confirmAction({ title: `Remove ${titleOf(server)}?`, text: "Its stored credential is deleted, and sessions can no longer use it.", ok: "Remove" });
				if (!ok) return;
				try {
					await api("DELETE", `/mcp/${server.name}${pathFor(scope)}`);
					await loadServers(scope);
					if (scope === managing) say($("mcp-notice"), `${titleOf(server)} removed`, "check");
				} catch (error) {
					say($("mcp-error"), error.message, "alert");
				}
			});
			actions.append(signButton(server, { in: "Sign in", out: "Sign out" }));
			if (connecting && !server.requiresOAuth) {
				const use = el("button", "btn btn-secondary", "Use without OAuth");
				use.onclick = () => respond(connecting, false, true);
				actions.append(use);
			} else if (!connecting) {
				if (canSuggest(server)) {
					const suggest = el("button", "btn btn-ghost", "Suggest");
					suggest.title = "Let others in this project connect their own account";
					suggest.onclick = () => saveSuggestions(suggest, [...suggestionsOf(), { title: titleOf(server), url: server.url }]);
					actions.append(suggest);
				}
				actions.append(remove);
			}
			item.append(mark, text, actions);
			return item;
		}),
	);
	renderSuggestions();
}

// ---- Connections a project suggests ----

// A suggestion is a name and an address that everyone in the project sees. Each person connects their own account.
const managed = () => state.projects.find((project) => project.id === managing);
const suggestionsOf = () => managed()?.suggested ?? [];
const canSuggest = (server) => managing && !managed()?.archived && !suggestionsOf().some((item) => item.name === server.name || item.url === server.url);

function renderSuggestions() {
	const items = connecting ? [] : suggestionsOf();
	const servers = serversFor(managing);
	$("mcp-suggested").hidden = !items.length;
	$("mcp-suggestions").replaceChildren(...items.map((suggestion) => {
		const item = el("li");
		const text = el("div", "server-text");
		text.append(el("div", "server-name", suggestion.title), el("span", "server-sub", domainOf(suggestion.url)));
		const actions = el("div", "server-actions");
		if (servers.some((server) => server.name === suggestion.name)) actions.append(el("span", "server-sub", "Added"));
		else {
			const connect = el("button", "btn btn-secondary", "Connect");
			connect.onclick = () => connectSuggested(connect, suggestion);
			actions.append(connect);
		}
		if (!managed().archived) {
			const remove = el("button", "icon-btn");
			remove.title = "Stop suggesting";
			remove.setAttribute("aria-label", `Stop suggesting ${suggestion.title}`);
			remove.append(icon("x"));
			remove.onclick = () => saveSuggestions(remove, items.filter((other) => other !== suggestion));
			actions.append(remove);
		}
		item.append(markOf({ name: suggestion.name, title: suggestion.title }, "server-mark"), text, actions);
		return item;
	}));
}

async function saveSuggestions(button, suggested) {
	const project = managed();
	clearMessages();
	button.disabled = true;
	try {
		// The default model is each person's own, so leave it out of what everyone shares.
		const { defaultModel: _model, ...settings } = project;
		Object.assign(project, await api("PUT", `/projects/${project.id}`, { ...settings, suggested }));
		if (managing === project.id) renderServers();
	} catch (error) {
		button.disabled = false;
		say($("mcp-error"), error.message, "alert");
	}
}

async function connectSuggested(button, { title, url, name }) {
	const scope = managing;
	clearMessages();
	button.disabled = true;
	button.replaceChildren(el("span", "spinner"), el("span", "", "Opening"));
	try {
		await api("PUT", `/mcp/${encodeURIComponent(title)}${pathFor(scope)}`, { url, headers: {}, tools: null });
		await startOAuth(button, name, scope);
	} catch (error) {
		// A server without OAuth needs this person's own token, so open the form with the rest filled in.
		await loadServers(scope).catch(() => {});
		if (scope !== managing) return;
		$("mcp-add").open = true;
		form.elements.url.value = url;
		nameInput.value = title;
		nameTyped = true;
		showAddress();
		say($("mcp-error"), `${error.message} If ${title} uses a token, add yours below.`, "alert");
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
	if (card) {
		nameTyped = true;
		nameInput.value = card.event.name;
		showAddress();
	}
	$("mcp-title").textContent = project ? `${project.name} · connections` : $("settings").open ? "Connections" : "Account connections";
	$("mcp-description").textContent = project ? isTeam(project) ? "Sessions you start in this project can use these services. Your accounts are yours alone." : "New sessions in this project can use these services. Connect a different account in each project." : "Sessions without a project use these services. Your GitHub account also lets you pick and clone repositories.";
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
const toKey = (title) =>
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
				if (!server?.oauth.signedIn && !server?.headerNames.length) {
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
