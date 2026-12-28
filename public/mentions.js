// Who a message is for. A session belongs to the agent, so a message goes to Tiny unless it names someone in the
// project: “@Ana look at this” is for Ana alone, and “@Tiny fix it, @Ana review” is for both. Only the text decides.
// macos/Core/Mentions.swift is this file's twin; change them together.
export const TINY = { id: "", name: "Tiny", handle: "Tiny" };

// The first name, or what an address has before its @.
const short = (name) => name.trim().split(/\s+/)[0].replace(/(.)@.*/, "$1");

// Everyone in a project but the person reading, then who is invited to it and has only an address so far. A handle is
// what follows the @: the short name, or the whole one when two people share the short one. Someone invited never
// changes the handle of someone who is in the project.
export function peopleIn(project, me) {
	const people = [project?.owner, ...project?.members ?? []].filter((person) => person && person.id !== me);
	const invited = (project?.invites ?? []).map(({ id, email }) => ({ id, name: email, invited: true }));
	const first = ({ name }) => short(name).toLowerCase();
	const named = (person, others) => {
		const taken = first(person) === "tiny" || others.some((other) => other !== person && first(other) === first(person));
		return { id: person.id, name: person.name, handle: taken ? person.name.trim() : short(person.name), ...(person.invited && { invited: true }) };
	};
	return [...people.map((person) => named(person, people)), ...invited.map((person) => named(person, [...people, ...invited]))];
}

const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

// Where a text names people or Tiny. An address, a package such as @ana/ui and code name nobody.
export function mentionsIn(text, people) {
	if (!text.includes("@")) return [];
	const names = new Map([[TINY.handle.toLowerCase(), TINY]]);
	for (const person of people) for (const name of [person.name.trim(), person.handle]) if (name && !names.has(name.toLowerCase())) names.set(name.toLowerCase(), person);
	const any = [...names.keys()].sort((a, b) => b.length - a.length).map(escaped).join("|");
	const words = text.replace(CODE, (code) => " ".repeat(code.length));
	return [...words.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_@./-])@(${any})(?![\\p{L}\\p{N}_/-]|[.@][\\p{L}\\p{N}])`, "giu"))]
		.map((match) => ({ start: match.index, end: match.index + match[0].length, person: names.get(match[1].toLowerCase()) }));
}

export function namedIn(text, people) {
	const found = new Set(mentionsIn(text, people).map(({ person }) => person));
	return { people: people.filter((person) => found.has(person)), tiny: found.has(TINY) };
}

// The people a sent message went to, as its text may name them. Whoever was named by an invitation and joined with it
// since has a handle in the project `now`, which shows in place of what was typed.
export const recipients = (to = [], project) => to.map(({ id, name }) => {
	const member = project?.members?.find(({ invite }) => invite === id);
	const now = member && peopleIn(project).find((person) => person.id === member.id).handle;
	return { id, name, handle: short(name), ...(now && { now }) };
});
// The same people as they are now: whoever was named by an invitation has a name once they joined with it.
export const joined = (to, project) => to?.map((person) => project?.members?.find(({ invite }) => invite === person.id) ?? person);

// Where a message goes: the people it names, and whether Tiny gets it.
export function route(text, people) {
	const { people: to, tiny } = namedIn(text, people);
	return { to, tiny: tiny || !to.length };
}

// The @ being typed before the caret: where it starts and what follows it, which can be an address or hold one space for
// a last name.
export function mentionAt(text, caret) {
	const match = /(?:^|[^\p{L}\p{N}_@./`-])@([\p{L}\p{N}_'’.+@-]*(?: [\p{L}\p{N}_'’-]+)?)$/u.exec(text.slice(0, caret));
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
