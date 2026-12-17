// Run in the owner's private Codex home. Project commands go through the session's MCP
// tool, never a local shell. Only completed messages and the resume ID leave this process.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [model, effort, url, conversation] = process.argv.slice(2);
const { prompt, text } = JSON.parse(readFileSync(0, "utf8"));
const started = Date.now();
const cli = spawn("codex", ["exec", "--json", "--skip-git-repo-check", "--trust", "--sandbox", "read-only",
	"--model", model, "-c", `model_reasoning_effort="${effort}"`, "-c", `developer_instructions=${JSON.stringify(prompt)}`,
	"-c", `mcp_servers.tiny.url=${JSON.stringify(url)}`, "-c", "mcp_servers.tiny.required=true",
	"-c", 'mcp_servers.tiny.default_tools_approval_mode="approve"', "-c", "mcp_servers.tiny.tool_timeout_sec=130",
	"-c", 'web_search="disabled"', ...["shell_tool", "view_image", "apps", "plugins", "multi_agent", "multi_agent_v2",
		"image_generation", "browser_use", "computer_use", "hooks"].flatMap(feature => ["--disable", feature]),
	...(conversation ? ["resume", conversation] : []), "-"], { stdio: ["pipe", "pipe", "ignore"] });
const exited = once(cli, "exit");
process.once("SIGTERM", () => cli.kill("SIGTERM"));
cli.stdin.on("error", () => cli.kill());
cli.stdin.end(text);

const emit = event => console.log(JSON.stringify(event));
let thread, answer, complete = false;
for await (const line of createInterface({ input: cli.stdout })) {
	const event = JSON.parse(line);
	if (event.type === "thread.started") {
		thread = event.thread_id;
		if (!thread || (conversation && thread !== conversation)) {
			cli.kill();
			break;
		}
		emit({ type: "system", subtype: "init", model, session_id: thread });
	} else if (thread && event.type === "item.completed" && event.item.type === "agent_message") {
		answer = event.item.text;
		emit({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: answer }] } });
	} else if (event.type === "turn.completed" && answer) {
		complete = true;
		emit({ type: "result", result: answer, duration_ms: Date.now() - started });
	} else if (event.type === "turn.failed") {
		const error = event.error.message;
		if (/usage limit|quota|rate limit/i.test(error)) process.exitCode = 10;
		else if (/unauthorized|401|sign in|refresh token|log in again/i.test(error)) process.exitCode = 11;
		else if (/model.*(available|unknown|not found|not supported|access)/i.test(error)) process.exitCode = 12;
	}
}
const [code] = await exited;
if (!complete || code !== 0) process.exitCode ??= 1;
