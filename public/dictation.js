import { api } from "./api.js";
import { openMicrophone } from "./microphones.js";
import { state } from "./state.js";
import { $, toast, confirmAction } from "./ui.js";

const rate = 16000;
const limit = 120;

// MediaRecorder uses the browser's own codec. Decode locally so Safari and
// Chromium send exactly the same mono PCM, regardless of input sample rate.
async function samples(chunks) {
	const context = new OfflineAudioContext(1, 1, rate);
	const audio = await context.decodeAudioData(await new Blob(chunks).arrayBuffer());
	const mono = audio.getChannelData(0).subarray(0, rate * limit);
	return Int16Array.from(mono, value => Math.round(Math.max(-1, Math.min(1, value)) * 32767));
}

export function dictation(input, updateAct) {
	const button = $("dictate");
	const status = $("voice-status");
	const wave = $("voice-wave");
	const bars = wave.querySelector("path");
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
		updateAct();
	}

	function meter(clip) {
		const analyser = clip.context.createAnalyser();
		clip.context.createMediaStreamSource(clip.stream).connect(analyser);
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
		clearTimeout(clip.timer);
		clearInterval(clip.meter);
		clip.context?.close();
		clip.context = null;
		if (clip.recorder?.state === "recording") clip.recorder.stop();
		clip.stream?.getTracks().forEach(track => track.stop());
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
			clip.pcm ??= await samples(clip.chunks);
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
		const clip = active = { draft, chunks: [], abort: new AbortController() };
		draft.dictating = true;
		show("Microphone access…", "Waiting for microphone");
		// Open on the user gesture. Metering is optional; MediaRecorder owns the recording.
		if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
			try { clip.context = new AudioContext(); } catch { /* Keep the accessible status. */ }
		}
		try {
			clip.stream = await openMicrophone();
			if (active !== clip) return release(clip);
			if (document.hidden) return cancel();
			const recorder = clip.recorder = new MediaRecorder(clip.stream);
			recorder.ondataavailable = event => clip.chunks.push(event.data);
			recorder.onerror = () => {
				if (active !== clip) return;
				cancel();
				toast("Recording stopped. Check your microphone and try again.", "alert");
			};
			recorder.onstop = () => {
				if (active !== clip) return;
				release(clip);
				void transcribe(clip);
			};
			recorder.start();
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
