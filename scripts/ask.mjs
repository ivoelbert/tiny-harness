// Asks a question in the terminal and reads one line. Used by the setup commands.
//
// A hidden answer is not shown while it is typed or pasted. Input that is not a terminal is read as lines,
// one per question, so the commands can be scripted.

let piped;

export async function ask(question, hidden = false) {
	process.stdout.write(question);
	if (!process.stdin.isTTY) {
		piped ??= (await new Response(process.stdin).text()).split(/\r?\n/);
		process.stdout.write("\n");
		return (piped.shift() ?? "").trim();
	}
	return new Promise((resolve, reject) => {
		const { stdin, stdout } = process;
		let line = "";
		const finish = (settle) => {
			stdin.off("data", read);
			stdin.setRawMode(false);
			stdin.pause();
			stdout.write("\n");
			settle();
		};
		const read = (chunk) => {
			// Without the marks some terminals put around pasted text.
			for (const character of chunk.replace(/\x1b\[[0-9;]*[~A-Za-z]/g, "")) {
				if (character === "\r" || character === "\n") return finish(() => resolve(line.trim()));
				if (character === "\x03" || character === "\x04") return finish(() => reject(new Error("Cancelled. Nothing was stored.")));
				if (character === "\x7f" || character === "\b") {
					if (line && !hidden) stdout.write("\b \b");
					line = line.slice(0, -1);
				} else if (character >= " ") {
					line += character;
					if (!hidden) stdout.write(character);
				}
			}
		};
		stdin.setEncoding("utf8");
		stdin.setRawMode(true);
		stdin.resume();
		stdin.on("data", read);
	});
}
