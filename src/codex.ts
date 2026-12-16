// The subset of Codex app-server notifications that goes into a tiny-harness transcript. Never
// forward raw protocol messages: they can contain the whole history or private reasoning.
type Item =
	| { type: "agentMessage"; text: string; phase: "commentary" | "partial_answer" | "final_answer" | null }
	| { type: "commandExecution"; id: string; command: string; aggregatedOutput: string | null; status: string; exitCode: number | null }
	| { type: "contextCompaction" };

type Notification =
	| { method: "item/started" | "item/completed"; params: { item: Item } }
	| { method: "item/agentMessage/delta"; params: { delta: string } }
	| { method: "turn/completed"; params: { turn: { status: string; durationMs: number | null; error: { message: string } | null } } };

// One instance per turn. The page replaces live deltas with each complete message, while parent
// threads read only the final answer from the result. A failing command isn't a failing turn.
export class CodexTranscript {
	private answer?: string;

	accept({ method, params }: Notification): Record<string, unknown> | undefined {
		if (method === "turn/completed") {
			const { status, error, durationMs } = params.turn;
			if (status !== "completed") throw new Error(error?.message ?? `Codex turn ${status}.`);
			return { type: "result", result: this.answer, duration_ms: durationMs };
		}
		if (method === "item/agentMessage/delta") {
			return { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: params.delta } } };
		}
		const { item } = params;
		if (method === "item/started") {
			if (item.type === "agentMessage") return { type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } };
			if (item.type === "commandExecution") {
				const block = { type: "tool_use", id: item.id, name: "Bash", input: { command: item.command } };
				return { type: "assistant", message: { role: "assistant", content: [block] } };
			}
		}
		if (method === "item/completed") {
			if (item.type === "agentMessage") {
				if (!item.phase || item.phase === "final_answer") this.answer = item.text;
				return { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: item.text }] } };
			}
			if (item.type === "commandExecution") {
				const failed = item.status !== "completed" || (item.exitCode !== null && item.exitCode !== 0);
				const block = { type: "tool_result", tool_use_id: item.id, content: item.aggregatedOutput ?? "", is_error: failed };
				return { type: "user", message: { role: "user", content: [block] } };
			}
			if (item.type === "contextCompaction") return { type: "system", subtype: "compact_boundary" };
		}
	}
}
