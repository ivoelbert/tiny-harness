import { api } from "./api.js";
import { findMicrophone, microphones, trackName } from "./microphones.js";
import { state } from "./state.js";
import { $, anchorPopover, confirmAction, el, toast } from "./ui.js";

const rate = 16000;
const limit = 120;

// MediaRecorder uses the browser's own codec. Decode locally so Safari and
// Chromium send exactly the same mono PCM, regardless of input sample rate.
// Each change of microphone starts another take. One too short to hold any sound can't be decoded.
async function samples(takes) {
	const context = new OfflineAudioContext(1, 1, rate);
	const decoded = await Promise.allSettled(takes.map(async take => {
		await take.stopped;
		const audio = await context.decodeAudioData(await new Blob(take.chunks).arrayBuffer());
		return audio.getChannelData(0);
	}));
	const parts = decoded.filter(({ status }) => status === "fulfilled").map(({ value }) => value);
	if (!parts.length) throw decoded[0].reason;
	const pcm = new Int16Array(Math.min(rate * limit, parts.reduce((length, part) => length + part.length, 0)));
	let at = 0;
	for (const part of parts) {
		for (let i = 0; i < part.length && at < pcm.length; i++) pcm[at++] = Math.round(Math.max(-1, Math.min(1, part[i])) * 32767);
	}
	return pcm;
}

// The choice belongs to this device. Nothing saved means the system's default.
const saved = () => JSON.parse(localStorage.getItem("microphone"));
function save(microphone) {
	if (microphone) localStorage.setItem("microphone", JSON.stringify({ id: microphone.id, name: microphone.name }));
	else localStorage.removeItem("microphone");
}
const listInputs = async () => microphones(await navigator.mediaDevices.enumerateDevices());
const open = (deviceId) => navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, ...(deviceId && { deviceId }) } });
const close = (stream) => stream?.getTracks().forEach(track => track.stop());

// Opens the saved microphone, or the system's default while that one is not connected.
async function openSaved() {
	const microphone = saved();
	const stream = await open(microphone && { ideal: microphone.id });
	const inputs = await listInputs();
	const found = findMicrophone(inputs, microphone);
	if (!found || found.id === microphone.id) return { stream, inputs };
	// The browser gave it a new id. Names are only readable once a microphone is open.
	save(found);
	close(stream);
	return { stream: await open({ exact: found.id }).catch(() => open()), inputs };
}

