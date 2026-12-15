// The open session's transcript, drawn from its items: the person's messages, the agent's replies and thoughts, the
// steps it ran, and how each turn ended. The rules for each follow public/transcript.js and public/style.css. Every
// piece of text here is the Mac's own text view (Design/Prose.swift), and every row that acts takes a style from
// Design/Controls.swift.
import AppKit
import QuickLook
import SwiftUI

struct TranscriptView: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	@State private var position = ScrollPosition(edge: .bottom)
	// Whether the view follows the newest output. Only scrolling up stops following.
	@State private var following = true
	@State private var far = false
	@State private var top: CGFloat = 0
	// The picture on show in Quick Look.
	@State private var preview: URL?

	private struct Reading: Equatable { var top: CGFloat; var below: CGFloat }

	// Changes whenever something is added at the end of the transcript.
	private var growth: String {
		let last = session.items.last
		return "\(session.items.count) \(last?.steps.count ?? 0) \(last?.steps.last?.output != nil) \(last?.steps.last?.calls.count ?? 0) \(last?.steps.last?.threads.count ?? 0) \(session.live.count) \(session.showStatus)"
	}

	// History lays out over a few passes, so the jump to the end repeats once the layout has settled.
	private func toBottom() {
		following = true
		position.scrollTo(edge: .bottom)
		Task {
			try? await Task.sleep(for: .milliseconds(50))
			position.scrollTo(edge: .bottom)
		}
	}

	var body: some View {
		ScrollView {
			VStack(alignment: .leading, spacing: 0) {
				if session.ready {
					if session.items.isEmpty && !session.sending && !session.started { WelcomeView(session: session) }
					ForEach(Array(session.items.enumerated()), id: \.element.id) { index, item in
						ItemView(item: item, first: index == 0, session: session) { preview = Pictures.file($0) }
					}
					if !session.live.isEmpty { MarkdownView(text: session.live).padding(.bottom, 16) }
					if session.showStatus { StatusLine(session: session) }
				} else {
					Loader()
				}
			}
			.frame(maxWidth: Th.column, alignment: .leading)
			.padding(.horizontal, 28).padding(.top, 28).padding(.bottom, 24)
			.frame(maxWidth: .infinity)
		}
		// Text passing under the toolbar is cut off at a line, not faded: half-faded words behind the session's name
		// read as a mistake on paper.
		.scrollEdgeEffectStyle(.hard, for: .top)
		.scrollPosition($position)
		.onScrollGeometryChange(for: Reading.self) { g in
			Reading(top: g.contentOffset.y, below: g.contentSize.height - g.visibleRect.maxY)
		} action: { old, new in
			top = new.top
			if new.below < 80 { following = true }
			else if new.top < old.top - 2 { following = false }
			far = new.below > 240
		}
		.onChange(of: growth) { if following { position.scrollTo(edge: .bottom) } }
		.onChange(of: session.queueRows.count) { if following { position.scrollTo(edge: .bottom) } }
		.defaultScrollAnchor(.bottom, for: .initialOffset)
		.onChange(of: session.ready) { toBottom() }
		.onAppear {
			guard let y = session.readingAt, session.ready else { return toBottom() }
			following = false
			position.scrollTo(y: y)
			Task {
				try? await Task.sleep(for: .milliseconds(50))
				position.scrollTo(y: y)
			}
		}
		.onDisappear { session.readingAt = following ? nil : top }
		.overlay(alignment: .bottom) {
			if far && session.ready {
				Button { withAnimation(Th.ease(0.35)) { position.scrollTo(edge: .bottom) } } label: { Icon(name: "arrow-down") }
					.buttonStyle(.floating)
					.help("Scroll to the newest")
					.accessibilityLabel("Scroll to the newest")
					.padding(.bottom, 10)
					.transition(.opacity.combined(with: .offset(y: 6)))
			}
		}
		.animation(Th.easeOut(0.25), value: far)
		.quickLookPreview($preview)
		.accessibilityIdentifier("transcript")
	}
}

// ---- One item ----

private struct ItemView: View {
	let item: Item
	let first: Bool
	let session: SessionModel
	let show: (Picture) -> Void

