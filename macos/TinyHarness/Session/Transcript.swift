// The open session's transcript, drawn from its items: the person's messages, the agent's replies and thoughts, the
// steps it ran, and how each turn ended. The rules for each follow public/transcript.js and public/style.css. Every
// piece of text here is the system's own text view (Design/Prose.swift), and every row that acts takes a style from
// Design/Controls.swift.
import SwiftUI

#if os(macOS)

// The Mac's transcript is a list of rows in AppKit's scroll view (TranscriptList.swift).
struct TranscriptView: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	@State private var far = false
	@State private var toEnd = 0
	// The picture on show in the viewer (Sheets/PictureSheet.swift).
	@State private var preview: URL?

	// Rows that are not items, which are numbered from one.
	private enum Extra { static let welcome = -1, live = -2, status = -3 }

	private var rows: [TranscriptRow] {
		var rows: [TranscriptRow] = []
		func add(_ id: Int, _ item: Item?, guess: CGFloat, @ViewBuilder _ view: @escaping () -> some View) {
			let first = rows.isEmpty
			rows.append(TranscriptRow(id: id, stamp: .init(item: item, first: first), guess: guess) { [app] in
				AnyView(view()
					.frame(maxWidth: Th.column, alignment: .leading)
					.padding(.horizontal, Th.gutter).padding(.top, first ? 20 : 0)
					.frame(maxWidth: .infinity)
					.foregroundStyle(Th.ink)
					.environment(app))
			})
		}
		if session.welcoming { add(Extra.welcome, nil, guess: 400) { WelcomeView(session: session) } }
		for item in session.items {
			let first = rows.isEmpty
			add(item.id, item, guess: Self.guess(item)) { ItemView(item: item, first: first, session: session, preview: $preview) { preview = Pictures.file($0) } }
		}
		add(Extra.live, nil, guess: 0) { LiveReply(session: session) }
		add(Extra.status, nil, guess: 20) { StatusLine(session: session).padding(.bottom, 20) }
		return rows
	}

	// About how tall an item is, from the length of its text, for the scroll bar until it is measured.
	private static func guess(_ item: Item) -> CGFloat {
		let lines = CGFloat(item.text.count / 88 + item.text.count { $0 == "\n" } + 1)
		return switch item.kind {
		case .reply: lines * Th.textLine + 16
		case .user: lines * Th.messageLine + 70
		case .steps, .thought: 44
		case .proposal: item.proposal?.steps.map { CGFloat($0.every.count) * 90 + 200 } ?? 200
		case .secret, .connection, .macRequest: 200
		case .approval: 280
		case .tool: 280
		case .artifact: 320
		case .preview: 72
		case .flow: 56
		default: 40
		}
	}

	var body: some View {
		ZStack {
			if session.ready {
				TranscriptList(rows: rows, unfolded: session.unfolded, toEnd: toEnd, start: session.readingAt ?? (session.welcoming ? (Extra.welcome, 0) : nil)) { place, away in
					session.readingAt = place
					if far != away { far = away }
				}
			} else {
				Loader().frame(maxWidth: Th.column).padding(.horizontal, Th.gutter).padding(.top, 20)
					.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
			}
		}
		// What the person sends is shown, wherever they were reading.
		.onChange(of: session.sending) { if session.sending { toEnd += 1 } }
		// The words go out softly under the toolbar and the composer, which have no lines of their own.
		.overlay(alignment: .top) { fade(.top, 14) }
		.overlay(alignment: .bottom) { fade(.bottom, 18) }
		.overlay(alignment: .bottom) {
			ZStack {
				if far && session.ready {
					Button { toEnd += 1 } label: { Icon(name: "arrow-down") }
						.buttonStyle(.floating)
						.help("Scroll to the newest")
						.accessibilityLabel("Scroll to the newest")
						.padding(.bottom, 12)
						.transition(.opacity.combined(with: .offset(y: 6)))
				}
			}
			.animation(Th.easeOut(0.25), value: far)
		}
		.pictureViewer($preview)
	}

	private func fade(_ edge: UnitPoint, _ height: CGFloat) -> some View {
		LinearGradient(colors: [Th.bg, Th.bg.opacity(0)], startPoint: edge, endPoint: edge == .top ? .bottom : .top)
			.frame(height: height).padding(.trailing, 16).allowsHitTesting(false)
	}
}

