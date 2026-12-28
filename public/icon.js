// A project's own icon. Whatever picture an admin picks becomes one square PNG here, so the Worker keeps a single small
// size and every device draws the same thing. macos/Core/ProjectIcon.swift is the twin of this file: change them together.
import { drawEmblem, emblemOf } from "./emblem.js";

const SIDE = 256;
// How much of the square a mark on a ground takes.
const INSET = 176;

// Where a picture goes, from the pixels of a small copy of it (RGBA): `scale` it, then put the point `x`, `y` in the
// middle. A photo or a finished app icon fills the square. A mark on its own stands on white, or on black when the mark
// itself is light, so it reads in both themes.
export function placeIcon(pixels, width, height) {
	let left = width, right = -1, top = height, bottom = -1, light = 0, solid = 0;
	for (let y = 0, i = 0; y < height; y++) {
		for (let x = 0; x < width; x++, i += 4) {
			// A soft shadow around a mark is not part of it.
			if (pixels[i + 3] < 128) continue;
			left = Math.min(left, x);
			right = Math.max(right, x);
			top = Math.min(top, y);
			bottom = y;
			light += 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
			solid++;
		}
	}
	if (!solid) return null;
	const w = right - left + 1, h = bottom - top + 1, full = solid / (w * h);
	// Rounded corners leave about a twentieth of a square clear. A little closer in, ours cover them.
	const scale = full > 0.9 ? SIDE / Math.min(w, h) * (full < 1 ? 1.06 : 1) : INSET / Math.max(w, h);
	return { scale, x: left + w / 2, y: top + h / 2, ground: light / solid > 190 ? "#1c1b19" : "#ffffff" };
}

const read = (file) => new Promise((resolve, reject) => {
	const reader = new FileReader();
	reader.onload = () => resolve(reader.result);
	reader.onerror = () => reject(reader.error);
	reader.readAsDataURL(file);
});
function canvasOf(width, height) {
	const context = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d", { willReadFrequently: true });
	context.imageSmoothingQuality = "high";
	return context;
}

// The icon a file makes, as base64.
export async function makeIcon(file) {
	const image = new Image();
	image.src = await read(file);
	await image.decode();
	// A vector may name no size of its own.
	const width = image.naturalWidth || SIDE, height = image.naturalHeight || SIDE, small = Math.min(1, SIDE / Math.max(width, height));
	const w = Math.max(1, Math.round(width * small)), h = Math.max(1, Math.round(height * small));
	const sample = canvasOf(w, h);
	sample.drawImage(image, 0, 0, w, h);
	const place = placeIcon(sample.getImageData(0, 0, w, h).data, w, h);
	if (!place) throw new Error("Nothing to see in this image");
	const context = canvasOf(SIDE, SIDE);
	context.fillStyle = place.ground;
	context.fillRect(0, 0, SIDE, SIDE);
	context.drawImage(image, SIDE / 2 - place.x * place.scale, SIDE / 2 - place.y * place.scale, w * place.scale, h * place.scale);
	return context.canvas.toDataURL("image/png").split(",")[1];
}

export const iconUrl = (project) => project.icon && `/api/projects/${project.id}/icon?v=${project.icon}`;
export function drawIcon(src, className = "") {
	const image = new Image();
	image.className = `emblem ${className}`;
	image.alt = "";
	image.draggable = false;
	// Its ground shows until it is read. The next one with this address is there at once.
	image.decoding = "sync";
	image.src = src;
	return image;
}
// How a project looks: its own icon, or its emblem.
export const drawProject = (project, className) => project.icon ? drawIcon(iconUrl(project), className) : drawEmblem(emblemOf(project), className);
