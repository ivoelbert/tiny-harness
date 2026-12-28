// A project's emblem: four shapes, each one of ten cuts of a square, always in ink. It is told apart by its form and
// never by color, because a color here means something (docs/design.md). A project starts with the one its id gives, so
// it is the same on every device and after a rename, until an admin chooses another. macos/Core/Emblem.swift is the
// twin of this file: change them together.

// Every outline runs clockwise, so neighbors in one path join without a seam.
const CUTS = [
	(x, y) => `M${x} ${y}h10a10 10 0 0 1-10 10z`,
	(x, y) => `M${x + 10} ${y}v10a10 10 0 0 1-10-10z`,
	(x, y) => `M${x + 10} ${y + 10}h-10a10 10 0 0 1 10-10z`,
	(x, y) => `M${x} ${y + 10}v-10a10 10 0 0 1 10 10z`,
	(x, y) => `M${x} ${y}h10l-10 10z`,
	(x, y) => `M${x + 10} ${y}v10l-10-10z`,
	(x, y) => `M${x + 10} ${y + 10}h-10l10-10z`,
	(x, y) => `M${x} ${y + 10}v-10l10 10z`,
	(x, y) => `M${x} ${y}h10v10h-10z`,
	(x, y) => `M${x + 5} ${y}a5 5 0 0 1 0 10a5 5 0 0 1 0-10z`,
];
const KNOWN = /^[0-9]{4}$/;

// The emblem an id gives: a digit for each quarter, from the top left across. Neighbors in that order differ.
export function givenEmblem(id) {
	let hash = 2166136261;
	for (const byte of new TextEncoder().encode(id)) hash = Math.imul(hash ^ byte, 16777619) >>> 0;
	let digits = "", last = -1;
	for (let i = 0; i < 4; i++) {
		hash = Math.imul(hash ^ (hash >>> 13), 1274126177) >>> 0;
		let cut = hash % 10;
		if (cut === last) cut = (cut + 3) % 10;
		digits += last = cut;
	}
	return digits;
}
export const emblemOf = (project) => KNOWN.test(project.emblem ?? "") ? project.emblem : givenEmblem(project.id);
// Others to choose from, all different and none of `besides`.
export function moreEmblems(count, besides = []) {
	const found = new Set();
	while (found.size < count) {
		const emblem = givenEmblem(crypto.randomUUID());
		if (!besides.includes(emblem)) found.add(emblem);
	}
	return [...found];
}

export function drawEmblem(emblem, className = "") {
	const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	svg.setAttribute("class", `emblem ${className}`);
	svg.setAttribute("viewBox", "0 0 32 32");
	svg.setAttribute("aria-hidden", "true");
	const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
	path.setAttribute("d", [...emblem].map((cut, i) => CUTS[cut](6 + (i % 2) * 10, 6 + (i >> 1) * 10)).join(""));
	svg.append(path);
	return svg;
}
