// The map of a workflow (public/map.js): what starts it, its steps from top to bottom, the ways it can go, and the way
// one run went. It is on the card that proposes a workflow and on the workflow's page, and it only shows: the agent
// writes the steps. Core/Workflows.swift says what a run lights.
import SwiftUI

struct WorkflowMap: View {
	let steps: [FlowStep]
	var starts: Starts?
	// The steps the person has not approved before, and how many runs took each way.
	var marks: [String: String] = [:]
	var counts: [String: [Int]] = [:]
	var run: Run?
	// The steps that show what the agent is told or the command it runs.
	@Binding var open: Set<String>
	@State private var narrow = Th.phone

	var body: some View {
		let all = steps.every
		let names = Dictionary(all.map { ($0.id, $0.text) }) { first, _ in first }
		let map = MapContext(marks: marks, counts: counts, names: names, light: FlowLight(steps, run), open: $open)
		// Ways that would be too narrow to read stand under each other instead.
		let ways = all.map { max($0.paths?.count ?? 1, $0.lanes?.count ?? 1) }.max() ?? 1
		VStack(alignment: narrow ? .leading : .center, spacing: 0) {
			start
				.foregroundStyle(Th.bg)
				.background(Th.ink, in: RoundedRectangle(cornerRadius: Th.card, style: .continuous))
				.frame(maxWidth: narrow ? .infinity : MapNode.width)
			MapSteps(map: map, steps: steps, after: .nothing, place: narrow ? .stacked : .wide)
		}
		.frame(maxWidth: .infinity, alignment: narrow ? .leading : .center)
		.onGeometryChange(for: Bool.self) { $0.size.width < max(520, CGFloat(ways) * 185) } action: { narrow = $0 }
		.padding(.vertical, 4)
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("workflow-map")
	}

	// What it listens to in a service opens on a click, as what a step does.
	@ViewBuilder private var start: some View {
		let detail = starts?.detail, shows = open.contains("start")
		let text = StepText(label: "Starts", text: starts?.text ?? "When you run it", who: starts?.who ?? "you", detail: detail, open: detail == nil ? nil : shows, onInk: true)
		if detail == nil { text } else {
			Button { withAnimation(Th.ease(0.2)) { if shows { open.remove("start") } else { open.insert("start") } } } label: { text }
				.buttonStyle(.row(corner: Th.card))
				.help("What it listens to")
		}
	}
}

// Opens what every step does, or closes it all again.
struct MapDetails: View {
	let steps: [FlowStep]
	@Binding var open: Set<String>

	var body: some View {
		Button { withAnimation(Th.ease(0.2)) { open = open.isEmpty ? Set(["start"] + steps.every.flatMap { [$0.id] + ($0.lanes ?? []).map(\.id) }) : [] } } label: {
			HStack(spacing: 6) {
				Icon(name: "terminal", size: 14)
				Text(open.isEmpty ? "Show details" : "Hide details")
			}
		}
		.buttonStyle(.chip)
		.accessibilityIdentifier("map-details")
	}
}

private struct MapContext {
	let marks: [String: String]
	let counts: [String: [Int]]
	let names: [String: String]
	let light: FlowLight
	let open: Binding<Set<String>>
}

// Side by side in the middle, under each other from the start, or in one of several ways.
private enum MapPlace {
	case wide, stacked, lane, stackedLane
	var stacked: Bool { self == .stacked || self == .stackedLane }
	var inLane: Bool { self == .lane || self == .stackedLane }
}
// What comes below a list of steps: more of them, nothing, or the next round.
private enum MapAfter { case steps, nothing, round }

private let wireColor = Th.ink.mix(with: Th.bg, by: 0.78)

private struct Wire: View {
	var height: CGFloat? = 22
	var lit = false
	var body: some View {
		Rectangle().fill(lit ? Th.ink : wireColor).frame(width: 2, height: height).frame(maxHeight: height == nil ? .infinity : nil)
	}
}

// What leads to a step: a line, or room where a line at the side leads past it.
private struct Lead: View {
	let place: MapPlace
	var lit = false
	var body: some View {
		if place == .stackedLane { Color.clear.frame(width: 1, height: 10) }
		else { Wire(lit: lit).padding(.leading, place.stacked ? 24 : 0) }
	}
}

