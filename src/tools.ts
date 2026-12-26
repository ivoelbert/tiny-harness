// What a project's machines have beyond the shared image, such as Bun or Postgres. The agent proposes a tool with
// the script that installs it, a clean machine tests it, and an admin adds it on a card. Project builders then
// install it into the disk new sessions start from. A tool never depends on the repository or its revision.
export type Tool = { id: string; name: string; version: string; script: string; check: string };
export type ToolProposal = Omit<Tool, "id">;
export type ToolState = { state: "ready" | "preparing" | "failed"; error?: string };
// `replaces` is the version the project had when the agent asked. `id` becomes the tool's own when it is added.
export type ToolCard = { request: string; projectId: string; projectName: string; tool: Tool; replaces?: string };

export const MAX_TOOLS = 20;
// Everything a project installs shares this time, so a build still has room for its clone within one alarm.
export const TOOLS_MS = 8 * 60_000;
// One file per installed tool, named after its ID. It travels with the disk into snapshots, forks and threads.
const INSTALLED = "/usr/local/share/tiny-tools";
export const LIST_INSTALLED = `ls ${INSTALLED} 2>/dev/null || true`;

export const sameTool = (a: Pick<Tool, "name">, b: Pick<Tool, "name">) => a.name.toLowerCase() === b.name.toLowerCase();
export const recipe = (ids: Iterable<string>) => [...new Set(ids)].sort().join();
export const labelOf = ({ name, version }: Pick<Tool, "name" | "version">) => `${name} ${version}`;

// The person approves what they can read, so nothing invisible may hide in it.
const hidden = /[^\P{C}\n\t]/u;

export function parseTool(body: unknown): ToolProposal | { error: string } {
	const { name, version, script, check, ...rest } = (body ?? {}) as Record<string, unknown>;
	if (Object.keys(rest).length) return { error: "Send only a name, version, script and check." };
	if (typeof name !== "string" || !/^[\p{L}\p{N}](?:[\p{L}\p{N} .+#_-]{0,38}[\p{L}\p{N}+#])?$/u.test(name)) return { error: "Name the tool in up to 40 letters, digits, spaces or . + # _ -, such as Bun." };
	if (typeof version !== "string" || !/^[\w.+:~-]{1,32}$/.test(version) || !/\d/.test(version)) return { error: "Pin a version, such as 1.5.0. Later builds run the same script again." };
	if (typeof check !== "string" || !check.trim() || check.length > 200 || /[\n\t]/.test(check) || hidden.test(check)) return { error: "Check the tool with one line of up to 200 characters, such as 'bun --version'." };
	const text = typeof script === "string" ? script.replace(/\r\n/g, "\n").trim() : "";
	if (!text || text.length > 4000 || hidden.test(text)) return { error: "Send an install script of 1 to 4000 visible characters on stdin." };
	return { name, version, script: text, check: check.trim() };
}

// Runs in a session, a builder and a test alike, always as in a new session: without its secrets, in an empty
// folder, and with the check in a fresh shell that reads no profile. An installer that only edits ~/.bashrc fails
// the check here instead of in every later session. $1 is the tool's ID, $2 its label, $3 the check, $4 the
// seconds it may take, and $5 is "clean" where /workspace must stay empty for a checkout. The script is stdin.
export const INSTALL_TOOL = `
set -u
folder=$(mktemp -d)
trap 'rm -rf -- "$folder"' EXIT
cat > "$folder/script"
mkdir "$folder/work"
clean() { env -i HOME=/root PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt IS_SANDBOX=1 DEBIAN_FRONTEND=noninteractive "$@"; }
fail() { echo "$1"; tail -c 2000 "$folder/log"; exit 1; }
cd "$folder/work"
clean timeout -k 5 "$4" bash -eo pipefail "$folder/script" </dev/null >"$folder/log" 2>&1
status=$?
[ "$status" = 124 ] && fail "The install script ran out of time."
[ "$status" = 0 ] || fail "The install script exited with $status."
cd /
clean timeout -k 5 30 bash -c "$3" </dev/null >"$folder/log" 2>&1 || fail "The check failed in a new shell. Put commands in /usr/local/bin: ~/.bashrc and ~/.profile are not read."
if [ "$5" = clean ]; then
	: > "$folder/log"
	[ -z "$(ls -A /workspace)" ] || fail "The install script left files in /workspace, where the repository goes."
	rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb
fi
mkdir -p ${INSTALLED}
printf '%s\\n' "$2" > "${INSTALLED}/$1"
`;

const list = (tools: Tool[]) => new Intl.ListFormat("en").format(tools.map(labelOf));

// Told once, with a session's first message. The disk can be older than the project's list of tools.
export function toolsPrompt(tools: Tool[], installed: string[]) {
	const ready = tools.filter(tool => installed.includes(tool.id)), missing = tools.filter(tool => !installed.includes(tool.id));
	return (ready.length ? `This project's machines come with ${list(ready)}.\n` : "")
		+ (missing.length ? `The project also uses ${list(missing)}, not on this machine yet. Run \`tiny tools install\` if the task needs it.\n` : "");
}
