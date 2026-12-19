// A scripted Responses endpoint for the isolated Codex checks, never a proxy to a model.
import { createServer } from "node:http";
import { json } from "node:stream/consumers";

export const command = "printf 'from the shell' > note.txt && cat note.txt";

export async function fixture(resuming = false, workspace) {
	const requests = [];
	let mainRequests = 0;
	const firstDelta = Promise.withResolvers();
	const server = createServer(async (req, res) => {
		const reject = () => res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "Fixture rejected request" } }));
		if (workspace && req.url.startsWith("/mcp") && !req.headers.authorization) return workspace(req, res);
		if (req.method !== "POST" || req.url !== "/v1/responses" || req.headers.authorization) return reject();
		const request = await json(req);
		requests.push(request);
		const { model, input } = request;
		const history = input.filter((item) => item.role === "assistant" || item.role === "user").map((item) => item.content[0].text);
		const title = workspace && history.at(-1) === "Name this session";
		if (model !== (workspace ? "gpt-6.3-astra" : "gpt-5.4") || request.reasoning?.effort !== (title ? "low" : "high") || request.store !== false || request.stream !== true) return reject();
		const sibling = workspace && input.some(item => item.role === "user" && item.content.some(part => part.text === "Sibling question"));
		const n = title ? 0 : sibling ? (input.at(-1).call_id ? 2 : 1) : ++mainRequests + (resuming ? 2 : 0);
		if (!sibling && n === 1 && history.at(-1) !== "First question") return reject();
		if (n === 2 && (input.at(-1).call_id !== "call_1" || !JSON.stringify(input.at(-1).output)?.includes("from the shell"))) return reject();
		if (n === 3 && history.slice(-3).join("\n") !== "First question\nFirst reply 🐝\nFollow-up") return reject();
		if (n > 3 && !(workspace && n === 4 && history.at(-1) === "Different follow-up")) return reject();
		const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const response = { id: `resp_${requests.length}`, model };
		send("response.created", { response });
		if (n === 1) {
			const item = workspace
				? { type: "custom_tool_call", id: "ctc_1", call_id: "call_1", namespace: "functions", name: "exec", input: `text(await tools.mcp__tiny__bash(${JSON.stringify({ command: sibling ? "pwd" : command })}))` }
				: { type: "function_call", id: "fc_1", call_id: "call_1", name: "exec_command", arguments: JSON.stringify({ cmd: command }) };
			send("response.output_item.done", { item, output_index: 0 });
		} else {
			const item = { type: "message", id: `msg_${n}`, role: "assistant", phase: "final_answer", content: [] };
			const words = title ? ["Check the shell"] : sibling ? ["Sibling reply"] : n === 2 ? ["First ", "reply 🐝"] : ["Second ", "reply"];
			send("response.output_item.added", { item, output_index: 0 });
			for (const delta of words) {
				send("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta });
				// A runner buffering until the final answer cannot pass this check.
				if (n === 2 && !workspace) await firstDelta.promise;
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
