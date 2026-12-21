// One stock app-server per private machine owns the ChatGPT login and coordinates refreshes.
// Only this machine's turn clients can reach it. Project commands run on separate machines.
const PORT = 47515;
export const CODEX_ENDPOINT = `ws://127.0.0.1:${PORT}`;
export const CODEX_SERVER = ["app-server", "-c", 'web_search="disabled"',
	...["shell_tool", "view_image", "apps", "plugins", "multi_agent", "multi_agent_v2",
		"image_generation", "browser_use", "computer_use", "hooks"].flatMap(feature => ["--disable", feature])];

// Launches are serialized by the account's runner. A restored disk never restores a process.
export const START_CODEX = `
listening() { (true > /dev/tcp/127.0.0.1/${PORT}) 2>/dev/null; }
if ! listening; then
  setsid codex "$@" --listen ${CODEX_ENDPOINT} </dev/null >/dev/null 2>&1 &
  for _ in $(seq 200); do listening && exit 0; sleep 0.1; done
  exit 1
fi`;

// Only the verification code leaves the private machine. Keep the CLI login ID,
// errors, notifications and credentials here, away from turn output and logs.
export const CODEX_DEVICE = String.raw`
import { renameSync, writeFileSync } from "node:fs";
const [endpoint, path] = process.argv.slice(1);
const socket = new WebSocket(endpoint);
const send = (method, params) => socket.send(JSON.stringify({ id: method, method, params }));
let login, done = false;
function publish(value) {
  writeFileSync(path + ".tmp", value, { mode: 0o600 });
  renameSync(path + ".tmp", path);
}
function finish(success) {
  if (done) return;
  done = true;
  publish(success ? "approved" : "failed");
  socket.close();
}
socket.onclose = socket.onerror = () => finish(false);
socket.onopen = () => send("initialize", { clientInfo: { name: "tiny_harness", version: "1" } });
socket.onmessage = ({ data }) => {
  if (done) return;
  const { id, method, params, result, error } = JSON.parse(data);
  if (error) return finish(false);
  if (!method && id === "initialize") {
    socket.send(JSON.stringify({ method: "initialized" }));
    send("account/login/start", { type: "chatgptDeviceCode" });
  } else if (!method && id === "account/login/start") {
    if (result?.type !== "chatgptDeviceCode" || !result.loginId ||
        result.verificationUrl !== "https://auth.openai.com/codex/device" ||
        typeof result.userCode !== "string" || !/^[A-Z0-9]{3,6}-[A-Z0-9]{3,6}$/.test(result.userCode)) return finish(false);
    login = result.loginId;
    publish(result.userCode);
  } else if (method === "account/login/completed" && login && params.loginId === login) {
    finish(params.success === true);
  }
};
`;

export const START_DEVICE = `
set -e
cd /run/agent
rm -f device device.tmp
setsid timeout -k 2 600 node --input-type=module -e "$1" "$2" /run/agent/device </dev/null >/dev/null 2>&1 &
for _ in $(seq 200); do
  if test -s device; then cat device; exit 0; fi
  sleep 0.1
done
exit 1`;