	var body: some View {
		switch item.kind {
		case .user:
			VStack(alignment: .trailing, spacing: 6) {
				// Messages between agents are plain square blocks: the blue and its half circle are the person's.
				ProseText(text: Prose.plain(item.text, font: Fonts.nsFont("Geist", 15, 450), color: item.fromAgent ? Th.NS.ink : Th.NS.white, height: 23), maxWidth: 526, hugs: true)
					.padding(.vertical, 8).padding(.leading, item.fromAgent ? 14 : 20).padding(.trailing, 14)
					.background(UnevenRoundedRectangle(topLeadingRadius: item.fromAgent ? 0 : 20, bottomLeadingRadius: item.fromAgent ? 0 : 20).fill(item.fromAgent ? Th.fill : Th.blue))
					.enter(item, session, from: CGSize(width: 32, height: 0), duration: 0.45)
				if !item.meta.isEmpty { Text(item.meta).font(.jost(12)).foregroundStyle(Th.ink3).enter(item, session, duration: 0.4) }
			}
			.frame(maxWidth: .infinity, alignment: .trailing)
			.padding(.top, first ? 4 : 24).padding(.bottom, 16)
		case .reply:
			MarkdownView(text: item.text).padding(.bottom, 16).enter(item, session)
		case .thought:
			ThoughtView(text: item.text).padding(.bottom, 12).enter(item, session)
		case .steps:
			StepsCard(steps: item.steps, show: show).padding(.bottom, 16).enter(item, session)
		case .note:
			HStack(alignment: .top, spacing: 8) {
				Icon(name: "info").padding(.top, 2)
				Text(item.text).font(.jost(13.5)).fixedSize(horizontal: false, vertical: true)
			}
			.foregroundStyle(Th.ink3).padding(.bottom, 14).enter(item, session)
		case .divider:
			HStack(spacing: 12) {
				Rectangle().fill(Th.line).frame(height: 1)
				Text(item.text).font(.jost(12.5)).foregroundStyle(Th.ink3).fixedSize()
				Rectangle().fill(Th.line).frame(height: 1)
			}
			.padding(.vertical, 24).enter(item, session)
		case .problem:
			Problem(text: item.text).padding(.bottom, 16).enter(item, session)
		case .proposal:
			if let proposal = item.proposal {
				ProposalCard(info: proposal).frame(maxWidth: Th.measure, alignment: .leading).padding(.bottom, 16).enter(item, session)
			}
		case .end, .stopped:
			// How a turn ended: a black square and its time, or a red square when it was stopped.
			HStack(spacing: 8) {
				Rectangle().fill(item.kind == .stopped ? Th.red : Th.ink).frame(width: 7, height: 7)
				Text(item.text).font(.jost(12.5)).foregroundStyle(Th.ink3)
			}
			.padding(.bottom, 8).enter(item, session)
			.accessibilityElement(children: .combine)
			.accessibilityIdentifier(item.kind == .stopped ? "turn-stopped" : "turn-end")
		}
	}
}

// Only what arrives while the person watches animates in, and only once.
private struct Entrance: ViewModifier {
	let item: Item
	let session: SessionModel
	let from: CGSize
	let duration: Double
	@State private var shown: Bool
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	init(item: Item, session: SessionModel, from: CGSize, duration: Double) {
		self.item = item
		self.session = session
		self.from = from
		self.duration = duration
		_shown = State(initialValue: !item.fresh)
	}

	func body(content: Content) -> some View {
		content
			.opacity(shown ? 1 : 0)
			.offset(shown || reduceMotion ? .zero : from)
			.onAppear {
				guard !shown else { return }
				withAnimation(Th.easeOut(duration)) { shown = true } completion: { session.settled(item.id) }
			}
	}
}

private extension View {
	func enter(_ item: Item, _ session: SessionModel, from: CGSize = CGSize(width: 0, height: 6), duration: Double = 0.35) -> some View {
		modifier(Entrance(item: item, session: session, from: from, duration: duration))
	}
}

// A quiet line that opens what is folded under it: its words darken under the pointer.
private struct FoldStyle: ButtonStyle {
	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			label.foregroundStyle(state.lit || state.down ? Th.ink : Th.ink3).opacity(state.down ? 0.7 : 1)
		}
		.makeBody(configuration: configuration)
	}
}

// ---- What the agent thought, folded to one line ----