#else

struct TranscriptView: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	@State private var position = ScrollPosition(edge: .bottom)
	// Where the person is reading. It is a reference and not state, because scrolling writes it on every frame and
	// nothing drawn depends on it: as state, each frame of a scroll would draw the whole transcript again.
	@State private var reading = Reading()
	@State private var far = false
	// False for the moment it takes to put a session back where the person was reading it, so it appears in place.
	@State private var placed: Bool
	// The picture on show in the viewer (Sheets/PictureSheet.swift).
	@State private var preview: URL?

	private final class Reading {
		var top: CGFloat = 0
		// Whether the view follows the newest output. Only scrolling up stops following.
		var following = true
		// Where the top edge of each drawn row stands in the scroll view, by item.
		var rows: [Int: CGFloat] = [:]
		// The row across the top of the view, or the first one under it. It is noted while the person scrolls and
		// not read off the rows as the view goes away, because by then the rows are going away too.
		var place: (item: Int, top: CGFloat)?

		func note() {
			let above = rows.filter { $0.value <= 0 }.max { $0.value < $1.value }
			if let row = above ?? rows.min(by: { $0.value < $1.value }) { place = (item: row.key, top: row.value) }
		}

		// The system's own scroll view, which moves what is on show up by a distance, exactly.
		let reach = ScrollReach()
		@MainActor func scroll(by distance: CGFloat) { reach.scroll(by: distance) }
	}

	private struct Offsets: Equatable { var top: CGFloat; var below: CGFloat; var height: CGFloat }

	init(session: SessionModel) {
		self.session = session
		_placed = State(initialValue: !session.ready || session.readingAt == nil)
	}

	// History lays out over a few passes, so the jump to the end repeats once the layout has settled.
	private func toBottom() {
		// The welcome is read from its top, also when what it holds is taller than the screen.
		if session.welcoming { reading.following = false; return }
		reading.following = true
		position.scrollTo(edge: .bottom)
		Task {
			try? await Task.sleep(for: .milliseconds(50))
			position.scrollTo(edge: .bottom)
		}
	}

	// Brings the item the person was reading into view, then moves it to where its top edge stood. Rows are drawn a
	// moment after they are asked for, so each step waits for the one before.
	private func restore(_ left: (item: Int, top: CGFloat), in proxy: ScrollViewProxy) {
		reading.following = false
		Task {
			for _ in 0 ..< 6 {
				if let now = reading.rows[left.item] {
					if abs(now - left.top) <= 0.5 { break }
					reading.scroll(by: now - left.top)
				} else {
					proxy.scrollTo(left.item, anchor: .top)
				}
				try? await Task.sleep(for: .milliseconds(40))
			}
			placed = true
		}
	}

	var body: some View {
		ScrollViewReader { proxy in scroll(proxy) }
	}

	private func scroll(_ proxy: ScrollViewProxy) -> some View {
		ScrollView {
			// Lazy: only the rows near the screen exist. With every row alive, each frame of a scroll cost time in
			// proportion to the whole transcript, and a long session stuttered (docs/mac-app.md, "Performance").
			LazyVStack(alignment: .leading, spacing: 0) {
				if session.ready {
					if session.welcoming { WelcomeView(session: session) }
					ForEach(session.items) { item in
						ItemView(item: item, first: item.id == session.items.first?.id, session: session, preview: $preview) { preview = Pictures.file($0) }
							.equatable()
							.onGeometryChange(for: CGFloat.self) { $0.frame(in: .scrollView(axis: .vertical)).minY } action: {
								reading.rows[item.id] = $0
								reading.note()
							}
							.onDisappear { reading.rows[item.id] = nil }
					}
					LiveReply(session: session)
					StatusLine(session: session)
				} else {
					Loader()
				}
			}
			.background { ScrollReach.Inside(reach: reading.reach) }
			.frame(maxWidth: Th.column, alignment: .leading)
			.padding(.horizontal, Th.gutter).padding(.top, 20).padding(.bottom, 16)
			.frame(maxWidth: .infinity)
		}
		.dismissingKeyboard()
		// Text passing under the toolbar is cut off at a line, not faded: half-faded words behind the session's name
		// read as a mistake on paper.
		.scrollEdgeEffectStyle(.hard, for: .top)
		.scrollPosition($position)
		// The height is watched for the keyboard.
		.onScrollGeometryChange(for: Offsets.self) { g in
			Offsets(top: g.contentOffset.y, below: g.contentSize.height - g.visibleRect.maxY, height: g.visibleRect.height)
		} action: { old, new in
			reading.top = new.top
			reading.note()
			if new.below < 80 { reading.following = true }
			else if new.top < old.top - 2 { reading.following = false }
			// The iPhone's keyboard takes room from the transcript without moving it. A reader at the end stays there.
			if new.height < old.height && reading.following && new.below > 0.5 { position.scrollTo(edge: .bottom) }
			// Offered only to a reader who has left the end, so it does not show for a moment while a session loads.
			let away = new.below > 240 && !reading.following
			if far != away { far = away }
		}
		.background { Growth(session: session) { if reading.following { position.scrollTo(edge: .bottom) } } }
		.defaultScrollAnchor(session.welcoming ? .top : .bottom, for: .initialOffset)
		.onChange(of: session.ready) { toBottom() }
		.onAppear {
			if let left = session.readingAt, session.ready { restore(left, in: proxy) } else { toBottom() }
		}
		.onDisappear { session.readingAt = reading.following ? nil : reading.place }
		.opacity(placed ? 1 : 0)
		.overlay(alignment: .bottom) {
			// The animation belongs to this button alone. Set on the scroll view, it also animated the rows a lazy
			// stack places as they come near, and a session that loaded far from its end never came to rest.
			ZStack {
				if far && session.ready && placed {
					Button { withAnimation(Th.ease(0.35)) { position.scrollTo(edge: .bottom) } } label: { Icon(name: "arrow-down") }
						.buttonStyle(.floating)
						.help("Scroll to the newest")
						.accessibilityLabel("Scroll to the newest")
						.padding(.bottom, 10)
						.transition(.opacity.combined(with: .offset(y: 6)))
				}
			}
			.animation(Th.easeOut(0.25), value: far)
		}
		.pictureViewer($preview)
		.accessibilityIdentifier("transcript")
	}
}

