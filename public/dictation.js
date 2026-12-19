import { api } from "./api.js";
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
	const time = $("voice-time");
	let active;

	function show(label, action, icon) {
		status.textContent = label;
		button.title = action;
		button.setAttribute("aria-label", action);
		button.disabled = !!label && !icon;
		button.querySelector("use").setAttribute("href", "#i-" + (icon ?? "mic"));
		$("dictation").hidden = !label;
		time.textContent = "";
		updateAct();
	}

	function release(clip) {
		clearInterval(clip.timer);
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
		show("", "Dictate with Whisper");
	}

	async function transcribe(clip) {
		show("Transcribing…", "Transcribing");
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
		try {
			clip.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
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
			const start = performance.now();
			show("Recording", "Finish dictation", "check");
			const tick = () => {
				const left = limit - Math.floor((performance.now() - start) / 1000);
				if (left <= 0) return release(clip);
				time.textContent = Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0");
			};
			clip.timer = setInterval(tick, 250);
			tick();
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
