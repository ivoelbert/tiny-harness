// The track on a workflow's card (public/track.js): its map in one row, with the way a run went. It has a stop for each
// step at the top level, and the ways one can go fan out between two stops. What is inside a way is on the workflow's
// page. Core/Workflows.swift says what a run lights.
import SwiftUI

struct WorkflowTrack: View {
	let steps: [FlowStep]
	let starts: Starts?
	let run: Run?
	// Until it is measured, a phone has no room for words.
	@State private var wordy = !Th.phone

	// A long one names its first steps and its last, and counts those between.
	private enum Part { case stop([FlowStep]), ways(FlowStep, last: Bool) }
	private var parts: [Part] {
		let folded = steps.count > 6 ? Array(steps[4 ..< steps.count - 1]) : []
		return steps.enumerated().flatMap { index, step -> [Part] in
			if !folded.isEmpty, index >= 4, index < steps.count - 1 { return index == 4 ? [.stop(folded)] : [] }
			return (step.kind == "together" ? [] : [.stop([step])]) + (step.lanes == nil && step.paths == nil ? [] : [.ways(step, last: index == steps.count - 1)])
		}
	}

	var body: some View {
		let parts = parts, least = parts.reduce(CGFloat(112)) { if case .ways = $1 { $0 + 150 } else { $0 + 112 } }
		VStack(alignment: .leading, spacing: 9) {
			if wordy { row(parts, words: true, dots: false) } else {
				// Too narrow for words at every stop: the shape stays, and one line says when it starts.
				ViewThatFits(in: .horizontal) {
					row(parts, words: false, dots: false)
					row(parts, words: false, dots: true)
				}
				Text(starts?.text ?? "When you run it").font(.ui(13)).foregroundStyle(Th.ink2).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
			}
		}
		.frame(maxWidth: .infinity, alignment: .leading)
		.onGeometryChange(for: Bool.self) { $0.size.width >= least } action: { wordy = $0 }
		.animation(Th.ease(0.2), value: run)
	}

	private func row(_ parts: [Part], words: Bool, dots: Bool) -> some View {
		let light = TrackLight(run)
		return HStack(alignment: .top, spacing: 0) {
			TrackStop(who: starts?.who ?? "you", text: words ? starts?.text ?? "When you run it" : nil, start: true, look: light == nil ? .plain : .on, line: parts.isEmpty ? nil : leads(to: parts.first, light))
			ForEach(Array(parts.enumerated()), id: \.offset) { index, part in
				let next = index + 1 < parts.count ? parts[index + 1] : nil
				switch part {
				case .stop(let steps):
					let here = light?.here(steps)
					TrackStop(who: steps[0].who, more: steps.count > 1 ? steps.count : nil, text: words ? steps.count > 1 ? "\(steps.count) more steps" : steps[0].text : nil,
						note: here?.kind == "each" ? light?.trace.part.map { "\($0.item), \($0.k) of \($0.n)" } : nil,
						look: light?.look(light!.reached(steps)) ?? .plain, here: here == nil ? nil : light?.at, line: next.map { leads(to: $0, light) })
				case .ways(let step, let last):
					TrackWays(step: step, last: last, light: light, onward: leads(to: next, light), dots: dots)
				}
			}
		}
	}

	// Whether a run went on to what stands next.
	private func leads(to part: Part?, _ light: TrackLight?) -> Bool {
		guard let part, let light else { return false }
		switch part {
		case .stop(let steps): return light.reached(steps)
		case .ways(let step, _): return light.taken(step).contains(true)
		}
	}
}

private let railHeight: CGFloat = 28
private let wayHeight: CGFloat = 30
private let wire = Th.ink.mix(with: Th.surface, by: 0.8)

private extension TrackLight.Look {
	var opacity: Double { self == .off ? 0.4 : self == .ahead ? 0.6 : 1 }
}

private func ringColor(_ state: FlowLight.State?) -> Color? {
	switch state {
	case .now: Th.ink
	case .waiting: Th.blueMark
	case .failed: Th.red
	default: nil
	}
}

// The line to what stands next, which fills from its start.
private struct TrackLine: View {
	let on: Bool
	var least: CGFloat = 6
	var body: some View {
		Rectangle().fill(wire)
			.overlay { Rectangle().fill(Th.ink).scaleEffect(x: on ? 1 : 0, anchor: .leading) }
			.frame(minWidth: least, idealWidth: least, maxWidth: .infinity).frame(height: 2)
	}
}

private struct TrackStop: View {
	let who: String
	// How many steps it stands for, when it is more than one.
	var more: Int?
	let text: String?
	var note: String?
	var start = false
	var look = TrackLight.Look.plain
	var here: FlowLight.State?
	// Nil at the end of the track.
	let line: Bool?

