import { originPrompt, projectPrompt, SYSTEM_PROMPT } from "./prompt.ts";
import { CLAUDE_TITLE_MODEL, claudeModel, type Preferences } from "./providers.ts";
import { TITLE_PROMPT } from "./title.ts";

// Restricted mode also confines @file references. Disabling built-in tools alone
// still lets a prompt attach files from the private home, even on a title request.
const ISOLATE = ["--restricted", "--tools", "", "--disable-slash-commands", "--strict-mcp-config", "--permission-prompts", "none"];
export const CLAUDE_TITLE = ["claude", "-p", "--model", CLAUDE_TITLE_MODEL, "--output-format", "json", "--no-session-persistence",
	...ISOLATE, "--system-prompt", TITLE_PROMPT];

export const CLAUDE_STATUS = `set -o pipefail
claude auth status | jq -e '.loggedIn == true and .authMethod == "claude.ai" and .apiProvider == "firstParty"' >/dev/null`;

// Run the stock login before the browser opens. Only its sign-in link
// leaves stdout. A one-shot ttyd connection pastes a line straight to stdin,
// even if the phone suspended the app while the person was at claude.ai.
export const CLAUDE_LOGIN = `
set -e
cd "$XDG_RUNTIME_DIR"
rm -f input link signed-in failed submitted
mkfifo -m 600 input
setsid bash -c '
    exec 3<>input
    timeout 10m claude auth login <&3 | {
        grep -m1 -o "^https://claude[.]ai/oauth/authorize?[^[:space:]]*" > link
        cat >/dev/null
    }
    if [ "\${PIPESTATUS[0]}" = 0 ]; then touch signed-in; else touch failed; fi
' </dev/null >/dev/null 2>&1 &
setsid timeout 10m ttyd -W -o -m 1 -b "$1" bash -c '
    stty -echo && echo ready && head -n 1 > input && touch submitted
' </dev/null >/dev/null 2>&1 &
for _ in $(seq 200); do
    if [ -s link ] && curl -fsS "http://localhost:7681$1/token" >/dev/null; then
        cat link
        rm link
        exit 0
    fi
    test ! -f failed || exit 1
    sleep 0.1
done
exit 1`;

export const CLAUDE_CHECK = `
cd "$XDG_RUNTIME_DIR" || exit 1
if [ -f failed ]; then exit 1; fi
if [ ! -f signed-in ]; then
    # A truncated paste may leave the CLI waiting for a second line.
    if [ -f submitted ] && [ "$(( $(date +%s) - $(stat -c %Y submitted) ))" -ge 45 ]; then exit 1; fi
    echo pending
    exit 0
fi
rm -f signed-in input submitted
${CLAUDE_STATUS}`;

// The full terminal remains available for older clients and the CLI's other
// built-in authentication choices.
export const TERMINAL = `
set -e
rm -f /run/agent/signed-in
setsid timeout 9m ttyd -W -o -m 1 -b "$1" -t disableReconnect=true -t fontSize=14 bash -c '
	echo "Press Return to run claude auth login, or type claude to open the full CLI."
	read -r mode
	if [ "$mode" = claude ]; then claude; else claude auth login; fi &&
	touch /run/agent/signed-in &&
	echo "Return to tiny-harness and check the connection." && sleep 480
' </dev/null >/dev/null 2>&1 &
for _ in $(seq 50); do
	curl -fsS "http://localhost:7681$1/token" >/dev/null && exit 0
	sleep 0.1
done
exit 1`;

