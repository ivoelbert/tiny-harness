// `node scripts/emoji.mjs`: writes src/emojiNames.ts from emoji-datasource, whose names are Slack's. Run it when Slack adds emoji.
import { writeFileSync } from "node:fs";

const emoji = await (await fetch("https://cdn.jsdelivr.net/npm/emoji-datasource@16/emoji.json")).json();
const names = emoji.sort((a, b) => a.sort_order - b.sort_order)
	.map(({ unified, short_names }) => [String.fromCodePoint(...unified.split("-").map(code => parseInt(code, 16))), ...short_names].join(" "));
writeFileSync(new URL("../src/emojiNames.ts", import.meta.url), `// Written by scripts/emoji.mjs from emoji-datasource (MIT, Cal Henderson). Each line is an emoji and its names in Slack.
export const EMOJI_NAMES = \`
${names.join("\n")}
\`;
`);