private struct ThoughtView: View {
	let text: String
	@State private var open = false

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			Button { withAnimation(Th.ease(0.2)) { open.toggle() } } label: {
				HStack(spacing: 8) {
					Triangle().fill(Th.yellow).frame(width: 10, height: 9)
					Text("Thought").font(.jost(13.5))
					Icon(name: "chevron-right", size: 12).rotationEffect(.degrees(open ? 90 : 0))
				}
				.frame(height: 26)
			}
			.buttonStyle(FoldStyle())
			.accessibilityValue(open ? "Expanded" : "Collapsed")
			if open {
				ProseText(text: Prose.plain(text, font: Fonts.nsFont("Geist", 14, 400), color: Th.NS.ink2, height: 22.5), maxWidth: Th.measure)
					.padding(.leading, 16).padding(.vertical, 2)
					.overlay(alignment: .leading) { Rectangle().fill(Th.yellow).frame(width: 2) }
					.padding(.leading, 4).padding(.top, 4).padding(.bottom, 8)
					.transition(.opacity)
			}
		}
	}
}

// ---- A run of commands: one card, a row each ----

private struct StepsCard: View {
	let steps: [Step]
	let show: (Picture) -> Void

	var body: some View {
		VStack(spacing: 0) {
			ForEach(Array(steps.enumerated()), id: \.element.id) { index, step in
				if index > 0 { Rectangle().fill(Th.line).frame(height: 1) }
				StepRowView(step: step, show: show)
			}
		}
		.background(Th.surface)
		.overlay(Rectangle().strokeBorder(Th.line, lineWidth: 1).allowsHitTesting(false))
	}
}

// A row's square is yellow while the agent runs it, plain once it is done, and red when it failed.
private struct StepRowView: View {
	let step: Step
	let show: (Picture) -> Void
	@State private var open = false

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			Button { withAnimation(Th.ease(0.25)) { open.toggle() } } label: {
				HStack(spacing: 10) {
					mark
					HStack(alignment: .firstTextBaseline, spacing: 10) {
						Text(step.title)
							.font(step.mono ? .mono(12) : .geist(13, 500))
							.foregroundStyle(step.running ? Th.ink : Th.ink2)
							.lineLimit(1).layoutPriority(1)
						if let detail = step.detail, !detail.isEmpty {
							Text(detail).font(.mono(11.5)).foregroundStyle(Th.ink3).lineLimit(1)
						}
					}
					Spacer(minLength: 0)
					if !step.meta.isEmpty { Text(step.meta).font(.jost(12.5)).foregroundStyle(step.failed ? Th.danger : Th.ink3).fixedSize() }
					Icon(name: "chevron-right", size: 14).foregroundStyle(Th.ink3).rotationEffect(.degrees(open ? 90 : 0))
				}
				.padding(.horizontal, 12).frame(minHeight: 34)
			}
			.buttonStyle(.row)
			.accessibilityValue(open ? "Expanded" : "Collapsed")
			if open {
				VStack(alignment: .leading, spacing: 10) {
					switch step.kind {
					case .command:
						OutputText(text: step.command, color: Th.NS.ink, ruled: true)
						if let output = step.output {
							if !output.isEmpty { OutputText(text: output, color: Th.NS.ink2) }
							else if step.pictures.isEmpty {
								Text("The command printed nothing.").font(.jost(13)).foregroundStyle(Th.ink3)
									.padding(.vertical, 10).padding(.horizontal, 12).frame(maxWidth: .infinity, alignment: .leading).background(Th.codeBg)
							}
						}
					case .threads:
						VStack(spacing: 0) {
							ForEach(Array(step.threads.enumerated()), id: \.element.id) { index, link in
								if index > 0 { Rectangle().fill(Th.line).frame(height: 1) }
								ThreadRow(link: link)
							}
						}
						.background(Th.codeBg)
					case .mcp:
						VStack(spacing: 0) {
							ForEach(Array(step.calls.enumerated()), id: \.element.id) { index, call in
								if index > 0 { Rectangle().fill(Th.line).frame(height: 1) }
								CallRow(call: call)
							}
						}
						.background(Th.codeBg)
					}
				}
				.padding(.horizontal, 12).padding(.top, 2).padding(.bottom, 10)
				.transition(.opacity)
			}
			if !step.pictures.isEmpty {
				ScrollView(.horizontal) {
					HStack(spacing: 8) {
						ForEach(step.pictures) { picture in PictureButton(picture: picture) { show(picture) } }
					}
					.padding(4)
				}
				.scrollIndicators(.never)
				.padding(.horizontal, 8).padding(.bottom, 8)
			}
		}
		.clipped()
	}

	private var mark: some View {
		Group {
			switch step.kind {
			case .mcp:
				// The server's logo when the app has one, as the page's sprite does, otherwise its first letter.
				if ServerMark.logos.contains(step.server) { Image(step.server).renderingMode(.template).resizable().scaledToFit().frame(width: 12, height: 12) }
				else { Text(step.title.prefix(1).uppercased()).font(.jost(11.5, 700)) }
			case .threads: Icon(name: "threads", size: 13, weight: 2)
			case .command: Icon(name: step.failed ? "x" : "terminal", size: 13, weight: 2)
			}
		}
		.foregroundStyle(step.failed ? Th.white : step.running ? Th.black : Th.ink)
		.frame(width: 20, height: 20)
		.background(step.failed ? Th.red : step.running ? Th.yellow : Th.fillStrong)
		.animation(Th.ease(0.3), value: step.running)
	}
}

