// Each person connects their own Slack member once per workspace. Only the channel choices belong to this project, and
// its admins make them.
import { state, canManage } from "./state.js";
import { api } from "./api.js";
import { $, el, icon, confirmAction } from "./ui.js";

const dialog = $("channels");
const content = $("channels-content");
const error = $("channels-error");

// Closing and reopening the sheet while a switch saves must not bring back the old choice.
const pending = new Set();
async function save(method, path, body) {
	const request = api(method, path, body);
	pending.add(request);
	try {
		await request;
	} finally {
		pending.delete(request);
	}
}

export async function openChannels(project, result, team) {
	const loading = el("p", "sheet-lede pending", "Loading Slack workspaces…");
	$("channels-title").textContent = `${project.name} · channels`;
	$("channels-guide").hidden = true;
	error.textContent = "";
	content.replaceChildren(loading);
	if (!dialog.open) dialog.showModal();
	content.parentElement.scrollTop = 0;
	let data;
	try {
		await Promise.allSettled(pending);
		data = await api("GET", `/slack?project=${encodeURIComponent(project.id)}`);
	} catch (err) {
		if (!dialog.open || !loading.isConnected) return;
		error.textContent = err.message;
		const retry = el("button", "btn btn-secondary", "Try again");
		retry.onclick = () => openChannels(project, result, team);
		return content.replaceChildren(retry);
	}
	if (!dialog.open || !loading.isConnected) return;
	if (!data.ready) {
		if (!state.me?.admin) return content.replaceChildren(el("p", "sheet-lede", "Ask the owner to enable Slack for this workspace."));
		const link = el("a", "", "Set up Slack");
		link.href = "https://github.com/ivoelbert/tiny-harness/blob/main/docs/slack.md";
		link.target = "_blank";
		return content.replaceChildren(link);
	}
	$("channels-guide").hidden = false;
	const connected = data.workspaces.find((workspace) => workspace.id === team);
	if (result === "connected" && connected) return pick(project, connected, data.workspaces);
	list(project, data.workspaces);
	if (result === "taken") error.textContent = "Your Slack or Tiny account is already linked to another one in this workspace. Choose Forget workspace there first.";
	else if (result === "cancelled") content.prepend(el("p", "sheet-lede", "Slack authorization was cancelled."));
	else if (result) error.textContent = "Slack didn’t connect. Please try again.";
}

function list(project, workspaces) {
	error.textContent = "";
	content.replaceChildren();
	content.parentElement.scrollTop = 0;
	if (project.archived) content.append(el("p", "sheet-lede", "Restore this project to connect new channels."));
	else if (!workspaces.length) content.append(el("p", "sheet-lede", canManage(project) ? "Connect your Slack account once per workspace, then choose channels for this project."
		: "Connect your Slack account to start sessions from this project’s channels."));
	for (const workspace of workspaces) {
		const button = el("button", "menu-item workspace");
		const label = el("span", "option-text");
		const names = workspace.channels.map((channel) => `#${channel.name}`).join(", ");
		label.append(el("strong", "cut", workspace.name), el("small", "cut", names || (canManage(project) ? "Choose channels" : "No channels connected")));
		button.title = `${canManage(project) ? "Choose channels" : "Channels"} in ${workspace.name}`;
		button.append(icon("slack"), label, icon("chevron-right"));
		button.onclick = () => pick(project, workspace, workspaces);
		content.append(button);
	}
	if (project.archived) return;
	const add = el("button", `btn ${workspaces.length ? "btn-secondary" : "btn-primary"}`);
	add.append(icon(workspaces.length ? "plus" : "slack"), workspaces.length ? "Add workspace" : "Add to Slack");
	add.onclick = async () => {
		error.textContent = "";
		add.disabled = true;
		try {
			const { url } = await api("POST", "/slack/install", { project: project.id });
			if (new URL(url).protocol !== "https:") throw new Error("Slack did not return a secure sign-in page.");
			if (dialog.open && add.isConnected) location.assign(url);
		} catch (err) {
			if (add.isConnected) error.textContent = err.message;
		} finally {
			add.disabled = false;
		}
	};
	content.append(add);
}