// Tells the transcript when something was added at its end, or when pictures under it took room from it. It is a
// view of its own so that a reply streaming in, which changes with every word, draws this and the reply again and not
// the transcript.
private struct Growth: View {
	let session: SessionModel
	let grew: () -> Void

	private var mark: String {
		let last = session.items.last
		return "\(session.items.count) \(last?.steps.count ?? 0) \(last?.steps.last?.output != nil) \(last?.steps.last?.calls.count ?? 0) \(last?.steps.last?.threads.count ?? 0) \(session.live.count) \(session.showStatus) \(session.draftImages.isEmpty)"
	}

	var body: some View {
		Color.clear.onChange(of: mark) { grew() }
	}
}

#endif

// The reply being written, word by word. Its text changes too often to be worth keeping once set.
private struct LiveReply: View {
	let session: SessionModel

	var body: some View {
		if !session.live.isEmpty { MarkdownView(text: session.live, kept: false).padding(.bottom, 16) }
	}
}

// ---- One item ----

// A row draws again only when its item changed. The transcript draws again whenever any item does, and without this
// every row on screen would set its text again each time.
private struct ItemView: View, Equatable {
	let item: Item
	let first: Bool
	let session: SessionModel
	@Binding var preview: URL?
	let show: (Picture) -> Void

	nonisolated static func == (a: ItemView, b: ItemView) -> Bool { a.item == b.item && a.first == b.first }

