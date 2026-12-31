// Every CLI writes to its own turn directory. A detached process survives Worker restarts;
// its PID, byte offset and exit status let either kind of machine pick up where it left off.
export const TURNS_DIR = "/var/lib/tiny-harness/turns";

// $1 turn directory, then the command. Standard input is the message.
export const DETACH = `
dir=$1; shift
mkdir -p "$dir" && cat > "$dir/input" && : > "$dir/out.jsonl" || exit 1
setsid bash -c '
	dir=$1; shift
	echo $$ > "$dir/wrapper.pid"
	"$@" < "$dir/input" > "$dir/out.jsonl" 2> "$dir/err.log" &
	echo $! > "$dir/pid"
	wait $!
	echo $? > "$dir/exit.tmp"
	mv "$dir/exit.tmp" "$dir/exit"
' turn "$dir" "$@" > /dev/null 2>&1 < /dev/null &
for _ in $(seq 50); do [ -s "$dir/wrapper.pid" ] && exit 0; sleep 0.1; done
exit 1
`;

// Private runners keep numbered files until release: retrying the same message is a no-op.
export const STEER = `
set -e
cd "$1"
shopt -s nullglob
existing=(steer-*-"$2")
if [ -f exit ] || [ "\${#existing[@]}" != 0 ]; then exit 0; fi
files=(steer-*)
printf -v name 'steer-%010d-%s' "\${#files[@]}" "$2"
cat > incoming
mv incoming "$name"`;

// A process that has exited stays in the process table until its parent collects it, so "exists" is not "alive".
const ALIVE = `alive() { [ -n "$1" ] && [ -d "/proc/$1" ] && ! grep -q "^State:[[:space:]]*Z" "/proc/$1/status" 2>/dev/null; }`;

// $1 turn directory, $2 first byte to print (counting from 1). Prints the turn's output as it is written
// and ends shortly after the turn does. It may miss the last bytes; READ_REST prints from any offset to the end.
export const FOLLOW = `
${ALIVE}
tail -c "+$2" -f -s 0.2 "$1/out.jsonl" &
wrapper=$(cat "$1/wrapper.pid")
while [ ! -f "$1/exit" ] && alive "$wrapper"; do sleep 0.2; done
sleep 0.5
kill $!
`;
export const READ_REST = `exec tail -c "+$2" "$1/out.jsonl"`;

// Check the wrapper first: once it is dead, an exit code it wrote is already on disk.
export const STATUS = `
${ALIVE}
if alive "$(cat "$1/wrapper.pid" 2>/dev/null)" || alive "$(cat "$1/pid" 2>/dev/null)"; then state=running; else state=gone; fi
if [ -f "$1/exit" ]; then cat "$1/exit"
elif [ "$state" = running ]; then echo "running $(stat -c %s "$1/out.jsonl" 2>/dev/null)"
else echo gone; fi
`;

// Shells ignore SIGINT for background commands. Give the CLI ten seconds before killing the process group.
export const STOP = `
kill -TERM "$(cat "$1/pid")" 2>/dev/null
for _ in $(seq 100); do [ -f "$1/exit" ] && exit 0; sleep 0.1; done
kill -KILL -- "-$(cat "$1/wrapper.pid")" 2>/dev/null
echo 137 > "$1/exit.tmp" && mv "$1/exit.tmp" "$1/exit"
`;

// The agent's own commands. Each runs detached from the call that asked for it, so that a deploy, which replaces the
// session's object and cuts its connections, doesn't end them: the same call again finds the command and waits on.
// Their output can hold secrets, so it stays in memory, which no saved disk includes, and only for a few minutes.
const SHELLS_DIR = "/run/tiny-harness/shells";
export const SHELL_SECONDS = 110;
export const INTERRUPTED = "The shell was interrupted. Check the workspace before retrying.";
export type ShellReply = { isError?: boolean; content: ({ type: "text"; text: string } | { type: "image"; mimeType: string; data: string })[] };