private struct MapSteps: View {
	let map: MapContext
	let steps: [FlowStep]
	let after: MapAfter
	let place: MapPlace
	var faded = false
	// The steps of a repeat start under its name, with no line to them.
	var bare = false

	var body: some View {
		VStack(alignment: place.stacked ? .leading : .center, spacing: 0) {
			ForEach(Array(steps.enumerated()), id: \.element.id) { index, step in
				let below = index < steps.count - 1 ? .steps : after
				switch step.kind {
				case "together": MapSplit(map: map, step: step, after: below, place: place, faded: faded)
				case "each": MapRepeat(map: map, step: step, place: place, faded: faded)
				default:
					MapNode(map: map, id: step.id, label: step.label, text: step.text, who: step.who, detail: step.prompt ?? step.command, code: step.command != nil, mark: map.marks[step.id],
						place: place, faded: faded, bare: bare && index == 0)
					if step.paths != nil { MapSplit(map: map, step: step, after: below, place: place, faded: faded) }
				}
			}
		}
	}
}

// Who does a step, and what.
private struct StepText: View {
	let label: String
	let text: String
	let who: String
	var mark: String?
	var detail: String?
	var code = false
	// Whether the detail shows, or nil when there is none.
	var open: Bool?
	var onInk = false

	var body: some View {
		HStack(alignment: .top, spacing: 11) {
			WhoMark(who: who, onInk: onInk)
			VStack(alignment: .leading, spacing: 1) {
				HStack(spacing: 6) {
					Text(label).font(.ui(11.5)).opacity(onInk ? 0.65 : 1).foregroundStyle(onInk ? Th.bg : Th.ink3)
					if let mark { Text(mark).font(.ui(11)).foregroundStyle(Th.bg).padding(.horizontal, 6).padding(.vertical, 1).background(Th.ink) }
				}
				Text(text).font(.ui(13.5, .medium)).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
				if open == true, let detail {
					Text(detail).font(code ? .mono(Th.code) : .ui(12.5)).lineSpacing(3).foregroundStyle(onInk ? Th.bg.opacity(0.75) : Th.ink2).multilineTextAlignment(.leading)
						.fixedSize(horizontal: false, vertical: true)
						.frame(maxWidth: .infinity, alignment: .leading)
						.padding(.top, 8).overlay(alignment: .top) { (onInk ? Th.bg.opacity(0.25) : Th.line).frame(height: 1) }
						.padding(.top, 8)
				}
			}
			Spacer(minLength: 0)
			if let open { Icon(name: "chevron-down", size: 14).foregroundStyle(onInk ? Th.bg.opacity(0.75) : Th.ink3).rotationEffect(.degrees(open ? 180 : 0)).padding(.top, 8) }
		}
		.padding(.leading, 11).padding(.trailing, 14).padding(.top, 11).padding(.bottom, 12)
	}
}

private struct MapNode: View {
	static let width: CGFloat = 316
	let map: MapContext
	let id: String
	let label: String
	let text: String
	let who: String
	var detail: String?
	var code = false
	var mark: String?
	let place: MapPlace
	let faded: Bool
	var bare = false

	var body: some View {
		let state = map.light.state(id)
		VStack(alignment: place.stacked ? .leading : .center, spacing: 0) {
			if bare { Color.clear.frame(width: 1, height: 8) } else { Lead(place: place, lit: [.done, .now, .failed, .waiting].contains(state)) }
			box(state)
				.frame(maxWidth: place.stacked ? .infinity : Self.width)
				.opacity(state == .ahead && !faded ? 0.55 : 1)
		}
		.opacity(state == .off && !faded ? 0.28 : 1)
	}

	@ViewBuilder private func box(_ state: FlowLight.State) -> some View {
		let ring: Color? = switch state {
		case .now: Th.ink
		case .waiting: Th.blueMark
		case .failed: Th.red
		default: nil
		}
		// What an agent is told and what a command runs open on a click, so nobody approves what they can't read.
		if let detail {
			let open = map.open.wrappedValue.contains(id)
			Button { withAnimation(Th.ease(0.2)) { if open { map.open.wrappedValue.remove(id) } else { map.open.wrappedValue.insert(id) } } } label: {
				StepText(label: label, text: text, who: who, mark: mark, detail: detail, code: code, open: open)
			}
			.buttonStyle(StepStyle(ring: ring))
			.help(code ? "The command it runs" : "What the agent is told")
			.accessibilityValue(open ? "Expanded" : "Collapsed")
			.accessibilityIdentifier("step-\(id)")
		} else {
			StepText(label: label, text: text, who: who, mark: mark).stepBox(ring: ring)
		}
	}
}

