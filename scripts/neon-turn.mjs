// Only this process and Antigravity see the private home. The sole project tool is a remote MCP server.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [dir, effort, serverUrl, conversation] = process.argv.slice(2);
const { prompt, text } = JSON.parse(readFileSync(0, "utf8"));
// Share the signed-in home, never another turn's MCP destination.
const config = `${dir}/.agents`;
mkdirSync(`${config}/agents`, { recursive: true });
writeFileSync(`${config}/agents/tiny.md`, `---
name: tiny
description: Work in a tiny-harness project through its remote shell.
excludeDefaultComponents: true
tools: []
subagent: false
---
${prompt}`);
// Eager MCP tools are registered separately from built-in tools in the agent definition.
writeFileSync(`${config}/mcp_config.json`, JSON.stringify({ mcpServers: { tiny: { serverUrl, tools: { bash: { eager: true } } } } }));
const settings = {
	useG1Credits: false,
	permissions: { allow: ["mcp(tiny/bash)"], deny: ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)"] },
};
const cli = spawn("agy", ["--agent", "tiny", "--model", `gemini-4-neon-${effort}`, "--disable-slash-commands",
	"--settings", JSON.stringify(settings), "--input-format", "stream-json", "--output-format", "stream-json",
	...(conversation ? ["--conversation", conversation] : [])], { cwd: dir, stdio: ["pipe", "pipe", "ignore"] });
const exited = once(cli, "exit");
process.once("SIGTERM", () => cli.kill("SIGTERM"));
cli.stdin.on("error", () => cli.kill());
cli.stdin.end(JSON.stringify({ event: "user", message: { content: text } }) + "\n");

// The shell gateway records commands. Never forward CLI diagnostics, reasoning or account data.
const emit = event => console.log(JSON.stringify(event));
let partial = "", complete = false;
for await (const line of createInterface({ input: cli.stdout })) {
	const { event, conversation_id, step_update: step, result } = JSON.parse(line);
	if (event === "init") {
		if (!conversation_id || (conversation && conversation_id !== conversation)) {
			cli.kill();
			break;
		}
		emit({ type: "system", subtype: "init", model: "neon", session_id: conversation_id });
	} else if (event === "step_update" && step.step_type === "agent_response") {
		if (!partial && step.text_delta && step.state !== "DONE") {
			emit({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } });
		}
		partial += step.text_delta ?? "";
		if (step.state === "DONE") {
			if (partial.trim()) emit({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: partial }] } });
			partial = "";
		} else if (step.text_delta) {
			emit({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: step.text_delta } } });
		}
	} else if (event === "result") {
		if (result.status === "SUCCESS") {
			complete = true;
			emit({ type: "result", result: result.response, duration_ms: Math.round(result.duration_seconds * 1000) });
		} else if (/quota|resource.exhausted|rate limit/i.test(result.error)) process.exitCode = 10;
		else if (/unauthenticated|authentication|sign in|invalid.grant/i.test(result.error)) process.exitCode = 11;
		else if (/model.*(unavailable|unknown|not found|not available)|unknown model/i.test(result.error)) process.exitCode = 12;
	}
}
const [code] = await exited;
if (!complete || code !== 0) process.exitCode ??= 1;