// A command or its output: a block of code background. A tall one scrolls inside it.
private struct OutputText: View {
	let text: String
	let color: NSColor
	var ruled = false

	var body: some View {
		let shown = text.count > 200_000 ? String(text.prefix(200_000)) + "\n…" : text
		ScrollView(.vertical) {
			ProseText(text: Prose.plain(shown, font: Fonts.nsFont("Geist Mono", 12, 400), color: color, height: 18))
				.frame(maxWidth: .infinity, alignment: .leading)
				.padding(.vertical, 10).padding(.horizontal, 12)
		}
		.frame(maxHeight: 360)
		.fixedSize(horizontal: false, vertical: true)
		.background(Th.codeBg)
		.overlay(alignment: .leading) { if ruled { Rectangle().fill(Th.ink).frame(width: 3) } }
	}
}

// One thread of a run the agent started. A click opens it, unless the agent deleted it: that row stays to say so.
private struct ThreadRow: View {
	@Environment(AppModel.self) private var app
	let link: ThreadLink

	var body: some View {
		if link.deleted {
			row.help(link.name)
		} else {
			Button { Task { await app.openThread(link.thread) } } label: { row }
				.buttonStyle(.row(inset: true))
				.help("Open \(link.name)")
		}
	}

	private var row: some View {
		HStack(spacing: 10) {
			Icon(name: link.deleted ? "trash" : "chevron-right", size: 12, weight: 2.4).foregroundStyle(Th.ink3)
			Text(link.name).font(.geist(12.5, 500)).foregroundStyle(link.deleted ? Th.ink2 : Th.ink).lineLimit(1)
			Spacer(minLength: 0)
			Text(link.deleted ? "Deleted" : link.again ? "Written to again" : "Started").font(.jost(12.5)).foregroundStyle(Th.ink3).fixedSize()
		}
		.padding(.vertical, 7).padding(.horizontal, 12)
	}
}

private struct CallRow: View {
	let call: Call

