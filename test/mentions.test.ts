import assert from "node:assert/strict";
import { test } from "node:test";
import { joined, mentionAt, mentionsIn, namedIn, peopleIn, recipients, route, suggested, toWords } from "../public/mentions.js";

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

test("a message goes to the agent unless it names someone", () => {
	const to = (text) => { const r = route(text, people); return [...r.to.map((p) => p.id), ...r.tiny ? ["tiny"] : []].join(); };
	for (const [text, expected] of [["Fix it", "tiny"], ["@Ana look", "ana"], ["@Tiny fix it, @Ana review", "ana,tiny"], ["@Tiny go ahead", "tiny"]]) assert.equal(to(text), expected, text);
});

test("typing @ suggests people and Tiny until the name ends", () => {
	const at = (text) => mentionAt(text, text.length);
	assert.deepEqual(at("Hey @an"), { start: 4, query: "an" });
	assert.deepEqual(at("@"), { start: 0, query: "" });
	assert.deepEqual(at("@Ana Ru"), { start: 0, query: "Ana Ru" });
	assert.deepEqual(at("cc @cy.lee@ex"), { start: 3, query: "cy.lee@ex" });
	for (const text of ["me@an", "@an/", "`@an", "@Ana, look", "no"]) assert.equal(at(text), null, text);
	assert.deepEqual(suggested("", people).map((p) => p.name), ["Ivo Elbert", "Ana Ruiz", "Bo", "Tiny"]);
	assert.deepEqual(suggested("ru", people).map((p) => p.id), ["ana"]);
	assert.deepEqual(suggested("Ana look at", people), []);
	assert.equal(toWords([{ id: "me", name: "Max" }], "me", true), "To you and Tiny");
	assert.equal(toWords(people, "me", true), "To Ivo Elbert, Ana Ruiz, Bo and Tiny");
	assert.equal(toWords([...people, { id: "jo", name: "Jo" }], "me", true), "To Ivo Elbert, Ana Ruiz, 2 more and Tiny");
});

test("a sent message sets apart the names of those it went to, where they were typed", () => {
	const marks = (text) => mentionsIn(text, recipients([{ id: "ana", name: "Ana Ruiz" }])).map(({ start, end }) => text.slice(start, end));
	assert.deepEqual(marks("🙂 `@Ana` @ana, @Ana Ruiz and @Tiny, not @Bo or @ana/ui"), ["@ana", "@Ana Ruiz", "@Tiny"]);
	assert.deepEqual(marks("no names"), []);
});

test("someone who was invited is named by their address until they join", () => {
	const invites = [{ id: "i1", email: "cy.lee@example.org" }, { id: "i2", email: "ana@example.org" }, { id: "i3", email: "tiny@example.org" }];
	const crowd = peopleIn({ ...project, invites }, "me");
	assert.deepEqual(crowd.filter((p) => p.invited).map((p) => p.handle), ["cy.lee", "ana@example.org", "tiny@example.org"]);
	assert.deepEqual(crowd.filter((p) => !p.invited), people, "nobody in the project gets another handle");
	const to = (text) => route(text, crowd).to.map((p) => p.id).join();
	for (const [text, expected] of [["@cy.lee look", "i1"], ["ask @cy.lee.", "i1"], ["@cy.lee@example.org look", "i1"], ["@ana look", "ana"], ["@ana@example.org look", "i2"], ["@ana@other.org look", ""], ["@cy look", ""], ["cy.lee@example.org", ""]]) assert.equal(to(text), expected, text);
	assert.deepEqual(peopleIn({ invites: invites.slice(0, 1) }, "me").map((p) => p.id), ["i1"], "also before anyone else is in the project");
	assert.deepEqual(suggested("cy.l", crowd).map((p) => p.id), ["i1"]);

	const sent = [{ id: "i1", name: "cy.lee@example.org" }];
	assert.deepEqual(mentionsIn("@cy.lee look", recipients(sent)).length, 1);
	const now = { members: [{ id: "cy", name: "Cy Lee", invite: "i1" }] };
	assert.equal(toWords(joined(sent, project), "me", false), "To cy.lee@example.org");
	assert.equal(toWords(joined(sent, now), "me", false), "To Cy Lee");
	assert.equal(toWords(joined(sent, now), "cy", false), "To you");
	assert.deepEqual(recipients(sent, project), recipients(sent), "until they join, their address is all there is");
	assert.deepEqual(mentionsIn("Hello @cy.lee !", recipients(sent, now)).map(({ person }) => person.now), ["Cy"]);
	const twins = { members: [...now.members, { id: "cy2", name: "Cy Gil" }] };
	assert.equal(recipients(sent, twins)[0].now, "Cy Lee", "as the project names them");
});
