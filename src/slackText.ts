// What a person wrote in Slack, as our messages show it. Slack sends an emoji as :wave: or :wave::skin-tone-3:, a link as
// <url|label>, and &, < and > escaped. A workspace's own emoji have no character, so their names stay, as do names in code
// and inside a word, such as the 100 in 10:100:20. Mentions stay too: only the member's ID is known.
import { EMOJI_NAMES } from "./emojiNames";

const EMOJI = new Map(EMOJI_NAMES.trim().split("\n").flatMap(line => {
	const [emoji, ...names] = line.split(" ");
	return names.map(name => [name, emoji] as const);
}));
const LINK = /<([a-z][a-z0-9+.-]*:[^|<>\s]+)(?:\|([^<>]*))?>/;
const LINKS = new RegExp(LINK.source, "gi");
const CODE = /```[^]*?```|`[^`\n]+`/;
const WORD = /\w:[a-z0-9_+'-]+:(?=\w)/;
const NAME = /:([a-z0-9_+'-]+):(?::skin-tone-([2-6])(?:-[2-6])?:)?/;
const PARTS = new RegExp(`${LINK.source}|(${CODE.source})|<[^<>\\n]*>|${WORD.source}|${NAME.source}`, "gi");
// Everyone in an emoji takes the tone, but not the handshake that joins two people.
const PERSON = /(?<!‍(?=🤝))(\p{Emoji_Modifier_Base})️?/gu;

// Slack links addresses by itself, also a README.md. Those go back to what was typed.
const typed = (url: string, label?: string) => !label || [label, `http://${label}`, `https://${label}`, `mailto:${label}`].includes(url) ? label || url.replace(/^mailto:/, "") : undefined;

const convert = (text: string): string => text.replace(PARTS, (part, url?: string, label?: string, code?: string, name?: string, tone?: string) => {
	if (code) return code.replace(LINKS, (_, url: string, label?: string) => label || url.replace(/^mailto:/, ""));
	if (url) {
		const words = label && convert(label);
		// Brackets would end the label early.
		return typed(url, label) ?? `[${words!.replace(/\[/g, "(").replace(/\]/g, ")")}](${url.replaceAll("(", "%28").replaceAll(")", "%29")})`;
	}
	const emoji = name && EMOJI.get(name);
	if (!emoji) return part;
	return tone ? emoji.replace(PERSON, `$1${String.fromCodePoint(0x1F3F9 + Number(tone))}`) : emoji;
});

export const fromSlack = (text: string) => convert(text).replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

// A title shows no links, only their words.
export const withoutLinks = (text: string) => text.replace(/\[([^\[\]\n]+)\]\([a-z][a-z0-9+.-]*:[^\s()]+\)/gi, "$1");
