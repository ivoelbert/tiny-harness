// Draws one chart from the JSON in #data, for its picture and for the interactive page. It runs inlined in a page of
// its own, without a network or an origin (src/chart.ts), so it uses nothing but the browser. src/chart.ts has
// already checked the data. Text always goes in through textContent.
(() => {
	const chart = JSON.parse(document.getElementById("data").textContent);
	const plot = document.getElementById("plot"), tip = document.getElementById("tip"), legend = document.getElementById("legend"), reset = document.getElementById("reset");
	const { x, horizontal, stacked } = chart;
	const series = chart.series.map((s, i) => ({ ...s, type: s.type ?? chart.type, color: `var(--s${i + 1})`, on: true }));
	const bars = series.some(s => s.type === "bar");
	const time = typeof x[0] === "string" && x.every(v => /^\d{4}-\d\d/.test(v));
	const at = time ? x.map(v => Date.parse(v.length === 7 ? v + "-01" : /T.*\d$/.test(v) && !/[+-]\d\d:\d\d$/.test(v) ? v + "Z" : v)) : typeof x[0] === "number" ? x : null;
	// Bars and names stand at equal distances. Lines over dates or numbers stand where they belong.
	const pos = at && !bars ? at : x.map((_, i) => i);
	const full = pos === at ? [pos[0], pos.at(-1)] : [-0.5, x.length - 0.5];
	if (full[0] === full[1]) { full[0] -= 1; full[1] += 1; }
	let range = full, picked = -1, scale;

	const node = (tag, attrs = {}, text) => {
		const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
		for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
		if (text !== undefined) el.textContent = text;
		return el;
	};
	const html = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text ?? "" });
	const canvas = document.createElement("canvas").getContext("2d");
	const width = text => { canvas.font = `12px ${getComputedStyle(document.body).fontFamily}`; return canvas.measureText(text).width; };
	const fit = (text, room) => {
		if (width(text) <= room) return text;
		let end = text.length;
		while (end > 1 && width(text.slice(0, end) + "…") > room) end--;
		return text.slice(0, end).trimEnd() + "…";
	};

	const unit = text => (chart.prefix ?? "") + text + (chart.suffix ?? "");
	const signed = (value, text) => (value < 0 ? "−" : "") + unit(text);
	const exact = value => signed(value, Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: Math.abs(value) < 1 ? 4 : 2 }));
	const short = (value, step) => signed(value, step >= 1000 || Math.abs(value) >= 10_000
		? Math.abs(value).toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 })
		: Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: Math.max(0, Math.min(6, 1 - Math.floor(Math.log10(step)))) }));
	const date = (value, options) => new Date(value).toLocaleDateString("en-US", { timeZone: "UTC", ...options });
	const clock = value => new Date(value).toLocaleTimeString("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit" });
	const monthly = time && x.every(v => v.length === 7), daily = time && x.every(v => v.length <= 10);
	const name = i => !time ? String(x[i])
		: monthly ? date(at[i], { month: "short", year: "numeric" })
		: date(at[i], { day: "numeric", month: "short", year: "numeric" }) + (daily ? "" : `, ${clock(at[i])} UTC`);
	const spansYears = time && new Date(at[0]).getUTCFullYear() !== new Date(at.at(-1)).getUTCFullYear();
	const brief = i => !time ? String(x[i])
		: monthly ? date(at[i], spansYears ? { month: "short", year: "2-digit" } : { month: "short" })
		: daily ? date(at[i], { day: "numeric", month: "short" }) : clock(at[i]);

	function steps(low, high, count) {
		const rough = (high - low) / count, power = 10 ** Math.floor(Math.log10(rough));
		return [1, 2, 2.5, 5, 10].map(n => n * power).find(step => step >= rough * 0.999);
	}
	function numbers(low, high, count) {
		const step = steps(low, high, count), out = [];
		for (let n = Math.ceil(low / step - 1e-9); n * step <= high + step * 1e-9; n++) out.push(+(n * step).toPrecision(12));
		return { step, out };
	}
	const HOUR = 3_600_000, DAY = 24 * HOUR;
	function dates(low, high, count) {
		const rough = (high - low) / count;
		const step = [60_000, 300_000, 900_000, 1_800_000, HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY].find(s => s >= rough);
		const out = [];
		if (step) {
			for (let t = Math.ceil(low / step) * step; t <= high; t += step) {
				const midnight = t % DAY === 0;
				out.push([t, step < DAY && !midnight ? clock(t) : date(t, { day: "numeric", month: "short" })]);
			}
			return out;
		}
		const months = [1, 2, 3, 6].find(n => n * 30.4 * DAY >= rough) ?? 12 * Math.max(1, steps(0, rough / (365.25 * DAY), 1));
		const first = new Date(low), whole = Math.ceil((first.getUTCFullYear() * 12 + first.getUTCMonth()) / months) * months;
		for (let m = whole; ; m += Math.max(1, Math.round(months))) {
			const t = Date.UTC(Math.floor(m / 12), m % 12, 1);
			if (t > high) return out;
			if (t >= low) out.push([t, m % 12 === 0 ? String(m / 12) : date(t, { month: "short" })]);
		}
	}

	// Each series as pairs of [from, to]. Stacked ones start where the series below them ends.
	function layers() {
		const up = x.map(() => 0), down = x.map(() => 0);
		return series.filter(s => s.on).map(s => ({ ...s, spans: s.values.map((value, i) => {
			if (value === null) return null;
			if (!stacked || (s.type !== "bar" && s.type !== "area")) return [0, value];
			const side = value < 0 ? down : up, from = side[i];
			side[i] += value;
			return [from, side[i]];
		}) }));
	}

	function draw() {
		const box = plot.getBoundingClientRect(), W = Math.max(240, box.width), H = Math.max(160, box.height);
		const shown = layers(), visible = pos.map(p => p >= range[0] && p <= range[1]);
		const grounded = shown.some(s => s.type === "bar" || s.type === "area");
		let low = Infinity, high = -Infinity;
		for (const s of shown) s.spans.forEach((span, i) => {
			if (!span || !visible[i]) return;
			low = Math.min(low, span[1]);
			high = Math.max(high, span[1]);
		});
		if (low > high) { low = 0; high = 1; }
		if (grounded || (low > 0 && low < high * 0.4)) low = Math.min(0, low);
		if (grounded || (high < 0 && high > low * 0.4)) high = Math.max(0, high);
		if (low === high) { low -= Math.abs(low) / 2 || 1; high += Math.abs(high) / 2 || 1; }
		const step = steps(low, high, horizontal ? Math.max(2, W / 130) : Math.max(2, H / 70));
		low = Math.floor(low / step + 1e-9) * step;
		high = Math.ceil(high / step - 1e-9) * step;
		const ticks = numbers(low, high, (high - low) / step);
		const labels = ticks.out.map(v => short(v, step));

		const svg = node("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": chart.title });
		const grid = node("g", { class: "grid" }), marks = node("g"), axis = node("g", { class: "axis" }), over = node("g", { class: "over" });
		svg.append(grid, marks, axis, over);

		if (horizontal) {
			const names = x.map((_, i) => name(i));
			const left = Math.min(W * 0.36, Math.max(...names.map(width)) + 14);
			const total = shown.map(s => s.values), single = shown.length === 1;
			const right = single ? Math.max(...total[0].map(v => v === null ? 0 : width(exact(v)))) + 12 : 10;
			const X = v => left + (v - low) / (high - low) * (W - left - right), row = (H - 24) / x.length;
			ticks.out.forEach((v, i) => {
				grid.append(node("line", { x1: X(v), x2: X(v), y1: 0, y2: H - 24, class: v === 0 ? "zero" : "" }));
				if (!single) axis.append(node("text", { x: X(v), y: H - 6, "text-anchor": "middle" }, labels[i]));
			});
			if (single) grid.replaceChildren(node("line", { x1: X(0), x2: X(0), y1: 0, y2: H - 24, class: "zero" }));
			const thick = Math.min(30, row * 0.72), lane = stacked ? thick : thick / shown.length;
			x.forEach((_, i) => {
				const middle = row * (i + 0.5);
				axis.append(node("text", { x: left - 10, y: middle + 4, "text-anchor": "end", class: "name" }, fit(names[i], left - 12)));
				shown.forEach((s, n) => {
					if (!s.spans[i]) return;
					const [a, b] = s.spans[i].map(X);
					marks.append(node("rect", { x: Math.min(a, b), y: middle - thick / 2 + (stacked ? 0 : n * lane), width: Math.max(1, Math.abs(b - a)), height: Math.max(1, lane - (stacked || single ? 0 : 1)), fill: s.color, "data-i": i }));
					if (single) axis.append(node("text", { x: Math.max(a, b) + 7, y: middle + 4, class: "value" }, exact(s.values[i])));
				});
			});
			scale = { W, H, single, top: 0, bottom: H - 24, middle: i => [Math.min(W - right, X(Math.max(...shown.map(s => s.spans[i]?.[1] ?? 0)))), row * (i + 0.5)], find: (_, y) => Math.max(0, Math.min(x.length - 1, Math.floor(y / row))) };
			plot.replaceChildren(svg);
			return mark();
		}

		const left = Math.max(...labels.map(width)) + 12, right = 14, top = (chart.marks?.length ? 34 : 12) + (chart.yLabel ? 18 : 0), bottom = H - (chart.xLabel ? 46 : 26);
		const X = p => left + (p - range[0]) / (range[1] - range[0]) * (W - left - right);
		const Y = v => bottom - (v - low) / (high - low) * (bottom - top);
		if (chart.yLabel) axis.append(node("text", { x: 0, y: 12, class: "label" }, fit(chart.yLabel, W)));
		if (chart.xLabel) axis.append(node("text", { x: (left + W - right) / 2, y: H - 6, "text-anchor": "middle", class: "label" }, fit(chart.xLabel, W - left)));
		ticks.out.forEach((v, i) => {
			grid.append(node("line", { x1: left, x2: W - right, y1: Y(v), y2: Y(v), class: v === 0 ? "zero" : "" }));
			axis.append(node("text", { x: left - 10, y: Y(v) + 4, "text-anchor": "end" }, labels[i]));
		});

		let across;
		if (pos !== at) {
			const seen = x.map((_, i) => i).filter(i => visible[i]), room = (W - left - right) / (range[1] - range[0]);
			const widest = Math.max(...seen.map(i => width(brief(i)))), every = Math.max(1, Math.ceil((Math.min(widest, 110) + 12) / room));
			across = seen.filter((_, n) => n % every === 0).map(i => [i, fit(brief(i), Math.max(room * every - 6, 24))]);
		} else if (time) across = dates(...range, Math.max(2, (W - left) / 90));
		else across = numbers(...range, Math.max(2, (W - left) / 80)).out.map(v => [v, String(v)]);
		let end = -Infinity;
		for (const [p, text] of across) {
			const half = width(text) / 2, center = Math.max(left - 8 + half, Math.min(W - half, X(p)));
			if (center - half < end + 10) continue;
			end = center + half;
			axis.append(node("text", { x: center, y: bottom + 19, "text-anchor": "middle" }, text));
		}

		const clip = node("clipPath", { id: "clip" });
		clip.append(node("rect", { x: left - 5, y: top - 5, width: W - left - right + 10, height: bottom - top + 10 }));
		svg.prepend(clip);
		marks.setAttribute("clip-path", "url(#clip)");
		const slot = (W - left - right) / (range[1] - range[0]), columns = shown.filter(s => s.type === "bar");
		const thick = Math.min(slot * (slot > 8 ? 0.74 : 0.9), 72 * (stacked ? 1 : columns.length || 1)), lane = stacked ? thick : thick / (columns.length || 1);
		const point = (s, i) => [X(pos[i]).toFixed(1), Y(s.spans[i][1]).toFixed(1)];
		// Lines come last, because an average usually runs through its own dots or bars.
		for (const type of ["bar", "area", "dot", "line"]) for (const s of shown) {
			if (s.type !== type) continue;
			if (type === "bar") {
				const n = stacked ? 0 : columns.indexOf(s);
				s.spans.forEach((span, i) => {
					if (!span || !visible[i]) return;
					const [a, b] = span.map(Y);
					marks.append(node("rect", { x: X(i) - thick / 2 + n * lane, y: Math.min(a, b), width: Math.max(0.5, lane - (lane > 4 && !stacked && columns.length > 1 ? 1 : 0)), height: Math.max(a === b ? 0 : 1, Math.abs(a - b)), fill: s.color, "data-i": i }));
				});
				continue;
			}
			if (type === "dot") {
				const many = s.values.length > 150, dots = node("g", { fill: s.color, opacity: many ? 0.45 : 1 });
				s.spans.forEach((span, i) => { if (span && visible[i]) { const [cx, cy] = point(s, i); dots.append(node("circle", { cx, cy, r: many ? 2.4 : 4 })); } });
				marks.append(dots);
				continue;
			}
			// A gap in the data is a gap in the line. A value between two gaps is a dot, so it isn't lost.
			const runs = [];
			s.spans.forEach((span, i) => { if (!span) return; if (i && s.spans[i - 1]) runs.at(-1).push(i); else runs.push([i]); });
			for (const run of runs) {
				const line = run.map(i => point(s, i).join(" ")).join("L");
				if (type === "area" && run.length > 1) {
					const under = [...run].reverse().map(i => `${X(pos[i]).toFixed(1)} ${Y(s.spans[i][0]).toFixed(1)}`).join("L");
					marks.append(node("path", { d: `M${line}L${under}Z`, fill: s.color, opacity: stacked ? 0.9 : 0.16 }));
				}
				if (run.length === 1) marks.append(node("circle", { cx: point(s, run[0])[0], cy: point(s, run[0])[1], r: runs.length > 60 ? 1.6 : 3, fill: s.color }));
				else if (type === "line" || !stacked) marks.append(node("path", { d: `M${line}`, fill: "none", stroke: s.color, "stroke-width": 2.25, "stroke-linejoin": "round", "stroke-linecap": "round" }));
			}
		}

		// Notes stand over the plot in one row. One that would run into the last keeps its line and loses its words.
		end = -Infinity;
		for (const { at: where, label } of [...chart.marks ?? []].sort((a, b) => x.indexOf(a.at) - x.indexOf(b.at))) {
			const p = pos[x.indexOf(where)];
			if (p < range[0] || p > range[1]) continue;
			const text = fit(label, W / 3), half = width(text) / 2, center = Math.max(left + half, Math.min(W - half, X(p)));
			axis.append(node("line", { x1: X(p), x2: X(p), y1: top - 8, y2: bottom, class: "note" }));
			if (center - half < end + 10) continue;
			end = center + half;
			axis.append(node("text", { x: center, y: top - 14, "text-anchor": "middle", class: "note" }, text));
		}
		scale = { W, H, left, right, top, bottom, X, Y, shown,
			middle: i => [X(pos[i]), top], value: px => range[0] + (px - left) / (W - left - right) * (range[1] - range[0]),
			find(px) {
				const p = this.value(px);
				let best = -1;
				pos.forEach((q, i) => { if (visible[i] && shown.some(s => s.spans[i]) && (best < 0 || Math.abs(q - p) < Math.abs(pos[best] - p))) best = i; });
				return best;
			} };
		plot.replaceChildren(svg);
		mark();
	}

	// The reading under the pointer: a line, a ring on each series, and every value beside it.
	function mark() {
		const svg = plot.firstChild, over = svg?.querySelector(".over");
		if (!over) return;
		over.replaceChildren();
		// A ranking already has its values beside its bars.
		tip.hidden = picked < 0 || (horizontal && scale.single);
		for (const rect of svg.querySelectorAll("rect[data-i]")) rect.classList.toggle("dim", picked >= 0 && Number(rect.dataset.i) !== picked);
		if (tip.hidden) return;
		const [px, py] = scale.middle(picked);
		if (!horizontal) {
			if (!bars) over.append(node("line", { x1: px, x2: px, y1: scale.top, y2: scale.bottom, class: "cross" }));
			for (const s of scale.shown) if (s.spans[picked] && s.type !== "bar") over.append(node("circle", { cx: px, cy: scale.Y(s.spans[picked][1]), r: 4.5, fill: s.color, class: "ring" }));
		}
		const rows = series.filter(s => s.on && s.values[picked] !== null);
		tip.replaceChildren(html("strong", "", name(picked)), ...rows.map(s => {
			const row = html("div", "row"), key = html("i", "key");
			key.style.background = s.color;
			row.append(key, html("span", "", s.name), html("b", "", exact(s.values[picked])));
			return row;
		}));
		const w = tip.offsetWidth, h = tip.offsetHeight, beside = px + 14 + w > scale.W ? px - 14 - w : px + 14;
		tip.style.left = `${Math.max(0, Math.min(scale.W - w, beside))}px`;
		tip.style.top = `${Math.max(0, Math.min(scale.H - h, horizontal ? py - h / 2 : py + 4))}px`;
	}
	const pick = i => { if (i !== picked) { picked = i; mark(); } };
	const zoom = next => { range = next; reset.hidden = next === full; picked = -1; draw(); };

	let from = null, band;
	const inside = event => { const box = plot.getBoundingClientRect(); return [event.clientX - box.left, event.clientY - box.top]; };
	plot.addEventListener("pointermove", event => {
		const [px, py] = inside(event);
		if (from !== null && Math.abs(px - from) > 4) {
			picked = -1;
			mark();
			band = [from, px].map(p => Math.max(scale.left, Math.min(scale.W - scale.right, p))).sort((a, b) => a - b);
			plot.querySelector(".over").replaceChildren(node("rect", { x: band[0], y: scale.top, width: band[1] - band[0], height: scale.bottom - scale.top, class: "band" }));
			return;
		}
		pick(scale.find(px, py));
	});
	plot.addEventListener("pointerdown", event => {
		const [px, py] = inside(event);
		pick(scale.find(px, py));
		if (event.pointerType !== "mouse" || event.button || horizontal || x.length < 8) return;
		from = px;
		band = null;
		plot.setPointerCapture(event.pointerId);
	});
	const drop = () => {
		const chosen = band;
		from = band = null;
		if (!chosen) return;
		const next = chosen.map(scale.value);
		if (pos.filter(p => p >= next[0] && p <= next[1]).length >= 3) zoom(next);
		else draw();
	};
	plot.addEventListener("pointerup", drop);
	plot.addEventListener("pointercancel", () => { from = band = null; pick(-1); });
	plot.addEventListener("pointerleave", event => { if (from === null && event.pointerType === "mouse") pick(-1); });
	plot.addEventListener("dblclick", () => { if (range !== full) zoom(full); });
	reset.addEventListener("click", () => zoom(full));
	plot.addEventListener("keydown", event => {
		const move = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
		if (event.key === "Escape") return range !== full && picked < 0 ? zoom(full) : pick(-1);
		if (!move) return;
		event.preventDefault();
		let next = picked < 0 ? (move > 0 ? 0 : x.length - 1) : picked + move;
		while (pos[next] < range[0]) next++;
		if (next >= 0 && next < x.length && pos[next] <= range[1]) pick(next);
	});
	plot.addEventListener("blur", () => pick(-1));

	if (series.length > 1) legend.append(...series.map(s => {
		const button = html("button", "", s.name), key = html("i", "key");
		button.type = "button";
		button.setAttribute("aria-pressed", "true");
		key.style.background = s.color;
		button.prepend(key);
		button.addEventListener("click", () => {
			// The last one left stays: an empty plot says nothing.
			if (s.on && series.filter(other => other.on).length === 1) return;
			s.on = !s.on;
			button.setAttribute("aria-pressed", String(s.on));
			draw();
		});
		return button;
	}));
	legend.hidden = series.length < 2;
	document.fonts.ready.then(() => {
		draw();
		new ResizeObserver(draw).observe(plot);
		document.documentElement.dataset.ready = "";
	});
})();