	var body: some View {
		switch item.kind {
		case .user:
			VStack(alignment: item.theirs ? .leading : .trailing, spacing: 6) {
				if !item.previews.isEmpty {
					HStack(spacing: 8) {
						ForEach(item.previews) { picture in
							Button { show(picture) } label: { ImagePreview(picture: picture, side: Th.thumbnail) }
								.buttonStyle(ImagePreviewStyle())
								.help("Open image preview")
								.accessibilityLabel("Image preview")
						}
					}
					.enter(item, session, from: CGSize(width: 0, height: 14), duration: 0.4)
				}
				// The person's message: their blue, round but for the corner it is spoken from. One agent's message to
				// another is the same shape without the color, and so is someone else's, which stands on the other side.
				if !item.text.isEmpty {
					MessageView(text: item.text, tone: item.fromAgent ? .agent : item.theirs ? .theirs : .mine, people: item.to)
						.padding(.vertical, 9).padding(.horizontal, 15)
						.background(UnevenRoundedRectangle(topLeadingRadius: Th.messageCorner, bottomLeadingRadius: item.theirs ? 3 : Th.messageCorner, bottomTrailingRadius: item.theirs ? Th.messageCorner : 3, topTrailingRadius: Th.messageCorner, style: .continuous).fill(item.fromAgent || item.theirs ? Th.fill : Th.blue))
						.enter(item, session, from: CGSize(width: 0, height: 14), duration: 0.4)
				}
				if !item.meta.isEmpty && !item.usual {
					HStack(spacing: 8) {
						Text(item.meta).foregroundStyle(Th.ink3)
						if item.chat?.canAsk == true {
							Button { Task { await session.ask(item) } } label: { Text("Ask Tiny").fontWeight(.medium).padding(.vertical, Th.phone ? 10 : 0).contentShape(Rectangle()) }
								.buttonStyle(LinkStyle(tone: Th.ink2))
								.padding(.vertical, Th.phone ? -10 : 0)
								.help("Send this to the agent too")
								.accessibilityIdentifier("ask-tiny")
						}
					}
					.font(.ui(11)).padding(item.theirs ? .leading : .trailing, 2).enter(item, session, duration: 0.4)
				}
			}
			.frame(maxWidth: .infinity, alignment: item.theirs ? .leading : .trailing)
			.padding(.top, first ? 4 : 28).padding(.bottom, 18)
		case .reply:
			if item.files.isEmpty {
				MarkdownView(text: item.text, people: item.to).padding(.bottom, 16).enter(item, session)
			} else if let id = session.id {
				HStack(alignment: .top, spacing: 12) {
					ForEach(item.files, id: \.line) { file in
						ReplyFileView(file: file, session: id, preview: $preview)
					}
				}
				.frame(maxWidth: Th.measure, alignment: .leading).padding(.bottom, 16).enter(item, session)
			}
		case .thought:
			ThoughtView(id: item.id, text: item.text, session: session).padding(.bottom, 12).enter(item, session)
		case .steps:
			StepsCard(item: item, session: session, show: show).padding(.bottom, 12).enter(item, session)
		case .note:
			HStack(alignment: .top, spacing: 8) {
				Icon(name: "info").padding(.top, 2)
				Text(item.text).font(.ui(12.5)).fixedSize(horizontal: false, vertical: true)
			}
			.foregroundStyle(Th.ink3).padding(.bottom, 14).enter(item, session)
		case .divider:
			HStack(spacing: 12) {
				Rectangle().fill(Th.line).frame(height: 1)
				Text(item.text).font(.ui(11.5)).foregroundStyle(Th.ink3).fixedSize()
				Rectangle().fill(Th.line).frame(height: 1)
			}
			.padding(.vertical, 24).enter(item, session)
		case .problem:
			Problem(text: item.text).padding(.bottom, 16).enter(item, session)
		case .proposal:
			if let proposal = item.proposal {
				ProposalCard(info: proposal, host: session.host).frame(maxWidth: Th.measure, alignment: .leading).padding(.bottom, 16).enter(item, session)
			}
		case .secret:
			if let info = item.secret {
				SecretCard(info: info, session: session).frame(maxWidth: Th.measure, alignment: .leading).padding(.bottom, 16).enter(item, session)
			}
		case .connection:
			if let card = item.connection {
				ConnectionCard(card: card, session: session).frame(maxWidth: Th.measure, alignment: .leading).padding(.bottom, 16).enter(item, session)
			}
		case .approval:
			if let card = item.approval {
				ApprovalCard(card: card, session: session).frame(maxWidth: Th.measure, alignment: .leading).padding(.bottom, 16).enter(item, session)
			}
		case .macRequest:
			if let info = item.macRequest {
				MacRequestCard(info: info, session: session).frame(maxWidth: Th.measure, alignment: .leading).padding(.bottom, 16).enter(item, session)
			}
		case .tool:
			if let info = item.tool {
				ToolCard(info: info, session: session).frame(maxWidth: Th.measure, alignment: .leading).padding(.bottom, 16).enter(item, session)
			}
		case .preview:
			if let info = item.preview { PreviewCard(info: info, session: session).frame(maxWidth: Th.measure, alignment: .leading).padding(.bottom, 16).enter(item, session) }
		case .flow:
			if let part = item.flow { FlowView(part: part, first: first, session: session).enter(item, session) }
		case .artifact:
			if let info = item.artifact { ArtifactCard(info: info).frame(maxWidth: Th.measure, alignment: .leading).padding(.bottom, 16).enter(item, session) }
		case .end, .stopped:
			VStack(alignment: .leading, spacing: 0) {
				if !item.to.isEmpty && session.isPrivate {
					HStack(spacing: 8) {
						Text("\(Mentions.list(item.to.map { $0.now ?? $0.handle })) can’t see this session").foregroundStyle(Th.ink3)
						Button { Task { await session.share(with: item.to) } } label: { Text("Share and Notify").fontWeight(.medium).padding(.vertical, Th.phone ? 10 : 0).contentShape(Rectangle()) }
							.buttonStyle(LinkStyle(tone: Th.ink2))
							.padding(.vertical, Th.phone ? -10 : 0)
							.accessibilityIdentifier("share-and-notify")
					}
					.font(.ui(12.5)).padding(.bottom, 4)
				}
				// How long the turn took, or a red square when it was stopped.
				HStack(spacing: 8) {
					if item.kind == .stopped { Mark(.failed, size: 8) }
					Text(item.text).font(.ui(11.5)).monospacedDigit().foregroundStyle(Th.ink3)
						.accessibilityIdentifier(item.kind == .stopped ? "turn-stopped" : "turn-end")
					if let turn = item.forkTurn, session.provider?.forks == true {
						Button {
							Task { await session.fork(turn) }
						} label: {
							HStack(spacing: 6) {
								Icon(name: "branch", size: 14)
								Text("Fork").fixedSize()
							}
						}
						.buttonStyle(.chip(tone: Th.ink3))
						.disabled(session.forking != nil)
						.help("Fork this session from this reply")
						if session.forking == turn {
							Spinner().transition(.opacity.animation(Th.ease(0.15).delay(0.3)))
						}
					}
				}
				.frame(minHeight: Th.chip)
			}
			.padding(.bottom, 8).enter(item, session)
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
	var color = Th.ink3

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			label.foregroundStyle(state.lit || state.down ? Th.ink : color).opacity(state.down ? 0.7 : 1)
		}
		.makeBody(configuration: configuration)
	}
}

