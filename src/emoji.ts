// Slack sends an emoji as its name, such as :wave: or :wave::skin-tone-3:. A workspace's own emoji have no character,
// so their names stay. So does everything in code and links, and a name inside a word, such as the 100 in 10:100:20.
import { EMOJI_NAMES } from "./emojiNames";

const EMOJI = new Map(EMOJI_NAMES.trim().split("\n").flatMap(line => {
	const [emoji, ...names] = line.split(" ");
	return names.map(name => [name, emoji] as const);
}));
const KEPT = /```[^]*?```|`[^`\n]+`|<[^>\n]*>|\w:[a-z0-9_+'-]+:(?=\w)/;
const NAME = /:([a-z0-9_+'-]+):(?::skin-tone-([2-6])(?:-[2-6])?:)?/;
const EITHER = new RegExp(`${KEPT.source}|${NAME.source}`, "g");
// Everyone in an emoji takes the tone, but not the handshake that joins two people.
const PERSON = /(?<!‍(?=🤝))(\p{Emoji_Modifier_Base})️?/gu;

export const withEmoji = (text: string) => text.replace(EITHER, (match, name?: string, tone?: string) => {
	const emoji = name && EMOJI.get(name);
	if (!emoji) return match;
	return tone ? emoji.replace(PERSON, `$1${String.fromCodePoint(0x1F3F9 + Number(tone))}`) : emoji;
});
