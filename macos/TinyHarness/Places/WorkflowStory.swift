// What a workflow is, for someone who has none yet (public/story.js): a small one that plays. It starts by itself, the
// agent does its step, and then it waits for the person, whose answer is one of the ways on the track. Nothing in it
// is real.
import SwiftUI

struct WorkflowStory: View {
	let create: () -> Void
	@State private var wide = !Th.phone

	private static let facts = [
		("start", "Something starts it", "A day and time, something that happens on GitHub, or you."),
		("agent", "The agent writes the steps", "Say what you want in your own words. You see the steps before anything runs."),
		("you", "You make the calls", "It stops and asks when a decision is yours, and shows which way every run went."),
	]

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			let head = wide ? AnyLayout(HStackLayout(alignment: .bottom, spacing: 24)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 18))
			head {
				VStack(alignment: .leading, spacing: 12) {
					Headline(text: "work that runs itself", size: Th.phone ? 34 : 46, tracking: -0.04)
					Text("A workflow is a job your agent does the same way every time. This one publishes release notes.")
						.font(.ui(15)).lineSpacing(3).foregroundStyle(Th.ink2)
						.frame(maxWidth: 440, alignment: .leading).fixedSize(horizontal: false, vertical: true)
				}
				if wide { Spacer(minLength: 0) }
				Button("New workflow", action: create).buttonStyle(.paper(.act)).fixedSize()
					.accessibilityIdentifier("first-workflow")
			}
			.padding(.top, Th.phone ? 4 : 12).padding(.bottom, 26)

			StoryStage(wide: wide)

			let list = wide ? AnyLayout(HStackLayout(alignment: .top, spacing: 28)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 20))
			list {
				ForEach(Self.facts, id: \.0) { who, title, text in
					HStack(alignment: .firstTextBaseline, spacing: 10) {
						Group {
							switch who {
							case "agent": Triangle().fill(Th.yellow).frame(width: 15, height: 13)
							case "you": Circle().fill(Th.blueMark).frame(width: 13, height: 13)
							default: Rectangle().fill(Th.ink).frame(width: 13, height: 13)
							}
						}
						.frame(width: 16)
						.alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
						.accessibilityHidden(true)
						VStack(alignment: .leading, spacing: 4) {
							Text(title).font(.ui(14, .semibold))
							Text(text).font(.ui(13.5)).lineSpacing(3).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
						}
					}
					.frame(maxWidth: .infinity, alignment: .leading)
					.accessibilityElement(children: .combine)
				}
			}
			.padding(.top, 30)
		}
		.frame(maxWidth: .infinity, alignment: .leading)
		.onGeometryChange(for: Bool.self) { $0.size.width >= 680 } action: { wide = $0 }
	}
}

// The track with its four stops. Across, or down where there is no room.
private struct StoryStage: View {
	enum Phase { case start, agent, ask, back, on, end }
	enum Line: CaseIterable { case back, start, agent, on }

	let wide: Bool
	@Environment(\.accessibilityReduceMotion) private var still
	@Environment(\.colorScheme) private var scheme
	@State private var phase = Phase.start
	// How much of each line is lit, and the one the light is on.
	@State private var lit: [Line: CGFloat] = [:]
	@State private var light = Line.start
	// The agent's shape: a triangle at 0, a square at 1, a circle at 2, and the triangle again at 3.
	@State private var shape: CGFloat = 0
	@State private var taken: Set<Line> = []
	@State private var composed = false
	@State private var playing: Task<Void, Never>?

	private var panel: Color { scheme == .dark ? Th.surface : Th.side }
	private var rest: Color { Th.ink.mix(with: panel, by: 0.82) }
	private var height: CGFloat { wide ? 336 : 482 }

	private var says: String {
		switch phase {
		case .start: "It’s Friday, so it starts by itself."
		case .agent: "The agent does its part."
		case .ask: "Now it waits for you. Pick one, it’s only an example."
		case .back: "Back it goes, to write them again."
		case .on: "You said yes, so it goes on by itself."
		case .end: "Done. Next Friday it all happens again."
		}
	}