	var body: some View {
		VStack(alignment: .leading, spacing: 9) {
			HStack(spacing: 0) {
				mark.overlay {
					if let ring = ringColor(here) { RoundedRectangle(cornerRadius: who == "you" ? 18 : 12, style: .continuous).strokeBorder(ring, lineWidth: 2).padding(-4) }
				}
				if let line { TrackLine(on: line) } else { Spacer(minLength: 0) }
			}
			.frame(height: railHeight)
			if let text {
				VStack(alignment: .leading, spacing: 0) {
					Text(text).font(.ui(13)).foregroundStyle(Th.ink)
					if let note { Text(note).font(.ui(12.5)).foregroundStyle(Th.ink2) }
				}
				.lineSpacing(2).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true).padding(.trailing, 16)
			}
		}
		.frame(maxWidth: .infinity, alignment: .leading)
		.opacity(look.opacity)
	}

	@ViewBuilder private var mark: some View {
		if let more {
			Text("+\(more)").font(.ui(12, .semibold)).foregroundStyle(Th.ink).frame(width: 28, height: 28).background(Th.fill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
		} else { WhoMark(who: who, ground: start ? .ink : .quiet).foregroundStyle(start ? Th.bg : Th.ink) }
	}
}

// The ways a step can go, or the agents that work at the same time, one under the other.
private struct TrackWays: View {
	let step: FlowStep
	let last: Bool
	let light: TrackLight?
	let onward: Bool
	let dots: Bool

	private struct Way: Identifiable { let id: Int; let label: String; let who: String?; let back: Bool; let ends: Bool }
	private var ways: [Way] {
		if let lanes = step.lanes { return lanes.enumerated().map { Way(id: $0, label: $1.name, who: "agent", back: false, ends: last) } }
		return (step.paths ?? []).enumerated().map { Way(id: $0, label: $1.label, who: $1.steps.first?.who, back: $1.back != nil, ends: last || $1.end == true || $1.back != nil) }
	}

	var body: some View {
		let ways = ways, taken = light?.taken(step) ?? ways.map { _ in false }, decided = light.map { $0.over || taken.contains(true) } ?? false
		let on = ways.filter { !$0.ends }
		HStack(alignment: .top, spacing: 0) {
			fan(ways, out: true, taken: taken, decided: decided)
			VStack(alignment: .leading, spacing: 0) {
				ForEach(ways) { way in
					HStack(spacing: 0) {
						pill(way, taken: taken[way.id])
						if !way.ends { TrackLine(on: taken[way.id] && onward, least: dots ? 2 : 6) }
					}
					.frame(height: wayHeight)
					.opacity(decided && !taken[way.id] ? 0.4 : 1)
				}
			}
			.offset(y: -1)
			if !on.isEmpty { fan(on, out: false, taken: taken.map { $0 && onward }, decided: decided) }
		}
		.fixedSize()
	}

	@ViewBuilder private func pill(_ way: Way, taken: Bool) -> some View {
		let ring = ringColor(here(way.id, taken)), dark = taken && ring == nil
		if dots { Circle().fill(dark ? Th.ink : wire).overlay { if let ring { Circle().strokeBorder(ring, lineWidth: 1.5) } }.frame(width: 10, height: 10) } else {
			HStack(spacing: 6) {
				Text(way.label).font(.ui(Th.phone ? 11.5 : 12, .medium)).lineLimit(1).frame(maxWidth: 140).fixedSize()
				if let who = way.who { WhoMark(who: who, size: 13, ground: .none) }
				if way.back { Icon(name: "restore", size: 12) }
			}
			.foregroundStyle(dark ? Th.bg : Th.ink)
			.padding(.horizontal, Th.phone ? 8 : 10).frame(height: 24)
			.background(dark ? Th.ink : Th.fill, in: Capsule())
			.overlay { if let ring { Capsule().strokeBorder(ring, lineWidth: 1.5) } }
		}
	}

	// Where the run is, when that is inside this way.
	private func here(_ way: Int, _ taken: Bool) -> FlowLight.State? {
		guard let light else { return nil }
		if step.lanes != nil { return light.trace.now == step.id ? light.at : nil }
		return taken && (step.paths?[way].steps.contains { light.inside($0) } ?? false) ? light.at : nil
	}

	private func fan(_ ways: [Way], out: Bool, taken: [Bool], decided: Bool) -> some View {
		ZStack {
			// The way taken is above the others, which start or end at the same point.
			ForEach(ways.sorted { !taken[$0.id] && taken[$1.id] }) { way in
				FanLine(lane: way.id, out: out).stroke(taken[way.id] ? Th.ink : wire, lineWidth: 2).opacity(decided && !taken[way.id] ? 0.4 : 1)
			}
		}
		.frame(width: dots ? 14 : Th.phone ? 20 : 30, height: railHeight + CGFloat(self.ways.count - 1) * wayHeight)
	}
}

private struct FanLine: Shape {
	let lane: Int
	let out: Bool

	func path(in rect: CGRect) -> Path {
		let middle = railHeight / 2, side = middle + CGFloat(lane) * wayHeight, from = out ? middle : side, to = out ? side : middle
		return Path { path in
			path.move(to: CGPoint(x: 0, y: from))
			path.addCurve(to: CGPoint(x: rect.width, y: to), control1: CGPoint(x: rect.width * 0.62, y: from), control2: CGPoint(x: rect.width * 0.38, y: to))
		}
	}
}