function pick(project, workspace, workspaces) {
	const team = workspace.id;
	const heading = el("div", "channel-heading");
	const back = el("button", "chip");
	back.append(icon("chevron-left"), el("span", "cut", workspace.name));
	back.title = "All workspaces";
	back.setAttribute("aria-label", `Back to workspaces from ${workspace.name}`);
	back.onclick = () => list(project, workspaces);
	const forget = el("button", "chip", "Forget workspace");
	heading.append(back, forget);
	const fixed = !canManage(project);
	const query = el("input");
	query.type = "search";
	query.placeholder = "Find a channel";
	query.setAttribute("aria-label", query.placeholder);
	query.spellcheck = false;
	const results = el("div", "choices channel-list");
	const rows = el("div");
	const empty = el("p", "sessions-empty");
	empty.hidden = true;
	const more = el("button", "menu-item");
	results.append(rows, empty, more);
	error.textContent = "";
	content.replaceChildren(heading, ...(fixed ? [] : [query]), results, el("p", "sheet-lede", fixed ? "An admin chooses this project’s channels." : "Invite Tiny to private channels in Slack first."));
	content.parentElement.scrollTop = 0;
	if (!fixed && matchMedia("(hover: hover)").matches) query.focus({ preventScroll: true });

	// Show existing choices first, even when Slack lists them on a later page or no longer lists them.
	const seen = new Set();
	function append(channel, on) {
		if (seen.has(channel.id)) return;
		seen.add(channel.id);
		const button = el("button", "menu-item");
		button.setAttribute("role", "switch");
		button.setAttribute("aria-checked", String(on));
		button.title = `${channel.private ? "Private channel: " : "#"}${channel.name}`;
		button.setAttribute("aria-label", button.title);
		button.append(icon(channel.private ? "lock" : "hash"), el("span", "cut grow", channel.name), el("span", "switch"));
		button.disabled = project.archived && !on;
		button.onclick = async () => {
			if (button.ariaBusy) return;
			error.textContent = "";
			back.disabled = forget.disabled = true;
			button.ariaBusy = "true";
			button.setAttribute("aria-checked", String(!on));
			try {
				await save(on ? "DELETE" : "PUT", "/slack/channels", { project: project.id, team, channel: channel.id });
				if (on) workspace.channels = workspace.channels.filter((item) => item.id !== channel.id);
				else workspace.channels.push(channel);
				on = !on;
				button.disabled = project.archived && !on;
			} catch (err) {
				button.setAttribute("aria-checked", String(on));
				if (button.isConnected) error.textContent = err.message;
			} finally {
				button.ariaBusy = null;
				back.disabled = forget.disabled = pending.size > 0;
			}
		};
		rows.append(button);
	}
	if (fixed) {
		results.classList.add("fixed");
		rows.append(...workspace.channels.map((channel) => {
			const row = el("p", "channel-row");
			row.append(icon(channel.private ? "lock" : "hash"), el("span", "cut grow", channel.name));
			return row;
		}));
		more.hidden = true;
		empty.hidden = workspace.channels.length > 0;
		empty.textContent = "No channels connected.";
	}
	for (const channel of fixed ? [] : workspace.channels) append(channel, true);
	let cursor = "";
	function filter() {
		const needle = query.value.trim().replace(/^#/, "").toLowerCase();
		for (const button of rows.children) button.hidden = !button.textContent.toLowerCase().includes(needle);
		empty.hidden = more.disabled || !!rows.querySelector("button:not([hidden])");
		empty.textContent = cursor ? "No matches on these pages." : needle ? "No matching channels." : "No channels found.";
	}
	query.oninput = () => {
		filter();
		results.scrollTop = 0;
	};
	async function load() {
		more.disabled = true;
		more.replaceChildren(el("span", "pending", "Loading channels…"));
		try {
			const data = await api("GET", `/slack/channels?${new URLSearchParams({ team, cursor })}`);
			if (!more.isConnected) return;
			for (const channel of data.channels) append(channel, false);
			cursor = data.next;
			more.hidden = !cursor;
			more.replaceChildren(icon("plus"), "Load more");
			more.disabled = false;
			filter();
		} catch (err) {
			if (!more.isConnected) return;
			error.textContent = err.message;
			more.textContent = "Try again";
			more.disabled = false;
		}
	}
	more.onclick = () => {
		error.textContent = "";
		void load();
	};
	if (!fixed) void load();
	forget.onclick = async () => {
		const ok = await confirmAction({
			title: "Forget this workspace?",
			text: `This disconnects your DMs with Tiny and the ${workspace.name} channels of projects only you are in. Shared projects keep theirs.`,
			ok: "Forget workspace",
		});
		if (!ok) return;
		heading.inert = results.inert = true;
		try {
			await save("DELETE", "/slack/install", { team });
			if (dialog.open && forget.isConnected) list(project, workspaces.filter((item) => item !== workspace));
		} catch (err) {
			if (forget.isConnected) error.textContent = err.message;
		} finally {
			heading.inert = results.inert = false;
		}
	};
}