private struct MapRepeat: View {
	let map: MapContext
	let step: FlowStep
	let place: MapPlace
	let faded: Bool

	var body: some View {
		let state = map.light.state(step.id)
		VStack(alignment: place.stacked ? .leading : .center, spacing: 0) {
			Lead(place: place, lit: state != .plain)
			VStack(spacing: 0) {
				HStack(alignment: .firstTextBaseline, spacing: 8) {
					Icon(name: "retry", size: 14).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
					Text(step.text).font(.ui(13, .semibold)).fixedSize(horizontal: false, vertical: true)
					Text("one at a time").font(.ui(13)).foregroundStyle(Th.ink3).lineLimit(1)
					Spacer(minLength: 0)
					if let part = map.light.part { Text("\(part.k) of \(part.n)").font(.ui(13, .semibold)).fixedSize() }
				}
				.padding(.horizontal, 6)
				MapSteps(map: map, steps: step.steps ?? [], after: .round, place: place, faded: faded, bare: true)
			}
			.padding(.horizontal, 10).padding(.top, 12).padding(.bottom, 14)
			.frame(maxWidth: .infinity)
			.background(Th.side, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
			.overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Th.line, lineWidth: 1).allowsHitTesting(false))
		}
	}
}

// The ways a step can go, or the agents that work at the same time.
private struct MapSplit: View {
	let map: MapContext
	let step: FlowStep
	let after: MapAfter
	let place: MapPlace
	let faded: Bool

	private struct Way: Identifiable { let id: Int; let label: String; let steps: [FlowStep]; let lane: FlowStep.Lane?; let ends: Bool; let back: String?; let count: Int }

	private var ways: [Way] {
		if let lanes = step.lanes { return lanes.enumerated().map { Way(id: $0, label: $1.name, steps: [], lane: $1, ends: after == .nothing, back: nil, count: 0) } }
		return (step.paths ?? []).enumerated().map { index, path in
			Way(id: index, label: path.label, steps: path.steps, lane: nil, ends: path.end == true || path.back != nil || after == .nothing, back: path.back.map { map.names[$0] ?? "" },
				count: map.counts[step.id].map { index < $0.count ? $0[index] : 0 } ?? 0)
		}
	}

