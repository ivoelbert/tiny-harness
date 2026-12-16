// A scripted Responses endpoint for the isolated Codex checks, never a proxy to a model.
import { createServer } from "node:http";
import { json } from "node:stream/consumers";

export const command = "printf 'from the shell' > note.txt && cat note.txt";

export async function fixture(resuming = false) {
	const requests = [];
	const firstDelta = Promise.withResolvers();
	const server = createServer(async (req, res) => {
		const reject = () => res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "Fixture rejected request" } }));
		if (req.method !== "POST" || req.url !== "/v1/responses" || req.headers.authorization) return reject();
		const request = await json(req);
		requests.push(request);
		const { model, input } = request;
		if (model !== "gpt-5.4" || request.reasoning?.effort !== "high" || request.store !== false || request.stream !== true) return reject();
		const history = input.filter((item) => item.role === "assistant" || item.role === "user").map((item) => item.content[0].text);
		const n = requests.length + (resuming ? 2 : 0);
		if (n === 1 && history.at(-1) !== "First question") return reject();
		if (n === 2 && (input.at(-1).call_id !== "call_1" || !input.at(-1).output?.includes("from the shell"))) return reject();
		if (n === 3 && history.slice(-3).join("\n") !== "First question\nFirst reply 🐝\nFollow-up") return reject();
		if (n > 3) return reject();
		const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const response = { id: `resp_${n}`, model };
		send("response.created", { response });
		if (n === 1) {
			const item = { type: "function_call", id: "fc_1", call_id: "call_1", name: "exec_command", arguments: JSON.stringify({ cmd: command }) };
			send("response.output_item.done", { item, output_index: 0 });
		} else {
			const item = { type: "message", id: `msg_${n}`, role: "assistant", phase: "final_answer", content: [] };
			const words = n === 2 ? ["First ", "reply 🐝"] : ["Second ", "reply"];
			send("response.output_item.added", { item, output_index: 0 });
			for (const delta of words) {
				send("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta });
				// A runner buffering until the final answer cannot pass this check.
				if (n === 2) await firstDelta.promise;
			}
			item.content.push({ type: "output_text", text: words.join("") });
			send("response.output_item.done", { item, output_index: 0 });
		}
		send("response.completed", { response: { ...response, status: "completed" } });
		res.end();
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { requests, firstDelta, server, port: String(server.address().port) };
}
