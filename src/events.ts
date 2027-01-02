// All runners write one JSON object per line. Only this boundary needs to know the
// transcript format shared by old disks, the event log and installed clients.
import type { Provider } from "./providers";

export type Line = { text: string; end: number };

// Splits a byte stream into lines and reports the absolute byte offset just past each line,
// so a reader that stops can resume exactly after the last line it handled.
export class LineReader {
	private buffer = new Uint8Array(0);
	private readonly decoder = new TextDecoder();
	// The absolute offset of buffer[0] in the file.
	private offset: number;

	constructor(startOffset: number) {
		this.offset = startOffset;
	}

	push(chunk: Uint8Array): Line[] {
		const scanFrom = this.buffer.length;
		const data = new Uint8Array(scanFrom + chunk.length);
		data.set(this.buffer);
		data.set(chunk, scanFrom);

		const lines: Line[] = [];
		let start = 0;
		for (let i = scanFrom; i < data.length; i++) {
			if (data[i] !== 10) continue;
			lines.push({ text: this.decoder.decode(data.subarray(start, i)), end: this.offset + i + 1 });
			start = i + 1;
		}
		this.buffer = data.slice(start);
		this.offset += start;
		return lines;
	}
}

type Output =
	| { kind: "skip" }
	| { kind: "receipt"; id: string }
	| { kind: "live"; json: string }
	| { kind: "store"; json: string; conversation?: string; failed?: boolean };

// Private clients report just their own conversation, never raw notifications from the
// shared account. Older clients embedded in snapshots already write the replay format.
function transcript(event: Record<string, unknown>): Record<string, unknown> {
	switch (event.type) {
		case "tiny.open": return { type: "system", subtype: "init", session_id: event.conversation, model: event.model };
		case "tiny.start": return { type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } };
		case "tiny.delta": return { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: event.text } } };
		case "tiny.text": return { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: event.text }] } };
		case "tiny.result": return { type: "result", result: event.result, duration_ms: event.durationMs };
		case "tiny.compacted": return { type: "system", subtype: "compact_boundary" };
		case "tiny.usage": return { type: "harness.usage", rate_limit_info: { unifiedWindows: event.windows } };
		default: return event;
	}
}

export function shellCall(id: string, command: string, description?: string) {
	return { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", name: "Bash", id, input: { command, ...(description && { description }) } }] } };
}

export function shellResult(id: string, content: string, failed: boolean) {
	return { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: failed }] } };
}

export function turnOutput(line: string, provider: Provider): Output {
	if (!line.trim()) return { kind: "skip" };
	let raw;
	try {
		raw = JSON.parse(line);
	} catch {
		// Some CLI startup failures are plain text.
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		return { kind: "store", json: JSON.stringify({ type: "harness.notice", message: line.slice(0, 2000) }) };
	}
	if (raw.type === "tiny.delivered" && typeof raw.id === "string") return { kind: "receipt", id: raw.id };
	const event = transcript(raw);
	switch (classify(event)) {
		case "skip": return { kind: "skip" };
		case "live": return { kind: "live", json: event === raw ? line : JSON.stringify(event) };
	}
	if (event.type === "rate_limit_event" || event.type === "harness.usage") {
		event.provider = provider;
		// A replay of an older session must not replace a more recent plan reading.
		event.written_at ??= new Date().toISOString();
	}
	const output: Output = { kind: "store", json: toStored(event) };
	if (event.type === "system" && event.subtype === "init" && typeof event.session_id === "string") output.conversation = event.session_id;
	if (event.type === "result" && event.is_error === true) output.failed = true;
	return output;
}

// What the session does with an event:
// "store" keeps it in the session's log, "live" only forwards it to open pages, "skip" drops it.
export type Disposition = "store" | "live" | "skip";

export function classify(event: { type?: unknown; subtype?: unknown }): Disposition {
	// Only the authenticated gateways issue and settle cards. Never replay one from CLI output.
	if (event.type === "harness.connection" || event.type === "harness.connection_answer") return "skip";
	if (event.type === "harness.approval" || event.type === "harness.approval_answer") return "skip";
	if (event.type === "harness.secret" || event.type === "harness.secret_answer") return "skip";
	if (event.type === "harness.mac" || event.type === "harness.mac_request" || event.type === "harness.mac_answer") return "skip";
	if (event.type === "harness.preview" || event.type === "harness.preview_ended") return "skip";
	if (event.type === "harness.tool" || event.type === "harness.tool_answer") return "skip";
	if (["harness.ask", "harness.ask_answer", "harness.wait", "harness.path", "harness.lanes", "harness.flow", "harness.started"].includes(event.type as string)) return "skip";
	if (event.type === "stream_event") return "live";
	// Progress reports. "status" says when Claude Code is summarizing a long conversation, which the page shows.
	if (event.type === "system" && event.subtype === "status") return "live";
	if (event.type === "system" && event.subtype === "thinking_tokens") return "skip";
	return "store";
}

const MAX_STORED_BYTES = 1_000_000;
const INIT_FIELDS = ["type", "subtype", "session_id", "model", "tools", "claude_code_version", "cwd"];

// Returns the JSON to store for an event. The init event lists every setting of the run, so only the
// fields the page uses are kept. An event too large for one row is replaced by a note saying so.
export function toStored(event: Record<string, unknown>): string {
	if (event.type === "system" && event.subtype === "init") {
		return JSON.stringify(Object.fromEntries(INIT_FIELDS.filter((key) => key in event).map((key) => [key, event[key]])));
	}
	// Claude Code sends a tool's output twice: in message.content, as the model receives it, and raw in
	// tool_use_result. For a picture the raw copy is the larger one, so only the model's copy is kept.
	const { tool_use_result: _raw, ...kept } = event;
	const json = JSON.stringify(kept);
	if (json.length <= MAX_STORED_BYTES) return json;
	if (event.type === "user") {
		const trimmed = JSON.stringify({ ...kept, message: withoutLargeResults(kept.message) });
		if (trimmed.length <= MAX_STORED_BYTES) return trimmed;
	}
	return JSON.stringify({ type: "harness.notice", message: `An event of type ${String(event.type)} was too large to keep (${json.length} characters).` });
}

// Replaces what each tool returned with a line saying what it was, so the tool call still shows a result.
function withoutLargeResults(message: unknown): unknown {
	const content = (message as { content?: unknown } | null)?.content;
	if (!Array.isArray(content)) return message;
	return {
		...(message as object),
		content: content.map((block) => {
			if (block?.type !== "tool_result") return block;
			const size = `${(JSON.stringify(block.content ?? "").length / 1_000_000).toFixed(1)} MB`;
			const picture = Array.isArray(block.content) && block.content.some((part: { type?: unknown }) => part?.type === "image");
			const text = picture ? `The agent saw a picture here. It is too large to keep in this log (${size}).` : `This output is too large to keep in this log (${size}).`;
			return { ...block, content: [{ type: "text", text }] };
		}),
	};
}