// $1 the turn, $2 the call, $3 the command's length in bytes. Standard input is the command, which no process of ours has
// among its arguments, or the agent's pkill -f would end those too. Prints the exit code, the output's size and the output
// once the command ends, "gone" if it can't, or nothing if only the waiting was cut short.
export const SHELL = `
root=${SHELLS_DIR} dir=${SHELLS_DIR}/$1-$2
mkdir -p -m 700 "$root"
find "$root" -name out -mmin +3 -delete 2>/dev/null
if mkdir "$dir" 2>/dev/null; then
	cat > "$dir/command"
	# Never run the first part of a command that a deploy cut off on its way here.
	[ "$(stat -c %s "$dir/command")" = "$3" ] || { rm -r "$dir"; exit 1; }
	(setsid bash -c '
		trap : TERM INT HUP
		dir=$1 command=$(cat "$1/command")
		rm "$dir/command"
		echo $$ > "$dir/pid.tmp"; mv "$dir/pid.tmp" "$dir/pid"
		timeout -k 5 ${SHELL_SECONDS} bash -c "$command" 2>&1 < /dev/null | { trap "" TERM INT HUP; head -c 5000000 > "$dir/out"; cat > /dev/null; }
		code=\${PIPESTATUS[0]}
		[ "$(head -c 11 "$dir/out" | tr -d "\\0")" = data:image/ ] || truncate -c -s "<600000" "$dir/out"
		echo "$code" > "$dir/exit.tmp"; mv "$dir/exit.tmp" "$dir/exit"
	' shell "$dir" > /dev/null 2>&1 < /dev/null &)
fi
for _ in $(seq 100); do [ -s "$dir/pid" ] && break; sleep 0.02; done
pid=$(cat "$dir/pid" 2>/dev/null) || { echo gone; exit; }
left=$(( $(stat -c %Y "$dir/pid") + ${SHELL_SECONDS} + 10 - $(date +%s) ))
[ -f "$dir/exit" ] || timeout "$(( left > 0 ? left : 1 ))" tail -f /dev/null -s 0.05 --pid="$pid"
if [ -f "$dir/exit" ] && [ -f "$dir/out" ]; then echo "$(cat "$dir/exit") $(stat -c %s "$dir/out")"; cat "$dir/out"
elif [ "$(( $(stat -c %Y "$dir/pid") + ${SHELL_SECONDS} + 10 ))" -gt "$(date +%s)" ] && [ -d "/proc/$pid" ]; then exit 1
else echo gone; fi
`;

// $1 the turn, which has ended or is being stopped. timeout passes the signal on, and kills what is left 5 seconds later.
export const END_SHELLS = `
for dir in ${SHELLS_DIR}/"$1"-*; do
	[ -d "$dir" ] || continue
	for _ in $(seq 25); do [ -s "$dir/pid" ] && break; sleep 0.02; done
	[ -f "$dir/exit" ] || pkill -x -TERM -P "$(cat "$dir/pid")" timeout
	rm -f "$dir/out"
done
true
`;

// Gives up on a task after a while. The task itself may still be under way.
export async function within<T>(task: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([task, new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(new Error(`No answer within ${ms / 1000} seconds.`)), ms);
		})]);
	} finally {
		clearTimeout(timer);
	}
}

// Runs a command with a time limit, and forgets the limit once the command ends. An AbortSignal.timeout() would still go
// off later, and by then the machine may be off, which Cloudflare reports as an error of ours: "Network connection lost."
export async function timed<T>(ms: number, command: (signal: AbortSignal) => Promise<T>, stop?: AbortSignal): Promise<T> {
	const limit = new AbortController(), timer = setTimeout(() => limit.abort(new DOMException(`It took over ${ms / 1000} seconds.`, "TimeoutError")), ms);
	try {
		return await command(stop ? AbortSignal.any([stop, limit.signal]) : limit.signal);
	} finally {
		clearTimeout(timer);
	}
}