export function dictation(input, updateAct) {
	const button = $("dictate");
	const status = $("voice-status");
	const wave = $("voice-wave");
	const bars = wave.querySelector("path");
	const picker = $("microphone-button");
	const menu = $("microphone-menu");
	let active;

	function show(label, action, icon) {
		const working = icon === "morph";
		status.textContent = label;
		button.title = action;
		button.setAttribute("aria-label", action);
		button.disabled = working || (!!label && !icon);
		button.querySelector(".morph").hidden = !working;
		button.querySelector("svg").toggleAttribute("hidden", working);
		if (!working) button.querySelector("use").setAttribute("href", "#i-" + (icon ?? "mic"));
		$("dictation").hidden = !label;
		wave.toggleAttribute("hidden", !bars.hasAttribute("d") || icon === "retry");
		renderMicrophones();
		updateAct();
	}

	// The recording row names the microphone in use when there is another to choose, or when the saved one is away.
	function renderMicrophones() {
		const choice = saved();
		const inputs = active?.inputs ?? [];
		const found = findMicrophone(inputs, choice);
		picker.hidden = active?.recorder?.state !== "recording" || (inputs.length < 2 && (!choice || !!found));
		if (picker.hidden) return menu.hidePopover();
		$("microphone-label").textContent = active.microphone;
		picker.setAttribute("aria-label", `Microphone: ${active.microphone}`);
		picker.title = active.microphone;
		const row = (name, chosen, microphone, hint) => {
			const item = el("button", "menu-item");
			item.type = "button";
			item.setAttribute("role", "radio");
			item.setAttribute("aria-checked", String(chosen));
			const text = el("span", "option-text");
			text.append(el("span", "", name));
			if (hint) text.append(el("small", "", hint));
			item.append(text, el("span", "option-check"));
			item.disabled = !!hint;
			item.onclick = () => {
				menu.hidePopover();
				if (!chosen) void change(microphone);
			};
			return item;
		};
		$("microphone-options").replaceChildren(
			row("System default", !choice, null),
			...inputs.map(input => row(input.name, input === found, input)),
			...(choice && !found ? [row(choice.name, true, choice, "Not connected")] : []),
		);
		$("microphone-hint").textContent = choice && !found ? "The system default records until it’s back." : "Remembered on this device.";
	}

	// Records the rest with another microphone. The first keeps recording until the second is open.
	async function change(microphone) {
		const clip = active;
		if (clip?.recorder?.state !== "recording") return;
		const request = clip.changing = {};
		const current = () => active === clip && clip.changing === request && !clip.finishing;
		save(microphone);
		if (microphone) clip.microphone = microphone.name;
		renderMicrophones();
		let stream;
		try {
			stream = await open(microphone && { exact: microphone.id });
			const inputs = await listInputs();
			if (!current()) return close(stream);
			const { recorder, stream: old } = clip;
			record(clip, stream);
			if (recorder.state === "recording") recorder.stop();
			close(old);
			Object.assign(clip, { inputs, choice: microphone });
			listen(clip);
		} catch {
			close(stream);
			if (!current()) return;
			save(clip.choice);
			toast(`Couldn’t switch to ${microphone?.name ?? "the system default"}.`, "alert");
		}
		clip.changing = null;
		clip.microphone = trackName(clip.stream.getAudioTracks()[0], clip.inputs);
		// Some phones end the first microphone when a second opens. Keep what it heard.
		if (clip.recorder.state === "recording") renderMicrophones();
		else finish(clip);
	}

	function record(clip, stream) {
		const recorder = new MediaRecorder(stream);
		const take = { chunks: [] };
		recorder.ondataavailable = event => take.chunks.push(event.data);
		recorder.onerror = () => {
			if (active !== clip || clip.recorder !== recorder) return;
			cancel();
			toast("Recording stopped. Check your microphone and try again.", "alert");
		};
		take.stopped = new Promise(resolve => {
			recorder.onstop = () => {
				resolve();
				if (active === clip && clip.recorder === recorder && (!clip.changing || clip.finishing)) finish(clip);
			};
		});
		recorder.start();
		clip.takes.push(take);
		Object.assign(clip, { recorder, stream });
	}

	function finish(clip) {
		release(clip);
		void transcribe(clip);
	}

	function listen(clip) {
		if (!clip.analyser || !clip.context) return;
		clip.source?.disconnect();
		// Firefox can't meter a microphone whose sample rate differs. The recording goes on without the wave moving.
		try {
			clip.source = clip.context.createMediaStreamSource(clip.stream);
			clip.source.connect(clip.analyser);
		} catch { /* MediaRecorder owns the recording. */ }
	}

	function meter(clip) {
		const analyser = clip.analyser = clip.context.createAnalyser();
		listen(clip);
		analyser.fftSize = 1024;
		const buffer = new Float32Array(analyser.fftSize);
		const width = parseFloat(getComputedStyle(wave).getPropertyValue("--column"));
		const levels = new Array(Math.ceil(width / 5)).fill(0);
		function draw() {
			analyser.getFloatTimeDomainData(buffer);
			let power = 0;
			for (const value of buffer) power += value * value;
			// Match the native meter: expand differences between syllables.
			const db = 10 * Math.log10(power / buffer.length);
			const level = Math.min(1, Math.max(0, (db + 55) / 52));
			levels.pop();
			levels.unshift(Math.round(12 * level * level));
			bars.setAttribute("d", levels.map((h, i) => `M${5 * i + 1.5} ${12 - h}v${3 + 2 * h}`).join(""));
		}
		draw();
		clip.meter = setInterval(draw, 40);
	}

	function release(clip) {
		clip.finishing = true;
		clearTimeout(clip.timer);
		clearInterval(clip.meter);
		clip.context?.close();
		clip.context = null;
		if (clip.recorder?.state === "recording") clip.recorder.stop();
		close(clip.stream);
	}

	function cancel() {
		if (!active) return;
		const clip = active;
		active = null;
		delete clip.draft.dictating;
		clip.abort.abort();
		release(clip);
		bars.removeAttribute("d");
		show("", "Dictate with Whisper");
	}

	async function transcribe(clip) {
		show("Transcribing", "Transcribing", "morph");
		try {
			clip.pcm ??= await samples(clip.takes);
			if (active !== clip) return;
			const signal = AbortSignal.any([clip.abort.signal, AbortSignal.timeout(60000)]);
			const { text } = await api("POST", "/dictation", clip.pcm, signal);
			if (active !== clip) return;
			if (state.current.draft !== clip.draft) return cancel();
			if (!text) throw new Error("No transcript received.");
			cancel();
			input.value += (input.value && !/\s$/.test(input.value) ? " " : "") + text;
			input.dispatchEvent(new Event("input"));
			input.scrollTop = input.scrollHeight;
			if (matchMedia("(hover: hover)").matches) input.focus();
		} catch (error) {
			if (active !== clip) return;
			if (!clip.pcm || (error.status >= 400 && error.status < 500)) cancel();
			else show("Retry dictation", "Retry dictation", "retry");
			toast(clip.pcm ? error.message : "Couldn’t read the recording. Try again.", "alert");
		}
	}

	async function begin() {
		if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.OfflineAudioContext) {
			return toast("Dictation needs a browser with microphone access over HTTPS.", "alert");
		}
		const draft = state.current.draft;
		if (!localStorage.getItem("whisper")) {
			if (!await confirmAction({ title: "dictate with Whisper?", text: "Cloudflare transcribes up to two minutes of audio at a time. Review the draft before sending it to your agent.", ok: "Start recording" })) return;
			if (draft !== state.current.draft || button.hidden) return;
			localStorage.setItem("whisper", "1");
		}
		const clip = active = { draft, takes: [], abort: new AbortController() };
		draft.dictating = true;
		show("Microphone access…", "Waiting for microphone");
		// Open on the user gesture. Metering is optional; MediaRecorder owns the recording.
		if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
			try { clip.context = new AudioContext(); } catch { /* Keep the accessible status. */ }
		}
		try {
			Object.assign(clip, await openSaved());
			if (active !== clip) return release(clip);
			if (document.hidden) return cancel();
			clip.choice = saved();
			clip.microphone = trackName(clip.stream.getAudioTracks()[0], clip.inputs);
			record(clip, clip.stream);
			clip.timer = setTimeout(() => release(clip), limit * 1000);
			if (clip.context) meter(clip);
			show("Recording", "Finish dictation", "check");
		} catch (error) {
			if (active !== clip) return;
			cancel();
			toast(error.name === "NotAllowedError" ? "Allow microphone access in your browser settings to dictate." : "Couldn’t start recording. Check your microphone.", "alert");
		}
	}

	button.onclick = () => {
		if (!active) void begin();
		else if (active.pcm) void transcribe(active);
		else release(active);
	};
	$("discard").onclick = cancel;
	anchorPopover(menu, picker, "end");
	navigator.mediaDevices?.addEventListener?.("devicechange", async () => {
		const clip = active;
		if (clip?.recorder?.state !== "recording") return;
		const inputs = await listInputs();
		if (active !== clip) return;
		clip.inputs = inputs;
		renderMicrophones();
	});
	window.addEventListener("pagehide", cancel);
	document.addEventListener("visibilitychange", () => {
		if (document.hidden && active && (!active.recorder || active.recorder.state === "recording")) cancel();
	});
	return {
		cancel,
		available(enabled) {
			if (!enabled) cancel();
			button.hidden = !enabled;
			if (!active) button.disabled = !!state.current.sending;
		},
	};
}
