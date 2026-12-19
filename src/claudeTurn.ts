import { originPrompt, SYSTEM_PROMPT } from "./prompt.ts";
import type { Preferences } from "./providers.ts";
import { TITLE_PROMPT } from "./title.ts";

export const ANTHROPIC_HOST = "anthropic.internal";
export const CLAUDE_ENV = {
	ANTHROPIC_BASE_URL: `http://${ANTHROPIC_HOST}`,
	CLAUDE_CODE_OAUTH_TOKEN: "placeholder",
	CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
	CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
	// A cold thread may need to start two machines before the start request returns.
	BASH_DEFAULT_TIMEOUT_MS: "600000",
};

export const CLAUDE_TITLE = ["claude", "-p", "--model", "haiku", "--output-format", "json", "--no-session-persistence",
	"--tools", "", "--disable-slash-commands", "--strict-mcp-config", "--setting-sources", "", "--system-prompt", TITLE_PROMPT];

// A saved workspace may already hold the conversation, even if the last launch lost its receipt.
const RESUME = `
session=$1; shift
if find "$HOME/.claude/projects" -name "$session.jsonl" 2>/dev/null | grep -q .; then mode=--resume; else mode=--session-id; fi
exec "$@" "$mode" "$session"`;

// The detached turn owns stdin, so a Worker restart doesn't close Claude's input stream.
// Only Claude's replay of a UUID confirms delivery. Anything left when it exits is still pending.
export const CLAUDE_TURN = String.raw`
import { spawn } from 'node:child_process';
import { readSync, watch } from 'node:fs';
import { createInterface } from 'node:readline';

const [file, ...args] = process.argv.slice(1);
const cli = spawn('claude', args, { stdio: ['pipe', 'pipe', 'inherit'] });
process.once('SIGTERM', () => cli.kill());
cli.once('exit', code => { process.exitCode = code ?? 1; });
cli.stdin.on('error', () => cli.kill());

// fd 0 is the turn's append-only input file. Start watching before the first read.
function feed() {
  for (;;) {
    const buffer = Buffer.allocUnsafe(65536);
    const size = readSync(0, buffer);
    if (!size) return;
    cli.stdin.write(buffer.subarray(0, size));
  }
}
const watcher = watch(file, feed);
feed();
for await (const line of createInterface({ input: cli.stdout })) {
  const event = JSON.parse(line);
  if (event.type === 'result') {
    watcher.close();
    if (!cli.stdin.writableEnded) cli.stdin.end();
  }
  if (event.type === 'user' && event.isReplay) {
    console.log(JSON.stringify({ type: 'tiny.delivered', id: event.uuid }));
  } else if (event.type !== 'command_lifecycle') console.log(line);
}
watcher.close();
`;

export function claudeInput(text: string, images?: string[], uuid?: string) {
	const blocks: unknown[] = images?.map(data => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })) ?? [];
	if (images && text.trim()) blocks.push({ type: "text", text });
	return JSON.stringify({ type: "user", uuid, message: { role: "user", content: images ? blocks : text } }) + "\n";
}

export function claudeCommand(session: string, dir: string, { model, effort }: Preferences, machine: { cpu: number; memory: number }, instructions?: string, origin?: "schedule" | "thread", shell?: string) {
	const capacity = `\nThis machine has ${machine.cpu} vCPU and ${machine.memory} GiB RAM. Limit test workers and parallel builds to fit, even if the host reports more cores.\n`;
	const prompt = SYSTEM_PROMPT + capacity + originPrompt(origin) + (shell ? "\nUse mcp__tiny__bash for Bash. Each call starts in /workspace and has 110 seconds." : "");
	return [
		"bash", "-c", RESUME, "resume", session, "node", "--input-type=module", "-e", CLAUDE_TURN, `${dir}/input`,
		"-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
		"--input-format", "stream-json", "--replay-user-messages",
		"--tools", shell ? "" : "Bash",
		...(shell ? ["--mcp-config", JSON.stringify({ mcpServers: { tiny: { type: "http", url: shell } } })] : []),
		"--system-prompt", instructions ? `${prompt}\n# Project instructions\n\n${instructions}` : prompt,
		"--setting-sources", "", "--strict-mcp-config", "--permission-mode", "bypassPermissions",
		"--model", model, "--effort", effort,
	];
}