	var body: some View {
		GeometryReader { box in
			let stops = stops(box.size.width)
			ZStack(alignment: .topLeading) {
				ZStack(alignment: .topLeading) {
					let tracks = Line.allCases.map { ($0, track($0, stops)) }
					ForEach(tracks, id: \.0) { _, path in path.stroke(rest, lineWidth: 4) }
					ForEach(tracks, id: \.0) { line, path in Track(path: path).trim(from: 0, to: lit[line] ?? 0).stroke(Th.ink, lineWidth: 4) }
					let path = track(light, stops)
					Light(path: path, part: lit[light] ?? 0, size: 26).fill(panel)
					Light(path: path, part: lit[light] ?? 0, size: 18).fill(Th.ink)
				}
				.animation(still ? nil : Th.ease(0.5).delay(0.35)) { $0.opacity(composed ? 1 : 0) }
				.accessibilityHidden(true)

				stop(stops[0], "Starts", "Every Friday", from: CGSize(width: -24, height: 0), 0) {
					tile("calendar", dark: true).scaleEffect(phase == .start ? 1.08 : 1)
				}
				stop(stops[1], "Agent", "Writes the release notes", from: CGSize(width: 0, height: -24), 0.07) {
					WorkingShape(stage: shape).frame(width: wide ? 108 : 62, height: wide ? 108 : 62)
				}
				stop(stops[2], "You", "Good to go?", from: CGSize(width: 0, height: 24), 0.14) {
					Circle().fill(Th.blueMark).frame(width: wide ? 96 : 58, height: wide ? 96 : 58).scaleEffect(phase == .ask ? 1.08 : 1)
				}
				stop(stops[3], "GitHub", "Publishes them", from: CGSize(width: 24, height: 0), 0.21) {
					tile("github", dark: phase == .end).scaleEffect(phase == .end ? 1.08 : 1)
				}

				if wide {
					way("Change it", .back).position(x: (stops[1].x + stops[2].x) / 2, y: 43)
					way("Publish", .on).position(x: (stops[2].x + stops[3].x) / 2 + 2, y: stops[2].y)
				} else {
					HStack(spacing: 14) {
						way("Publish", .on)
						way("Change it", .back)
					}
					.padding(.leading, 20).padding(.top, 292)
				}

				HStack(spacing: 8) {
					Text(says).font(.ui(13.5)).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
						.animation(nil, value: phase)
						.accessibilityAddTraits(.updatesFrequently)
					if !wide { Spacer(minLength: 0) }
					if phase == .end { Button("Play again") { play(again: true) }.buttonStyle(.chip).fixedSize().accessibilityIdentifier("story-again") }
				}
				.frame(maxWidth: .infinity, minHeight: wide ? 36 : 48)
				.padding(.horizontal, 20).padding(.bottom, wide ? 14 : 10)
				.frame(height: height, alignment: .bottom)
			}
		}
		.frame(height: height)
		.background(panel)
		.clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
		.animation(still ? nil : Th.spring(0.4), value: phase)
		.accessibilityElement(children: .contain)
		.accessibilityLabel("An example of a workflow")
		.geometryGroup()
		.onAppear { play(again: false) }
		.onDisappear { playing?.cancel() }
	}

	// ---- Where things stand ----

	private func stops(_ width: CGFloat) -> [CGPoint] {
		wide ? [0.125, 0.375, 0.625, 0.875].map { CGPoint(x: (width * $0).rounded(), y: 154) } : [56, 152, 248, 378].map { CGPoint(x: 64, y: $0) }
	}

	private func track(_ line: Line, _ stops: [CGPoint]) -> Path {
		Path { path in
			switch line {
			case .start: path.move(to: stops[0]); path.addLine(to: stops[1])
			case .agent: path.move(to: stops[1]); path.addLine(to: stops[2])
			case .on: path.move(to: stops[2]); path.addLine(to: stops[3])
			case .back:
				let from = stops[2], to = stops[1]
				path.move(to: from)
				if wide {
					path.addLine(to: CGPoint(x: from.x, y: 104))
					path.addCurve(to: CGPoint(x: to.x, y: 104), control1: CGPoint(x: from.x, y: 22), control2: CGPoint(x: to.x, y: 22))
				} else {
					path.addLine(to: CGPoint(x: 40, y: from.y))
					path.addCurve(to: CGPoint(x: 40, y: to.y), control1: CGPoint(x: 6, y: from.y), control2: CGPoint(x: 6, y: to.y))
				}
				path.addLine(to: to)
			}
		}
	}

	private func stop(_ at: CGPoint, _ who: String, _ text: String, from: CGSize, _ delay: Double, @ViewBuilder mark: () -> some View) -> some View {
		ZStack(alignment: .topLeading) {
			mark().position(at).accessibilityHidden(true)
			VStack(alignment: wide ? .center : .leading, spacing: 1) {
				Text(who).font(.ui(12)).foregroundStyle(Th.ink3)
				Text(text).font(.ui(14.5, .semibold)).multilineTextAlignment(wide ? .center : .leading).fixedSize(horizontal: false, vertical: true)
			}
			.accessibilityElement(children: .combine)
			.frame(width: wide ? 190 : 220, height: 60, alignment: wide ? .top : .leading)
			.position(x: wide ? at.x : at.x + 52 + 110, y: wide ? at.y + 72 + 30 : at.y)
		}
		.animation(still ? nil : Th.easeOut(0.7).delay(delay)) { $0.opacity(composed ? 1 : 0).offset(composed || still ? .zero : from) }
	}

	private func tile(_ sign: String, dark: Bool) -> some View {
		let size: CGFloat = wide ? 84 : 52, corner = RoundedRectangle(cornerRadius: size * 0.24, style: .continuous)
		return Group {
			if sign == "github" { Image(sign).renderingMode(.template).resizable().scaledToFit().frame(width: size * 0.42, height: size * 0.42) }
			else { Icon(name: sign, size: size * 0.43, weight: 1.6) }
		}
		.foregroundStyle(dark ? Th.bg : Th.ink)
		.frame(width: size, height: size)
		.background(dark ? Th.ink : Th.bg, in: corner)
		.overlay { if !dark { corner.strokeBorder(rest, lineWidth: 2) } }
	}

