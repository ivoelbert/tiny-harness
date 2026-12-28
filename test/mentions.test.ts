import assert from "node:assert/strict";
import { test } from "node:test";
import { answering, mentionAt, namedIn, peopleIn, route, suggested, toWords } from "../public/mentions.js";

const project = { owner: { id: "ivo", name: "Ivo Elbert" }, members: [{ id: "ana", name: "Ana Ruiz" }, { id: "bo", name: "Bo" }, { id: "me", name: "Max" }] };
const people = peopleIn(project, "me");
const names = (text) => { const { people: found, tiny } = namedIn(text, people); return [...found.map((p) => p.id), ...tiny ? ["tiny"] : []].join(); };

test("a text names people by first or whole name, and code, addresses and packages name nobody", () => {
	assert.deepEqual(people.map((p) => p.handle), ["Ivo", "Ana", "Bo"]);
	for (const [text, expected] of [
		["@Ana look", "ana"], ["hey @ana, and @BO.", "ana,bo"], ["(@Ana Ruiz)", "ana"], ["@Ana’s fix", "ana"], ["@tiny fix it, @Ana review", "ana,tiny"],
		["Ana look", ""], ["@Anabel", ""], ["me@ana.com", ""], ["npm i @ana/ui", ""], ["@ana.dev", ""], ["`@Ana`", ""], ["```\n@Ana\n```", ""], ["```\n@Ana", ""], ["@Max", ""],
	]) assert.equal(names(text), expected, text);
	const twins = peopleIn({ members: [{ id: "1", name: "Ana Ruiz" }, { id: "2", name: "Ana Gil" }, { id: "3", name: "Tiny Tim" }, { id: "4", name: "a+b (x)" }] }, "me");
	assert.deepEqual(twins.map((p) => p.handle), ["Ana Ruiz", "Ana Gil", "Tiny Tim", "a+b"]);
	assert.deepEqual(namedIn("@Ana or @Ana Gil", twins).people.map((p) => p.id), ["2"]);
	assert.deepEqual([namedIn("@Tiny Tim", twins).tiny, namedIn("@Tiny go", twins).tiny], [false, true]);
	assert.deepEqual(peopleIn(undefined, "me"), []);
});

test("a message goes to the agent unless it names or answers someone, and the person has the last word", () => {
	const to = (text, options?) => { const r = route(text, people, options); return [...r.to.map((p) => p.id), ...r.tiny ? ["tiny"] : []].join(); };
	const replyTo = answering({ from: "ivo", to: ["me", "ana"] }, "me", people);
	assert.deepEqual(replyTo.map((p) => p.id), ["ivo", "ana"]);
	assert.equal(to("Fix it"), "tiny");
	assert.equal(to("@Ana look"), "ana");
	assert.equal(to("@Tiny fix it, @Ana review"), "ana,tiny");
	assert.equal(to("Looks good", { replyTo }), "ivo,ana");
	assert.equal(to("@Bo what do you think?", { replyTo }), "bo");
	assert.equal(to("@Tiny go ahead", { replyTo }), "tiny");
	for (const [chosen, expected] of [["tiny", "tiny"], ["both", "ivo,ana,tiny"], ["people", "ivo,ana"]]) assert.equal(to("Go", { replyTo, chosen }), expected);
	assert.equal(to("Go", { chosen: "people" }), "tiny", "Without anyone to send it to, it is the agent's.");
	for (const said of [undefined, { from: "me", to: ["ana"] }, { from: "ivo", to: ["ana"] }, { from: "ivo", to: [] }]) assert.deepEqual(answering(said, "me", people), []);
});

test("typing @ suggests people and Tiny until the name ends", () => {
	const at = (text) => mentionAt(text, text.length);
	assert.deepEqual(at("Hey @an"), { start: 4, query: "an" });
	assert.deepEqual(at("@"), { start: 0, query: "" });
	assert.deepEqual(at("@Ana Ru"), { start: 0, query: "Ana Ru" });
	for (const text of ["me@an", "@an/", "`@an", "@Ana, look", "no"]) assert.equal(at(text), null, text);
	assert.deepEqual(suggested("", people).map((p) => p.name), ["Ivo Elbert", "Ana Ruiz", "Bo", "Tiny"]);
	assert.deepEqual(suggested("ru", people).map((p) => p.id), ["ana"]);
	assert.deepEqual(suggested("Ana look at", people), []);
	assert.equal(toWords([{ id: "me", name: "Max" }], "me", true), "To you and Tiny");
	assert.equal(toWords(people, "me", true), "To Ivo Elbert, Ana Ruiz, Bo and Tiny");
	assert.equal(toWords([...people, { id: "jo", name: "Jo" }], "me", true), "To Ivo Elbert, Ana Ruiz, 2 more and Tiny");
});
