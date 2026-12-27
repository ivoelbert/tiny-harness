// Settings: one dialog with its pages in a list beside them, as in the Mac app's window (PreferencesView in
// macos/TinyHarness/TinyHarnessApp.swift). This holds the first page and moves between them. The modules that own the
// others say in `settingsPages` what to do each time theirs is shown.
import { closeMicrophone, findMicrophone, listMicrophones, openMicrophone, savedMicrophone, saveMicrophone } from "./microphones.js";
import { $, crossfade, el } from "./ui.js";

// Auto follows the device. Settings stays open, so the person sees the change.
const APPEARANCES = [
	{ value: "auto", label: "Auto" },
	{ value: "light", label: "Light" },
	{ value: "dark", label: "Dark" },
];
function renderAppearance(appearance) {
	$("appearance-options").replaceChildren(
		...APPEARANCES.map((option) => {
			const button = el("button", "", option.label);
			button.type = "button";
			button.setAttribute("role", "radio");
			button.setAttribute("aria-checked", String(option.value === appearance));
			button.addEventListener("click", () => {
				if (option.value === "auto") localStorage.removeItem("appearance");
				else localStorage.setItem("appearance", option.value);
				renderAppearance(option.value);
				crossfade(() => applyAppearance(option.value));
			});
			return button;
		}),
	);
}
renderAppearance(document.documentElement.dataset.appearance ?? "auto");

// ---- The microphone ----

const field = $("microphone");
const media = navigator.mediaDevices?.getUserMedia ? navigator.mediaDevices : null;
let inputs = [];
// Browsers name the microphones only after the person allows one, so the list's last entry asks for that.
const ASK = "ask";

function renderMicrophones(help = "") {
	const saved = savedMicrophone();
	const found = findMicrophone(inputs, saved);
	const away = saved && inputs.length && !found;
	const option = (name, value, chosen) => new Option(name, value, chosen, chosen);
	field.replaceChildren(
		option("System default", "", !saved),
		...inputs.map(({ id, name }) => option(name, id, id === found?.id)),
		...(saved && !found ? [option(saved.name, saved.id, true)] : []),
		...(inputs.length ? [] : [option("Show microphones…", ASK, false)]),
	);
	$("microphone-help").textContent = help || (away ? "Not connected. Dictation uses the system default until it’s back." : "Used for dictation on this device.");
}

async function refreshMicrophones() {
	// After its first answer a browser may hide the names again. Keep the ones it gave.
	const listed = await listMicrophones().catch(() => []);
	if (listed.length) inputs = listed;
	renderMicrophones();
}

field.addEventListener("change", async () => {
	if (field.value !== ASK) {
		saveMicrophone(inputs.find(({ id }) => id === field.value));
		return renderMicrophones();
	}
	renderMicrophones();
	field.disabled = true;
	try {
		const stream = await openMicrophone();
		inputs = await listMicrophones();
		closeMicrophone(stream);
		renderMicrophones();
	} catch (error) {
		renderMicrophones(error.name === "NotAllowedError" ? "Allow the microphone in your browser’s settings." : "No microphone found.");
	}
	field.disabled = false;
	field.focus();
	// The person asked to see the list. Some browsers only open it right after a click.
	try { if (inputs.length) field.showPicker(); } catch { /* It is one click away. */ }
});
media?.addEventListener?.("devicechange", () => {
	if ($("settings").open) void refreshMicrophones();
});

// ---- The pages ----

export const settingsPages = {};
const LEDES = {
	plans: "Use your plans across all your devices.",
	connections: "GitHub works in all your projects. The others are for sessions without a project.",
};
const dialog = $("settings");
const detail = $("settings-detail");
const tabs = [...$("settings-pages").children];
const narrow = matchMedia("(max-width: 760px)");
let page = "general";

export const onSettingsPage = (name) => dialog.open && page === name;
export const settingsPane = () => detail;

function paint() {
	const tab = tabs.find(({ dataset }) => dataset.page === page);
	// On a narrow screen the first page also holds the list of the others.
	$("settings-title").textContent = narrow.matches && page === "general" ? "Settings" : tab.textContent.trim();
	$("settings-lede").textContent = LEDES[page] ?? "";
	dialog.dataset.shown = page;
	for (const other of tabs) other.setAttribute("aria-current", other === tab ? "page" : "false");
	for (const pane of detail.querySelectorAll(":scope > [data-pane]")) pane.hidden = pane.dataset.pane !== page;
}
narrow.addEventListener("change", paint);

function show(name, ...details) {
	page = tabs.some((tab) => tab.dataset.page === name && !tab.hidden) ? name : "general";
	settingsPages[page]?.(...details);
	paint();
	detail.querySelector(":scope > :not([hidden]).sheet-body").scrollTop = 0;
	if (narrow.matches) detail.focus();
}
for (const tab of tabs) tab.addEventListener("click", () => show(tab.dataset.page));

function back() {
	const from = tabs.find((tab) => tab.dataset.page === page);
	show("general");
	from.focus();
}
$("settings-back").addEventListener("click", back);
dialog.addEventListener("cancel", (event) => {
	if (event.target !== dialog || !narrow.matches || page === "general") return;
	event.preventDefault();
	back();
});

// The account may lose a page while it is open, as when someone is no longer an admin.
export function offerPage(name, offered) {
	tabs.find((tab) => tab.dataset.page === name).hidden = !offered;
	if (!offered && onSettingsPage(name)) show("general");
}

export function openSettings(name = "general", ...details) {
	$("microphone-setting").hidden = !media;
	if (media) {
		renderMicrophones();
		void refreshMicrophones();
	}
	if (!dialog.open) dialog.showModal();
	show(name, ...details);
}
