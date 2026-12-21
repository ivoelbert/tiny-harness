// No project, operator shell or third-party extensions run in this machine. Only agy reads its profile.
// The pipe takes a single code, never written to disk. Save the home only after removing login output.
export const LOGIN = `
set -e
bash /opt/install-agy.sh >/dev/null
mkdir -m 700 /tmp/login
cd /tmp/login
mkfifo code
setsid bash -c 'exec 3<>code; agy login --no-browser <&3 && touch ok; touch done' </dev/null >out 2>&1 &
for _ in $(seq 100); do
  if grep -q 'https://accounts.google.com/' out; then
    # Unlink the CLI output before the code can arrive, even if sign-in fails.
    url=$(grep -o 'https://accounts.google.com/[^[:space:]]*' out | head -1)
    rm out
    echo "$url"
    exit 0
  fi
  sleep 0.1
done
exit 1`;
export const PASTE = `
cd /tmp/login || exit 1
timeout 5 bash -c 'cat >code' || exit 1
for _ in $(seq 300); do
  if [ -f done ]; then test -f ok && agy login --status >/dev/null && rm -rf /tmp/login; exit $?; fi
  sleep 0.1
done
exit 1`;

// Install the workspace hook alongside the existing wrapper, even in restored homes. agy
// waits for the hook to exit before invoking the model; only mark what we handed it on stdout.
const NEON_HOOK = String.raw`
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
const { conversationId, rootConversationId } = JSON.parse(readFileSync(0, "utf8"));
if (rootConversationId && rootConversationId !== conversationId) {
  writeFileSync(1, "{}");
  process.exit(0);
}
process.chdir(import.meta.dirname + "/..");
const files = readdirSync(".").filter(name => name.startsWith("steer-") && !existsSync("sent-" + name)).sort();
const injectSteps = files.map(name => ({ userMessage: JSON.parse(readFileSync(name, "utf8")).text }));
writeFileSync(1, JSON.stringify({ injectSteps }));
for (const name of files) writeFileSync("sent-" + name, "");
`;

export const NEON_TURN = String.raw`
import { mkdirSync, readdirSync, watch, writeFileSync } from "node:fs";
const [, wrapper, dir] = process.argv;
const config = dir + "/.agents";
mkdirSync(config, { recursive: true });
writeFileSync(config + "/steer.mjs", ${JSON.stringify(NEON_HOOK)});
writeFileSync(config + "/hooks.json", JSON.stringify({ tiny: {
  PreInvocation: [{ type: "command", command: "node " + config + "/steer.mjs" }],
} }));
let delivered = 0;
function receipts() {
  const files = readdirSync(dir).filter(name => name.startsWith("sent-steer-")).sort();
  for (const name of files.slice(delivered)) {
    console.log(JSON.stringify({ type: "tiny.delivered", id: name.replace(/^sent-steer-\d+-/, "") }));
    delivered++;
  }
}
const watcher = watch(dir, receipts);
try {
  await import(wrapper);
} finally {
  watcher.close();
  receipts();
}
`;

// A separate, tool-free agent. agy persists conversations even in print mode, so remove
// the temporary conversation by its own id, never by the account's most recent one.
export const GEMINI_TITLE = String.raw`
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
const { prompt, text } = JSON.parse(readFileSync(0, "utf8"));
const cwd = mkdtempSync("/tmp/title-");
let conversation;
try {
  mkdirSync(cwd + "/.agents/agents", { recursive: true });
  writeFileSync(cwd + "/.agents/agents/title.md", "---\nname: title\ndescription: Name a session.\nexcludeDefaultComponents: true\ntools: []\nsubagent: false\n---\n" + prompt);
  const reply = spawnSync("agy", ["--agent", "title", "--model", "gemini-4-neon-low", "--disable-slash-commands",
    "--settings", '{"useG1Credits":false}', "--input-format", "stream-json", "--output-format", "stream-json"], {
    cwd, encoding: "utf8", input: JSON.stringify({ event: "user", message: { content: text } }) + "\n", timeout: 10000,
  });
  for (const line of reply.stdout.trim().split("\n")) {
    const { event, conversation_id, result } = JSON.parse(line);
    if (event === "init") conversation = conversation_id;
    if (event === "result" && !reply.status && result.status === "SUCCESS") console.log(result.response);
  }
} finally {
  if (conversation) spawnSync("agy", ["conversations", "clean", "--yes", conversation], { cwd, timeout: 3000 });
  rmSync(cwd, { recursive: true, force: true });
}
`;