// ---- What the agent thought, folded to one line ----

private struct ThoughtView: View {
	let id: Int
	let text: String
	let session: SessionModel

	var body: some View {
		let open = session.unfolded.contains(id)
		VStack(alignment: .leading, spacing: 0) {
			Button { withAnimation(Th.ease(0.2)) { session.fold(id) } } label: {
				HStack(spacing: 8) {
					Icon(name: "brain", size: 15)
					Text("Thought").font(.ui(12.5))
					Icon(name: "chevron-right", size: 12).rotationEffect(.degrees(open ? 90 : 0))
				}
				.frame(height: Th.phone ? 36 : 26)
			}
			.buttonStyle(FoldStyle())
			.accessibilityValue(open ? "Expanded" : "Collapsed")
			if open {
				ProseText(text: Prose.plain(text, font: Fonts.text(Th.text), color: Th.Native.ink2, height: Th.textLine), maxWidth: Th.measure)
					// The words begin under the word "Thought", past the brain, and nothing else sets them apart.
					.padding(.leading, 23).padding(.top, 4).padding(.bottom, 10)
					.transition(.opacity)
			}
		}
	}
}

// ---- A run of steps, folded to one line ----

private struct StepsCard: View {
	let item: Item
	let session: SessionModel
	let show: (Picture) -> Void

	var body: some View {
		let open = session.unfolded.contains(item.id)
		let activity = item.activity
		VStack(alignment: .leading, spacing: 0) {
			Button { withAnimation(Th.ease(0.2)) { session.fold(item.id) } } label: {
				HStack(spacing: 8) {
					HStack(spacing: 0) {
						Text(activity.label).lineLimit(1)
						if let since = activity.since { Slow(since: since) }
					}
					.font(.ui(12.5)).monospacedDigit()
					Icon(name: "chevron-right", size: 12).rotationEffect(.degrees(open ? 90 : 0))
				}
				.frame(maxWidth: .infinity, minHeight: Th.row, alignment: .leading)
			}
			.buttonStyle(FoldStyle(color: activity.running ? Th.ink : Th.ink3))
			.accessibilityValue(open ? "Expanded" : "Collapsed")
			if open {
				VStack(spacing: 0) {
					ForEach(Array(item.steps.enumerated()), id: \.element.id) { index, step in
						if index > 0 { Rectangle().fill(Th.line).frame(height: 1).padding(.leading, 38) }
						StepRowView(step: step, session: session, show: show)
					}
				}
				.background(Th.codeBg)
				.framed(corner: Th.card)
				.padding(.top, 2).padding(.bottom, 6)
				.transition(.opacity)
			}
		}
	}
}