	// An object of arguments reads as its keys and values. Anything else shows as sent.
	private var arguments: AttributedString {
		let raw = call.arguments.trimmingCharacters(in: .whitespacesAndNewlines)
		guard let data = raw.data(using: .utf8), let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return AttributedString(raw) }
		var out = AttributedString()
		for (index, key) in Self.keys(in: raw, of: object).enumerated() {
			if index > 0 { out += AttributedString("  ") }
			var name = AttributedString(key)
			name.foregroundColor = Th.ink2
			out += name
			let value = object[key]!
			let text = value as? String ?? ((try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed])).flatMap { String(data: $0, encoding: .utf8) } ?? "")
			out += AttributedString(" " + text)
		}
		return out
	}

	// The object's keys in the order the agent sent them, as the page's Object.entries() keeps them. JSONSerialization
	// forgets the order, so the top level of the text is read once more for its keys. Quotes, braces, and commas are
	// single bytes in UTF-8 that never occur inside another character, so the bytes can be scanned directly.
	private static func keys(in raw: String, of object: [String: Any]) -> [String] {
		let bytes = Array(raw.utf8)
		var keys: [String] = []
		var depth = 0, start = 0
		var inString = false, escaped = false, wantKey = false
		for (index, byte) in bytes.enumerated() {
			if inString {
				if escaped { escaped = false }
				else if byte == UInt8(ascii: "\\") { escaped = true }
				else if byte == UInt8(ascii: "\"") {
					inString = false
					if wantKey, let key = (try? JSONSerialization.jsonObject(with: Data(bytes[start ... index]), options: .fragmentsAllowed)) as? String,
					   object[key] != nil, !keys.contains(key) { keys.append(key) }
					wantKey = false
				}
				continue
			}
			switch byte {
			case UInt8(ascii: "\""): inString = true; start = index
			case UInt8(ascii: "{"), UInt8(ascii: "["): depth += 1; wantKey = depth == 1
			case UInt8(ascii: "}"), UInt8(ascii: "]"): depth -= 1
			case UInt8(ascii: ","): wantKey = depth == 1
			default: break
			}
		}
		return keys + object.keys.filter { !keys.contains($0) }.sorted()
	}

	var body: some View {
		VStack(alignment: .leading, spacing: 4) {
			HStack(alignment: .firstTextBaseline, spacing: 10) {
				Icon(name: call.ok ? "check" : "x", size: 12, weight: 2.4).foregroundStyle(call.ok ? Th.blueMark : Th.danger).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
				Text(call.tool).font(.mono(12, 500))
				Text(arguments).font(.mono(12)).foregroundStyle(Th.ink3).lineLimit(1).help(call.arguments)
				Spacer(minLength: 0)
				Text(Words.short(call.ms)).font(.jost(12.5)).foregroundStyle(Th.ink3)
			}
			if !call.ok, let error = call.error {
				Text(error).font(.jost(12.5)).foregroundStyle(Th.danger).padding(.leading, 24).fixedSize(horizontal: false, vertical: true)
			}
		}
		.padding(.vertical, 7).padding(.horizontal, 12)
	}
}

// A picture a command returned. A click opens it in Quick Look.
private struct PictureButton: View {
	let picture: Picture
	let action: () -> Void

	var body: some View {
		let image = Pictures.image(picture)
		// A picture of a few pixels is drawn larger, with sharp edges, so it can be seen at all.
		let tiny = image.size.width < 48 && image.size.height < 48
		Button(action: action) {
			Image(nsImage: image)
				.resizable().interpolation(tiny ? .none : .high).scaledToFit()
				.frame(maxWidth: tiny ? 96 : min(image.size.width, 520), maxHeight: tiny ? 96 : min(image.size.height, 320))
				.background(Th.codeBg)
				.edge()
		}
		.buttonStyle(.lift)
		.help("Open the picture")
		.accessibilityLabel("Picture")
	}
}

// ---- The turn that runs: the shape that changes, what the agent is doing, and for how long ----

private struct StatusLine: View {
	let session: SessionModel

	var body: some View {
		HStack(spacing: 10) {
			Morph(size: 14)
			Text(session.status).font(.jost(14)).foregroundStyle(Th.ink2).lineLimit(1)
			TimelineView(.periodic(from: .now, by: 1)) { context in
				Text(session.startedAt.map { Words.duration(context.date.timeIntervalSince($0) * 1000) } ?? "")
					.font(.jost(13)).foregroundStyle(Th.ink3)
			}
		}
		.frame(height: 28).padding(.top, 4).padding(.bottom, 8)
		.transition(.opacity)
		.accessibilityElement(children: .combine)
		.accessibilityIdentifier("status")
	}
}

// While a session's history loads: blocks in its shape, shown only if loading takes long enough to notice.
private struct Loader: View {
	@State private var shown = false

	var body: some View {
		VStack(alignment: .leading, spacing: 12) {
			UnevenRoundedRectangle(topLeadingRadius: 20, bottomLeadingRadius: 20).fill(Th.fill)
				.frame(width: 320, height: 38).frame(maxWidth: .infinity, alignment: .trailing).padding(.top, 4).padding(.bottom, 12)
			Rectangle().fill(Th.fill).frame(height: 14)
			Rectangle().fill(Th.fill).frame(height: 14)
			GeometryReader { box in Rectangle().fill(Th.fill).frame(width: box.size.width * 0.58) }.frame(height: 14)
		}
		.opacity(shown ? 1 : 0)
		.onAppear { withAnimation(Th.ease(0.3).delay(0.35)) { shown = true } }
		.accessibilityLabel("Loading the session")
	}
}