	var body: some View {
		let ways = ways, together = step.lanes != nil, light = map.light, decided = light.decided(step.id), beside = place == .wide
		let on = ways.filter { !$0.ends && after == .steps }
		VStack(alignment: place.stacked ? .leading : .center, spacing: 0) {
			if together {
				if place != .stackedLane { Lead(place: place, lit: decided) }
				Text("At the same time").font(.ui(12)).foregroundStyle(Th.ink3).padding(.top, 4)
			}
			if beside {
				Curves(count: ways.count, ends: ways.map(\.id), down: true) { line(taken: light.took(step.id, $0), decided: decided) }
				HStack(alignment: .top, spacing: 0) {
					ForEach(ways) { way in lane(way).padding(.horizontal, 7).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top) }
				}
				.fixedSize(horizontal: false, vertical: true)
				if !on.isEmpty { Curves(count: ways.count, ends: on.map(\.id), down: false) { line(taken: light.took(step.id, $0) && light.wentOn(step.id), decided: decided && !light.took(step.id, $0)) } }
			} else {
				// Under each other, the ways are set in from a line that leads past them.
				VStack(alignment: .leading, spacing: 14) {
					ForEach(ways) { way in
						lane(way)
							.frame(maxWidth: .infinity, alignment: .leading)
							.padding(.leading, 16)
							.overlay(alignment: .leading) { Rectangle().fill(light.took(step.id, way.id) ? Th.ink : wireColor).frame(width: 2) }
							.opacity(off(way) ? 0.28 : 1)
					}
				}
				.padding(.leading, place.inLane ? 0 : 24).padding(.top, 14)
			}
		}
	}

	private func line(taken: Bool, decided: Bool) -> Curves.Look { taken ? .lit : decided ? .faint : .plain }

	private func off(_ way: Way) -> Bool { !faded && !map.light.took(step.id, way.id) && map.light.isLit && (map.light.decided(step.id) || map.light.over) }

	private func lane(_ way: Way) -> some View {
		let beside = place == .wide, taken = map.light.took(step.id, way.id), inside: MapPlace = beside ? .lane : .stackedLane
		return VStack(alignment: beside ? .center : .leading, spacing: 0) {
			WayPill(text: way.label, count: map.light.isLit ? 0 : way.count, taken: taken)
			if let lane = way.lane {
				MapNode(map: map, id: lane.id, label: "Agent", text: lane.text, who: "agent", detail: lane.prompt, mark: map.marks[step.id], place: inside, faded: faded || off(way))
			} else if !way.steps.isEmpty {
				MapSteps(map: map, steps: way.steps, after: way.back != nil ? .round : way.ends ? .nothing : after, place: inside, faded: faded || off(way))
			}
			if let back = way.back { jump("Back to “\(back)”", sign: "restore", lit: taken, inside) }
			else if way.ends, way.lane == nil, way.steps.last?.paths == nil { jump(way.steps.isEmpty ? "Ends here" : "Done", lit: taken, inside) }
			else if !way.ends, after == .steps, beside { Wire(height: nil, lit: taken) }
		}
		.opacity(beside && off(way) ? 0.28 : 1)
	}

	private func jump(_ text: String, sign: String? = nil, lit: Bool, _ place: MapPlace) -> some View {
		VStack(alignment: place.stacked ? .leading : .center, spacing: 0) {
			Lead(place: place, lit: lit)
			HStack(spacing: 7) {
				if let sign { Icon(name: sign, size: 14) }
				Text(text).font(.ui(12.5)).fixedSize(horizontal: false, vertical: true)
			}
			.foregroundStyle(Th.ink2)
			.padding(.horizontal, 12).padding(.vertical, 6)
			.overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Th.line, lineWidth: 1))
		}
	}
}

// The name of a way, dark once a run took it. A run's conversation says it with the same pill.
struct WayPill: View {
	let text: String
	var count = 0
	var taken = false

	var body: some View {
		HStack(spacing: 7) {
			Text(text).font(.ui(12.5, .semibold)).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
			if count > 0 { Text("\(count)").font(.ui(12.5, .medium)).foregroundStyle(Th.ink3).accessibilityLabel(count == 1 ? "1 run" : "\(count) runs") }
		}
		.foregroundStyle(taken ? Th.bg : Th.ink)
		.padding(.horizontal, 11).padding(.vertical, 3).frame(minHeight: 26)
		.background(taken ? Th.ink : Th.fill, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
	}
}

// The lines from one point to each of the ways, or from those that go on back to one.
private struct Curves: View {
	enum Look: Int { case faint, plain, lit }
	let count: Int
	let ends: [Int]
	let down: Bool
	let look: (Int) -> Look

	var body: some View {
		ZStack {
			// The way taken is above the others, which start or end at the same point.
			ForEach(ends.sorted { look($0).rawValue < look($1).rawValue }, id: \.self) { end in
				Curve(count: count, end: end, down: down)
					.stroke(look(end) == .lit ? Th.ink : wireColor, lineWidth: 2)
					.opacity(look(end) == .faint ? 0.35 : 1)
			}
		}
		.frame(height: 34)
		.accessibilityHidden(true)
	}
}

private struct Curve: Shape {
	let count: Int
	let end: Int
	let down: Bool

	func path(in rect: CGRect) -> Path {
		let side = rect.minX + rect.width * (CGFloat(end) + 0.5) / CGFloat(count), middle = rect.midX
		let from = down ? middle : side, to = down ? side : middle
		return Path { path in
			path.move(to: CGPoint(x: from, y: rect.minY))
			path.addCurve(to: CGPoint(x: to, y: rect.maxY), control1: CGPoint(x: from, y: rect.minY + rect.height * 0.67), control2: CGPoint(x: to, y: rect.minY + rect.height * 0.33))
		}
	}
}