// The CLI appends to a UUID-named transcript. Pin an exact prefix for each fork,
// verify it before copying, and resume the copy under its new filename. No history
// from a workspace is ever imported or executed here.
export const CLAUDE_HISTORY = String.raw`
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const [source, point] = process.argv.slice(2);
if (!/^[a-f0-9-]{36}$/.test(source)) process.exit(1);
const path = id => process.env.HOME + "/.claude/projects/-agent/" + id + ".jsonl";
const bytes = readFileSync(path(source));
const prefix = point ? bytes.subarray(0, Number(point.split(":")[0])) : bytes;
if (prefix.at(-1) !== 10) process.exit(1);
const marker = prefix.length + ":" + createHash("sha256").update(prefix).digest("hex");
if (!point) console.log(marker);
else {
  if (marker !== point) process.exit(1);
  const child = randomUUID();
  writeFileSync(path(child), prefix, { flag: "wx", mode: 0o600 });
  console.log(child);
}`;

// The detached turn owns stdin, so a Worker restart doesn't close Claude's input stream.
// Only Claude's replay of a UUID confirms delivery. Anything left when it exits is still pending.
export const CLAUDE_TURN = String.raw`
import { spawn } from 'node:child_process';
import { readSync, watch } from 'node:fs';
import { createInterface } from 'node:readline';

const [file, ...args] = process.argv.slice(1);
const cli = spawn('claude', args, { stdio: ['pipe', 'pipe', 'ignore'] });
process.once('SIGTERM', () => cli.kill());
cli.once('exit', code => { process.exitCode ||= code ?? 1; });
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
  if (event.error === 'authentication_failed') process.exitCode = 11;
  if (event.type === 'result') {
    if (event.is_error) process.exitCode ||= 1;
    watcher.close();
    if (!cli.stdin.writableEnded) cli.stdin.end();
  }
  if (event.type === 'user' && event.isReplay) {
    console.log(JSON.stringify({ type: 'tiny.delivered', id: event.uuid }));
  } else if (['assistant','user','stream_event','result','rate_limit_event'].includes(event.type)
    || (event.type === 'system' && ['init','status','compact_boundary'].includes(event.subtype))) {
    if (event.subtype === 'init') {
      const { type, subtype, session_id, tools, model, claude_code_version } = event;
      console.log(JSON.stringify({ type, subtype, session_id, tools, model, claude_code_version }));
    } else if (event.error || event.is_error) {
      if (event.type === 'result') console.log(JSON.stringify({ type: 'result', is_error: true }));
    } else console.log(line);
  }
}
watcher.close();
`;

export function claudeInput(text: string, images?: string[], uuid?: string) {
	const blocks: unknown[] = images?.map(data => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })) ?? [];
	if (images && text.trim()) blocks.push({ type: "text", text });
	return JSON.stringify({ type: "user", uuid, message: { role: "user", content: images ? blocks : text } }) + "\n";
}

export type ClaudeContext = { cpu: number; memory: number; previous?: string };

export function claudeCommand(session: string | undefined, dir: string, { model, effort }: Preferences, shell: string, machine: ClaudeContext, origin?: "schedule" | "thread", instructions?: string) {
	const capacity = `\nThe remote workspace has ${machine.cpu} vCPU and ${machine.memory} GiB RAM. Limit test workers and parallel builds to fit, even if the host reports more cores.\n`;
	const prompt = SYSTEM_PROMPT + capacity + originPrompt(origin) + "\nUse mcp__tiny__bash for Bash. Each call starts in the remote /workspace and has 110 seconds. Claude Code's own directory, /agent, is not the project.\n" + projectPrompt(instructions);
	return [
		"node", "--input-type=module", "-e", CLAUDE_TURN, `${dir}/input`,
		"-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
		"--input-format", "stream-json", "--replay-user-messages", ...ISOLATE,
		"--allowedTools", "mcp__tiny__bash",
		// Claude Code drops an HTTP tool call after 60 seconds by default. Let the 110-second shell limit end it instead.
		"--mcp-config", JSON.stringify({ mcpServers: { tiny: { type: "http", url: shell, timeout: 130_000 } } }),
		"--system-prompt", prompt,
		"--model", claudeModel(model), "--effort", effort, ...(session ? ["--resume", session] : []),
	];
}
