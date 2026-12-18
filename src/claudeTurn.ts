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
