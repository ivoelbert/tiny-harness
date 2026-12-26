// Settings: how the page looks and what it listens to on this device, and the way to what the account holds.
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
	$("microphone-help").textContent = help || (away ? "Not connected. Using the system default." : "");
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

export function openSettings() {
	$("microphone-setting").hidden = !media;
	if (media) {
		renderMicrophones();
		void refreshMicrophones();
	}
	$("settings").classList.remove("covered");
	$("settings").showModal();
}
