// Who a message is for. A session belongs to the agent, so a message goes to Tiny unless it names someone in the
// project: “@Ana look at this” is for Ana alone, and “@Tiny fix it, @Ana review” is for both. Someone who was named
// answers the person who named them. The composer shows the choice before it sends, and the person can change it there.
// macos/Core/Mentions.swift is this file's twin; change them together.
export const TINY = { id: "", name: "Tiny", handle: "Tiny" };

// Everyone in a project but the person reading. A handle is what follows the @: the first name, or the whole name when
// two people share the first.
export function peopleIn(project, me) {
	const people = [project?.owner, ...project?.members ?? []].filter((person) => person && person.id !== me);
	const first = ({ name }) => name.trim().split(/\s+/)[0].toLowerCase();
	const taken = (person) => first(person) === "tiny" || people.some((other) => other !== person && first(other) === first(person));
	return people.map((person) => ({ id: person.id, name: person.name, handle: taken(person) ? person.name.trim() : person.name.trim().split(/\s+/)[0] }));
}

const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

// The people a text names, and whether it names Tiny. An address, a package such as @ana/ui and code name nobody.
export function namedIn(text, people) {
	const names = new Map([[TINY.handle.toLowerCase(), TINY]]);
	for (const person of people) for (const name of [person.name.trim(), person.handle]) if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), person);
	const any = [...names.keys()].sort((a, b) => b.length - a.length).map(escaped).join("|");
	const found = new Set([...text.replace(CODE, " ").matchAll(new RegExp(`(?<![\\p{L}\\p{N}_@./-])@(${any})(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}])`, "giu"))].map((match) => names.get(match[1].toLowerCase())));
	return { people: people.filter((person) => found.has(person)), tiny: found.has(TINY) };
}

// Who the person would answer: whoever named them in the last thing someone said here, and the others it went to.
// `said` is {from, to}, as IDs.
export const answering = (said, me, people) => said && said.from !== me && said.to.includes(me) ? people.filter(({ id }) => id === said.from || said.to.includes(id)) : [];

// Where a message goes. `chosen` is "people", "tiny" or "both" once the person picked one. `audience` is who it could
// go to besides Tiny, and without anyone there is nothing to choose.
export function route(text, people, { replyTo = [], chosen } = {}) {
	const named = namedIn(text, people);
	const audience = named.people.length ? named.people : replyTo;
	const usual = named.people.length ? (named.tiny ? "both" : "people") : named.tiny || !replyTo.length ? "tiny" : "people";
	const choice = audience.length ? chosen ?? usual : "tiny";
	return { audience, choice, to: choice === "tiny" ? [] : audience, tiny: choice !== "people" };
}

// The @ being typed before the caret: where it starts and what follows it, which can hold one space for a last name.
export function mentionAt(text, caret) {
	const match = /(?:^|[^\p{L}\p{N}_@./`-])@([\p{L}\p{N}_'’-]*(?: [\p{L}\p{N}_'’-]+)?)$/u.exec(text.slice(0, caret));
	return match && { start: caret - match[1].length - 1, query: match[1] };
}

// Who the @ could mean. Any part of a name matches from its start.
export function suggested(query, people) {
	const wanted = query.toLowerCase();
	return [...people, TINY].filter(({ name }) => name.toLowerCase().startsWith(wanted) || name.toLowerCase().split(/\s+/).some((part) => part.startsWith(wanted)));
}

export function listNames(names, last) {
	const shown = [...names.length > 3 ? [names[0], names[1], `${names.length - 2} more`] : names, ...last ? [last] : []];
	return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}
// “To you and Tiny”, under a message that went to people.
export const toWords = (to, me, tiny) => `To ${listNames(to.map((person) => person.id === me ? "you" : person.name), tiny && TINY.name)}`;