// Send this client with the turn, including to homes restored from older images. Never forward
// raw notifications: the server can announce other conversations on the same account.
export const CODEX_TURN = String.raw`
import { readFileSync, readdirSync, watch } from "node:fs";

const [endpoint, model, effort, url, conversation] = process.argv.slice(1);
const { prompt, text, images, dir, title } = JSON.parse(readFileSync(0, "utf8"));
const socket = new WebSocket(endpoint);
const send = (method, params) => socket.send(JSON.stringify({ id: method, method, params }));
const emit = event => console.log(JSON.stringify(event));
const windows = {};
let thread, turn, answer, stopping = false;
let watcher, pending, completed, delivered = 0;
process.exitCode = 1;

function input(text, images = []) {
  const items = images.map(data => ({ type: "image", url: "data:image/jpeg;base64," + data }));
  if (text.trim()) items.push({ type: "text", text });
  return items;
}

function steer() {
  if (pending || completed || stopping || socket.readyState !== WebSocket.OPEN) return;
  const name = readdirSync(dir).filter(name => name.startsWith("steer-")).sort()[delivered];
  if (!name) return;
  pending = JSON.parse(readFileSync(dir + "/" + name, "utf8"));
  send("turn/steer", { threadId: thread, expectedTurnId: turn, input: input(pending.text, pending.images) });
}

// Completion can beat the response to an in-flight steer. Drain it before releasing the thread.
function finish() {
  if (completed.status !== "completed" || !answer) return fail(completed.error?.message);
  if (title) console.log(answer);
  else emit({ type: "tiny.result", result: answer, durationMs: completed.durationMs });
  process.exitCode = 0;
  send("thread/unsubscribe", { threadId: thread });
}

function fail(message) {
  if (/usage limit|quota|rate limit/i.test(message)) process.exitCode = 10;
  else if (/unauthorized|401|sign in|refresh token|log in again/i.test(message)) process.exitCode = 11;
  else if (/model.*(available|unknown|not found|not supported|access)/i.test(message)) process.exitCode = 12;
  socket.close();
}

function stop() {
  stopping = true;
  if (turn) send("turn/interrupt", { threadId: thread, turnId: turn });
  else if (!thread) socket.close();
}
process.once("SIGTERM", stop);
socket.onopen = () => send("initialize", { clientInfo: { name: "tiny_harness", version: "1" } });
socket.onmessage = ({ data }) => {
  const { method, id, result, error, params } = JSON.parse(data);
  if (!method && id === "turn/steer" && pending) {
    const accepted = !error && result?.turnId === turn;
    if (accepted) {
      emit({ type: "tiny.delivered", id: pending.id });
      delivered++;
    } else watcher.close(); // Leave this message and its successors queued, in order.
    pending = undefined;
    if (completed) finish();
    else if (accepted) steer();
    return;
  }
  if (error) return fail(error.message);
  if (method && id != null) return socket.send(JSON.stringify({ id, error: { code: -32601, message: "Unsupported request" } }));
  if (id === "initialize") {
    socket.send(JSON.stringify({ method: "initialized" }));
    return send(conversation ? "thread/resume" : "thread/start", {
      ...(conversation ? { threadId: conversation, excludeTurns: true } : {}),
      model, cwd: process.cwd(), approvalPolicy: "never", sandbox: "read-only", developerInstructions: prompt,
      ...(title ? { ephemeral: true } : {
        config: { mcp_servers: { tiny: { url, required: true, default_tools_approval_mode: "approve", tool_timeout_sec: 130 } } },
      }),
    });
  }
  const opened = id === "thread/start" || id === "thread/resume";
  if (opened) {
    thread = result.thread.id;
    if (!thread || (conversation && thread !== conversation) || stopping) return socket.close();
    if (!title) emit({ type: "tiny.open", model, conversation: thread });
    send("turn/start", { threadId: thread, effort, input: input(text, images) });
  } else if (id === "turn/start") {
    turn = result.turn.id;
    if (stopping) stop();
    else if (dir) {
      watcher = watch(dir, { persistent: false }, steer);
      steer();
    }
  } else if (id === "thread/unsubscribe") {
    socket.close();
  } else if (method === "account/rateLimits/updated" && turn && !title && !completed) {
    // These account-wide updates can be sparse. Keep just the two known Codex windows,
    // never plan metadata, credit balances or other models' separate limits.
    const limits = params.rateLimits;
    if (limits.limitId && limits.limitId !== "codex") return;
    let changed = false;
    for (const window of [limits.primary, limits.secondary]) {
      const name = window?.windowDurationMins === 300 ? "five_hour" : window?.windowDurationMins === 10080 ? "seven_day" : null;
      if (!name || !Number.isFinite(window.usedPercent)) continue;
      const utilization = window.usedPercent / 100;
      if (windows[name]?.utilization !== utilization) {
        windows[name] = { utilization };
        changed = true;
      }
    }
    if (changed) emit({ type: "tiny.usage", windows });
  } else if (turn && params?.threadId === thread && (params.turnId ?? params.turn?.id) === turn) {
    if (!title && method === "item/started" && params.item.type === "agentMessage") {
      emit({ type: "tiny.start" });
    } else if (!title && method === "item/agentMessage/delta") {
      emit({ type: "tiny.delta", text: params.delta });
    } else if (!title && method === "item/completed" && params.item.type === "contextCompaction") {
      emit({ type: "tiny.compacted" });
    } else if (method === "item/completed" && params.item.type === "agentMessage") {
      const { text, phase } = params.item;
      if (!phase || phase === "final_answer") answer = text;
      if (!title) emit({ type: "tiny.text", text });
    } else if (method === "turn/completed") {
      watcher?.close();
      completed = params.turn;
      if (!pending) finish();
    }
  }
};
`;