// A command that runs longer than ten seconds says for how long.
private struct Slow: View {
	let since: Date

	var body: some View {
		TimelineView(.periodic(from: since, by: 1)) { context in
			let took = context.date.timeIntervalSince(since)
			if took >= 10 { Text(" · " + Words.duration(took * 1000)).fixedSize() }
		}
	}
}

private extension Step {
	var mark: Mark.Kind {
		switch kind {
		case .command: .command
		case .mcp: .service
		case .threads: .thread
		}
	}
}

// A step's own shape heads its row, changing while it runs and a red square when it failed.
private struct StepRowView: View {
	let step: Step
	let session: SessionModel
	let show: (Picture) -> Void
	private var open: Bool { session.unfolded.contains(step.id) }

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			Button { withAnimation(Th.ease(0.25)) { session.fold(step.id) } } label: {
				HStack(spacing: 10) {
					mark
					HStack(alignment: .firstTextBaseline, spacing: 10) {
						Text(step.title)
							.font(step.mono ? .mono(12) : .text(Th.text))
							.foregroundStyle(step.running ? Th.ink : Th.ink2)
							.lineLimit(1).layoutPriority(1)
						// A phone's row has room for the service, not also for what was called.
						if !Th.phone, let detail = step.detail, !detail.isEmpty {
							Text(detail).font(.mono(11.5)).foregroundStyle(Th.ink3).lineLimit(1)
						}
					}
					Spacer(minLength: 0)
					if !step.meta.isEmpty { Text(step.meta).font(.ui(11.5)).foregroundStyle(step.failed ? Th.danger : Th.ink3).fixedSize() }
					Icon(name: "chevron-right", size: 14).foregroundStyle(Th.ink3).rotationEffect(.degrees(open ? 90 : 0))
				}
				.padding(.horizontal, 12).frame(minHeight: Th.row)
			}
			.buttonStyle(.row)
			.accessibilityValue(open ? "Expanded" : "Collapsed")
			if open {
				VStack(alignment: .leading, spacing: 10) {
					switch step.kind {
					case .command:
						OutputText(text: step.command, color: Th.Native.ink, command: true)
						if let output = step.output {
							if !output.isEmpty { OutputText(text: output, color: Th.Native.ink2) }
							else if step.pictures.isEmpty {
								Text("The command printed nothing.").font(.ui(12)).foregroundStyle(Th.ink3)
									.padding(.vertical, 10).padding(.horizontal, 12).frame(maxWidth: .infinity, alignment: .leading).background(Th.bg, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
							}
						}
					case .threads:
						VStack(spacing: 0) {
							ForEach(Array(step.threads.enumerated()), id: \.element.id) { index, link in
								if index > 0 { Rectangle().fill(Th.line).frame(height: 1) }
								ThreadRow(link: link)
							}
						}
						.background(Th.bg, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
					case .mcp:
						VStack(spacing: 0) {
							ForEach(Array(step.calls.enumerated()), id: \.element.id) { index, call in
								if index > 0 { Rectangle().fill(Th.line).frame(height: 1) }
								CallRow(call: call)
							}
						}
						.background(Th.bg, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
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
		ZStack {
			if step.running { Morph(size: 14) }
			else if step.failed { Mark(.failed, size: 16) }
			else {
				Mark(step.mark, size: 16)
				// The service's logo when the app has one, otherwise its first letter.
				if step.kind == .mcp {
					Group {
						if ServerMark.logos.contains(step.server) { Image(step.server).renderingMode(.template).resizable().scaledToFit().frame(width: 10, height: 10) }
						else { Text(step.title.prefix(1).uppercased()).font(.system(size: 9.5, weight: .bold)) }
					}
					.foregroundStyle(Th.bg)
				}
			}
		}
		.frame(width: 16, height: 16)
	}
}

// A command or its output: a block of code background. A tall one scrolls inside it.
private struct OutputText: View {
	let text: String
	let color: NativeColor
	// A command is colored as the shell code it is.
	var command = false

	var body: some View {
		let shown = text.count > 200_000 ? String(text.prefix(200_000)) + "\n…" : text
		ScrollView(.vertical) {
			ProseText(text: command ? Prose.code(shown, lang: "sh") : Prose.plain(shown, font: Fonts.mono(Th.code - 0.5), color: color, height: 18))
				.frame(maxWidth: .infinity, alignment: .leading)
				.padding(.vertical, 10).padding(.horizontal, 12)
		}
		.frame(maxHeight: 360)
		.fixedSize(horizontal: false, vertical: true)
		// A short one leaves the wheel to the transcript.
		.scrollBounceBehavior(.basedOnSize)
		.background(Th.bg)
		.framed()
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
			Text(link.name).font(.ui(12.5, .medium)).foregroundStyle(link.deleted ? Th.ink2 : Th.ink).lineLimit(1)
			Spacer(minLength: 0)
			Text(link.deleted ? "Deleted" : link.again ? "Written to again" : "Started").font(.ui(11.5)).foregroundStyle(Th.ink3).fixedSize()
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
				Text(call.tool).font(.mono(12, .medium))
				Text(arguments).font(.mono(12)).foregroundStyle(Th.ink3).lineLimit(1).help(call.arguments)
				Spacer(minLength: 0)
				Text(Words.short(call.ms)).font(.ui(11.5)).foregroundStyle(Th.ink3)
			}
			if !call.ok, let error = call.error {
				Text(error).font(.ui(11.5)).foregroundStyle(Th.danger).padding(.leading, 24).fixedSize(horizontal: false, vertical: true)
			}
		}
		.padding(.vertical, 7).padding(.horizontal, 12)
	}
}

// A picture a command returned. A click opens it in the viewer.
private struct PictureButton: View {
	let picture: Picture
	let action: () -> Void

	var body: some View {
		let image = Pictures.image(picture)
		// A picture of a few pixels is drawn larger, with sharp edges, so it can be seen at all.
		let tiny = image.size.width < 48 && image.size.height < 48
		Button(action: action) {
			Image(native: image)
				.resizable().interpolation(tiny ? .none : .high).scaledToFit()
				.frame(maxWidth: tiny ? 96 : min(image.size.width, 520), maxHeight: tiny ? 96 : min(image.size.height, 320))
				.background(Th.codeBg)
				.framed()
		}
		.buttonStyle(ImagePreviewStyle())
		.help("Open the picture")
		.accessibilityLabel("Picture")
	}
}

// ---- The turn that runs: the shape that changes, what the agent is doing, and for how long ----

private struct StatusLine: View {
	let session: SessionModel

	var body: some View {
		if session.showStatus { line }
	}

	private var line: some View {
		HStack(spacing: 10) {
			Morph(size: 14)
			Text(session.status).font(.ui(13, .medium)).foregroundStyle(Th.ink).lineLimit(1)
			TimelineView(.periodic(from: .now, by: 1)) { context in
				Text(session.startedAt.map { Words.duration(context.date.timeIntervalSince($0) * 1000) } ?? "")
					.font(.ui(12)).monospacedDigit().foregroundStyle(Th.ink3)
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
			UnevenRoundedRectangle(topLeadingRadius: Th.messageCorner, bottomLeadingRadius: Th.messageCorner, bottomTrailingRadius: 3, topTrailingRadius: Th.messageCorner, style: .continuous).fill(Th.fill)
				.frame(width: 320, height: 38).frame(maxWidth: .infinity, alignment: .trailing).padding(.top, 4).padding(.bottom, 12)
			Capsule().fill(Th.fill).frame(height: 14)
			Capsule().fill(Th.fill).frame(height: 14)
			GeometryReader { box in Capsule().fill(Th.fill).frame(width: box.size.width * 0.58) }.frame(height: 14)
		}
		.opacity(shown ? 1 : 0)
		.onAppear { withAnimation(Th.ease(0.3).delay(0.35)) { shown = true } }
		.accessibilityLabel("Loading the session")
	}
}
