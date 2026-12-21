// MCP servers: the Connections dialog, the chip in the composer with its menu of switches for the open session, and
// the marks that show a server wherever the page names it.
import { api } from "./api.js";
import { state } from "./state.js";
import { $, el, icon, toast, confirmAction, anchorPopover } from "./ui.js";

export const titleOf = (server) => server.builtin?.title ?? server.title ?? server.name;

// The built-in servers that have a mark in the sprite. Others show their first letter.
export const MARKS = { github: "github", slack: "slack", posthog: "posthog", datadog: "datadog" };

// A server's mark: its logo when the sprite has one, otherwise its first letter.
export function markOf(server, className = "mark") {
	const mark = el("span", className);
	mark.append(MARKS[server.name] ? icon(MARKS[server.name]) : titleOf(server).slice(0, 1).toUpperCase());
	return mark;
}

const hostOf = (address) => {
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
const usableServers = () => sessionServers().filter((server) => !server.builtin || server.oauth.signedIn);
export const enabledServers = (choice) => usableServers().filter(({ name }) => choice.on ? choice.on.includes(name) : !choice.off.includes(name));

// Standalone sessions opt out. Project sessions start with just the connections explicitly chosen.
export function renderSessionMcp() {
	const { current } = state;
	const usable = usableServers();
	const on = enabledServers(current.connections);
	const button = $("mcp-button");
	button.hidden = usable.length === 0 || current.loadingSetup;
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
	const count = state.servers?.filter((s) => !s.builtin || s.oauth.signedIn).length ?? 0;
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
			session.saved = await api("PUT", `/sessions/${session.id}/mcp`, choice);
			return true;
		} catch (error) {
			if (session.connections === choice) session.connections = session.saved;
			toast(error.message, "alert");
			if (state.current === session) renderSessionMcp();
			return false;
		}
	});
}

// A button that starts a sign-in at the server's provider, or forgets the sign-in. For a provider with a server
// per region, it first asks where the person uses it.
function signButton(server, labels) {
	const signedIn = server.oauth.signedIn;
	const button = el("button", `btn ${signedIn ? "btn-ghost" : "btn-secondary"}`, signedIn ? labels.out : labels.in);
	button.type = "button";
	if (!signedIn && server.builtin?.regions) {
		button.setAttribute("aria-haspopup", "menu");
		button.popoverTargetElement = $("region-menu");
		// Runs before the button opens the menu, so the menu shows this server's regions.
		button.addEventListener("click", () => {
			clearMessages();
			regionsFor = { server, button, labels };
			renderRegions();
		});
		return button;
	}
	button.addEventListener("click", () => signInOrOut(server, button, labels));
	return button;
}

export async function startOAuth(button, name, scope, region, picker) {
	const { url } = await api("POST", `/mcp/${name}/signin${pathFor(scope)}`, region ? { region } : undefined);
	if (new URL(url).protocol !== "https:") throw new Error("The provider did not return a secure sign-in page.");
	if (!button.closest("dialog[open]")) return;
	sessionStorage.setItem("mcpScope", scope ?? "");
	sessionStorage.setItem("mcpReturn", location.pathname);
	if (picker) sessionStorage.setItem("repoReturn", JSON.stringify(picker));
	else sessionStorage.removeItem("repoReturn");
	location.assign(url);
}

async function signInOrOut(server, button, labels, region) {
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
			await startOAuth(button, server.name, scope, region);
		}
	} catch (error) {
		button.disabled = false;
		button.textContent = signedIn ? labels.out : labels.in;
		say($("mcp-error"), error.message, "alert");
	}
}

// The region a built-in server is stored at, once someone chose one.
const regionOf = (server) => server.builtin?.regions?.find((region) => region.url === server.url);

// The menu of a provider's regions, each shown by the address people open the provider at.
let regionsFor;
function renderRegions() {
	const { server, button, labels } = regionsFor;
	const chosen = regionOf(server);
	$("region-label").textContent = `Where do you use ${titleOf(server)}?`;
	$("region-options").replaceChildren(
		...server.builtin.regions.map((region) => {
			const item = el("button", "menu-item");
			item.type = "button";
			item.setAttribute("role", "menuitemradio");
			item.setAttribute("aria-checked", String(region === chosen));
			item.append(el("span", "option-text", region.host), el("span", "menu-state", region.title), icon("check", "option-check"));
			item.addEventListener("click", () => {
				$("region-menu").hidePopover();
				void signInOrOut(server, button, labels, region.id);
			});
			return item;
		}),
	);
}
anchorPopover($("region-menu"), () => regionsFor.button, "end");

function renderServers() {
	const scope = managing;
	$("mcp-list").replaceChildren(
		...serversFor(scope).map((server) => {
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
				const { ready } = server.builtin;
				const region = regionOf(server);
				if (signedIn && region) text.append(el("span", "server-sub wrap", region.host));
				if (!signedIn && !ready) {
					item.className = "unready";
					const sub = el("span", "server-sub wrap", "Not set up on this deployment yet. Whoever runs it sets it up once with ");
					sub.append(el("code", "", `npm run oauth-app ${server.name}`));
					text.append(sub);
				}
				const connect = signButton(server, { in: "Connect", out: "Disconnect" });
				connect.disabled = !signedIn && !ready;
				actions.append(connect);
				item.append(mark, text, actions);
				return item;
			}
			const facts = [
				signedIn ? `Signed in through ${hostOf(server.oauth.issuer)}` : server.headerNames.length ? `Token in ${server.headerNames.join(", ")}` : "Not signed in",
				server.tools ? `Tools: ${server.tools.join(", ")}` : "All tools",
			];
			item.className = "custom-server";
			const address = el("span", "server-sub wrap");
			address.append(el("code", "", `tiny mcp list ${server.name}`), ` · ${hostOf(server.url)}`);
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
			actions.append(signButton(server, { in: "Sign in", out: "Sign out" }), remove);
			item.append(mark, text, actions);
			return item;
		}),
	);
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
	if (scope && !byProject.has(scope)) void loadServers(scope).catch((error) => toast(error.message, "alert"));
}

export function openConnections(notice, project = null) {
	if (!project && !state.servers) return toast("Retry loading account connections first.", "alert");
	managing = project?.id;
	form.reset();
	nameTyped = false;
	showAddress();
	$("mcp-add").open = false;
	$("mcp-title").textContent = project ? `${project.name} · connections` : "account connections";
	$("mcp-description").textContent = project ? "New sessions in this project can use these services. Connect a different account in each project." : "Sessions without a project use these services. Your GitHub account also lets you pick and clone repositories.";
	renderServers();
	clearMessages();
	if (notice) say($("mcp-notice"), notice, "check");
	$("mcp").showModal();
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
	const scope = managing;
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
		if (scope !== managing) return;
		form.reset();
		nameTyped = false;
		showAddress();
		$("mcp-add").open = false;
		clearMessages();
		say($("mcp-notice"), `${title} saved`, "check");
	} catch (error) {
		say($("mcp-error"), error.message, "alert");
	} finally {
		button.disabled = false;
	}
});
