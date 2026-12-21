import { reserve } from "./spending";

// Both clients send mono signed 16-bit little-endian PCM at 16 kHz. That makes
// duration exact before inference and keeps arbitrary media containers out.
const SECOND = 16_000 * 2;
const MAX = 120 * SECOND;

function wave(pcm: ArrayBuffer) {
	const bytes = new Uint8Array(44 + pcm.byteLength);
	const header = new DataView(bytes.buffer);
	bytes.set(new TextEncoder().encode("RIFF    WAVEfmt "));
	header.setUint32(4, bytes.length - 8, true);
	header.setUint32(16, 16, true);
	header.setUint16(20, 1, true);
	header.setUint16(22, 1, true);
	header.setUint32(24, SECOND / 2, true);
	header.setUint32(28, SECOND, true);
	header.setUint16(32, 2, true);
	header.setUint16(34, 16, true);
	bytes.set(new TextEncoder().encode("data"), 36);
	header.setUint32(40, pcm.byteLength, true);
	bytes.set(new Uint8Array(pcm), 44);
	// Keep each spread below the runtime’s argument limit.
	let binary = "";
	for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
	return btoa(binary);
}

export async function dictate(request: Request, env: Env, user: string) {
	const size = Number(request.headers.get("content-length"));
	if (request.headers.get("content-type") !== "audio/pcm" || !Number.isInteger(size) || size <= 0 || size > MAX || size % 2) {
		return { status: 400, error: "Use a recording of up to two minutes." };
	}
	const states = await env.REGISTRY.getByName(user).planStates(user);
	if (!Object.values(states).some(plan => plan?.state === "connected")) {
		return { status: 403, error: "Connect an AI provider before dictating." };
	}
	const pcm = await request.arrayBuffer();
	if (pcm.byteLength !== size || size < SECOND / 4) return { status: 400, error: "That recording was too short. Try again." };
	if (!await env.ACCOUNTS.getByName("main").reserveDictation(Math.ceil(size / SECOND))) {
		return { status: 429, error: "The shared dictation limit has been reached. Try again after midnight UTC." };
	}
	const reason = await reserve(env, { dictation: true });
	if (reason) return { status: 429, error: reason };
	try {
		const result = await env.AI.run("@cf/openai/whisper-large-v3-turbo", {
			audio: wave(pcm), task: "transcribe", vad_filter: true, condition_on_previous_text: false,
		});
		const text = result.text?.trim();
		if (!text) return { status: 422, error: "No speech detected. Check your microphone and try again." };
		return { status: 200, text };
	} catch {
		return { status: 502, code: "transcription-failed", error: "Couldn’t transcribe the recording. Try again." };
	}
}