	private func way(_ text: String, _ line: Line) -> some View {
		Button(text) { answer(line) }
			.buttonStyle(WayStyle(panel: panel, rest: rest, taken: taken.contains(line)))
			.disabled(phase != .ask)
			.animation(still ? nil : Th.ease(0.5).delay(0.35)) { $0.opacity(composed ? 1 : 0) }
			.accessibilityIdentifier(line == .on ? "story-yes" : "story-no")
	}

	// ---- What happens ----

	private func play(again: Bool) {
		run {
			lit = [:]
			taken = []
			light = .start
			phase = .start
			// The page has its place before anything comes in, or the shapes would come from where it was laid out first.
			try await Task.sleep(for: .milliseconds(60))
			composed = true
			try await Task.sleep(for: .seconds(again ? 0.7 : 1.5))
			try await travel(.start, 0.8)
			try await write()
		}
	}

	private func answer(_ line: Line) {
		run {
			taken.insert(line)
			if line == .on {
				phase = .on
				try await travel(.on, 0.9)
				phase = .end
			} else {
				phase = .back
				try await travel(.back, 1.2)
				lit[.agent] = 0
				try await write()
			}
		}
	}

	private func write() async throws {
		phase = .agent
		// The shape every running turn has, once around.
		for (next, pause) in [(1.0, 0.45), (2.0, 0.8), (3.0, 0.8)] {
			try await Task.sleep(for: .seconds(still ? 0.1 : pause))
			if !still { withAnimation(Th.ease(0.3)) { shape = next } }
		}
		try await Task.sleep(for: .seconds(0.35))
		shape = 0
		try await travel(.agent, 0.7)
		phase = .ask
	}

	// The light goes along one line, and leaves it lit.
	private func travel(_ line: Line, _ seconds: Double) async throws {
		lit[line] = 0
		light = line
		guard !still else { lit[line] = 1; return }
		// The light first stands where the line begins.
		try await Task.sleep(for: .milliseconds(20))
		withAnimation(.easeInOut(duration: seconds)) { lit[line] = 1 }
		try await Task.sleep(for: .seconds(seconds))
	}

	private func run(_ steps: @escaping @MainActor () async throws -> Void) {
		playing?.cancel()
		playing = Task { @MainActor in try? await steps() }
	}
}

private struct Track: Shape {
	let path: Path
	func path(in rect: CGRect) -> Path { path }
}

// The light, as far along a line as the run is.
private struct Light: Shape {
	let path: Path
	var part: CGFloat
	let size: CGFloat
	var animatableData: CGFloat { get { part } set { part = newValue } }

	func path(in rect: CGRect) -> Path {
		let at = path.trimmedPath(from: 0, to: min(1, max(part, 0.0001))).currentPoint ?? .zero
		return Path(ellipseIn: CGRect(x: at.x - size / 2, y: at.y - size / 2, width: size, height: size))
	}
}

// The agent at work, large: the outlines of `Morph`, moved by the story and not by the clock of every mark.
private struct WorkingShape: View, Animatable {
	var stage: CGFloat
	var animatableData: CGFloat { get { stage } set { stage = newValue } }

	var body: some View {
		let from = min(2, max(0, Int(stage))), part = min(1, max(0, stage - CGFloat(from)))
		GeometryReader { box in
			outline(from, part, box.size).fill(Self.colors[from].mix(with: Self.colors[from + 1], by: Double(part)))
		}
	}

	private static let shapes: [[CGPoint]] = [Morph.triangle, Morph.square, Morph.circle, Morph.triangle]
	private static let colors: [Color] = [Th.yellow, Th.red, Th.blueMark, Th.yellow]

	private func outline(_ from: Int, _ part: CGFloat, _ size: CGSize) -> Path {
		var path = Path()
		let points = zip(Self.shapes[from], Self.shapes[from + 1]).map { a, b -> CGPoint in
			let x = a.x + (b.x - a.x) * part, y = a.y + (b.y - a.y) * part
			return CGPoint(x: x * size.width, y: y * size.height)
		}
		path.addLines(points)
		path.closeSubpath()
		return path
	}
}

// A way the run can go: quiet on the track, a button while the run waits, and ink once it was taken.
private struct WayStyle: ButtonStyle {
	let panel: Color
	let rest: Color
	let taken: Bool

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			let ink = taken && !state.enabled
			label
				.font(.ui(13, .semibold)).lineLimit(1).fixedSize()
				.foregroundStyle(state.enabled ? Th.ink : ink ? Th.bg : Th.ink3)
				.padding(.horizontal, Th.phone ? 16 : 14).frame(height: Th.phone ? 40 : 32)
				.background(ink ? Th.ink : !state.enabled ? panel : state.down ? Th.fillStrong : state.lit ? Th.fill : Th.bg, in: Capsule())
				.overlay { if !ink { Capsule().strokeBorder(state.enabled ? Th.blueMark : rest, lineWidth: 2) } }
				.focusShape(Capsule())
				.scaleEffect(state.enabled ? 1.06 : 1)
		}
		.makeBody(configuration: configuration)
	}
}
