// Writing to the agent: the composer, its menus, and messages waiting for a turn. Its text is the system's own text view.
#if os(macOS)
import AppKit
#else
import UIKit
#endif
import SwiftUI
import UniformTypeIdentifiers

private struct DraftImage: View {
	// Nil while it is being taken, which its frame already has the room for.
	let picture: Picture?
	// What removing it does, in words.
	let label: String
	let help: String
	let remove: () -> Void
	@State private var hovered = false
	@FocusState private var focused: Bool

	var body: some View {
		ZStack(alignment: .topTrailing) {
			Group {
				if let picture { ImagePreview(picture: picture, side: Th.thumbnail) }
				else { Th.fill.frame(width: Th.thumbnail, height: Th.thumbnail).framed() }
			}
				.accessibilityHidden(true)
				.padding([.top, .trailing], 8)
			Button(action: remove) { Icon(name: "x", size: 14, weight: 2.2) }
				.buttonStyle(FloatingStyle(diameter: Th.phone ? 20 : 18, target: Th.phone ? Th.row : 22, visible: Th.phone || hovered || focused, solid: true))
				.focused($focused)
				.focusShape(Circle())
				.offset(x: Th.phone ? 10 : 0, y: Th.phone ? -10 : 0)
				.accessibilityLabel(label)
				.help(help)
		}
		.onHover { hovered = $0 }
		.animation(Th.ease(0.12), value: hovered)
	}
}

// The quick prompt's switch for sending a picture of the screen with the words.
struct ScreenShare {
	let on: Bool
	let picture: Picture?
	let toggle: () -> Void
}

struct Composer: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	@Bindable var session: SessionModel
	// Whether it has the keyboard.
	@Binding var focused: Bool
	// On a project's page it takes the column's own edges.
	var flush = false
	// Set in the Mac's quick prompt, which has a project in place of the connections, and sends by opening the window.
	var quick: (() -> Void)?
	var screen: ScreenShare?
	// Changes when ⌘P asks for the quick prompt's projects.
	var choosing = 0
	@Environment(\.scenePhase) private var scenePhase
	@State private var voice = Dictation()
	@State private var height: CGFloat = Th.messageLine + 4
	@State private var picker = MentionPicker()
	// Changes when a menu of the quick prompt closes, which gives the keyboard back to the words.
	@State private var returning = 0

	private var card: some View {
		let route = session.route
		let people = route.tiny ? nil : Mentions.list(route.to.map(\.handle))
		return VStack(alignment: .leading, spacing: 8) {
			if !session.draftImages.isEmpty || screen?.on == true {
				HStack(spacing: 6) {
					if let screen, screen.on {
						DraftImage(picture: screen.picture, label: "Stop sharing screen", help: "Stop sharing screen (⌃S)", remove: screen.toggle)
					}
					ForEach(Array(session.draftImages.enumerated()), id: \.element.id) { index, image in
						DraftImage(picture: image.preview, label: "Remove image \(index + 1)", help: "Remove image") {
							session.draftImages.removeAll { $0.id == image.id }
						}
					}
				}
			}
			ZStack(alignment: .topLeading) {
				if session.draft.isEmpty {
					// A phone has room for fewer words, and the composer must not grow to hold its own hint.
					Text(session.running && session.ready ? "Send a follow-up" : Th.phone ? "Ask the agent to build or fix something" : "Ask the agent to build, fix, or explore something")
						.font(.text(Th.text)).foregroundStyle(Th.ink3).lineLimit(1).frame(height: Th.messageLine).padding(.top, 2)
						.allowsHitTesting(false).accessibilityHidden(true)
				}
				// Only the session on show answers a request to write. An iPhone keeps the screens under it alive.
				ComposerText(text: $session.draft, focused: $focused, height: $height, writing: quick != nil ? returning : app.current === session ? shell.writing : 0, onPaste: session.paste, mentions: picker, crowd: session.crowd, onSubmit: send)
					.frame(height: height)
			}
			HStack(spacing: 4) {
				if voice.phase == .idle {
					ModelChip(session: session, menu: quick == nil ? .chipMenu : .bottom) { returning += 1 }
					if quick != nil {
						ProjectChip(chosen: session.projectId, menu: .bottom, asked: choosing) { app.file(session, in: $0) } closed: { returning += 1 }
							.help("Project (⌘P)")
						if let screen {
							Button(action: screen.toggle) {
								HStack(spacing: 6) { Icon(name: "screen"); Text("Share screen") }.fixedSize()
							}
							// On, it is the person's blue, as every switch is.
							.buttonStyle(.chip(tone: screen.on ? Th.blueMark : Th.ink))
							.help(screen.on ? "Stop sharing screen (⌃S)" : "Send a picture of this screen with your message (⌃S)")
							.accessibilityAddTraits(.isToggle)
							.accessibilityValue(screen.on ? "On" : "Off")
							.accessibilityIdentifier("share-screen")
						}
					} else {
						// It gives way first when the composer is narrow.
						ConnectionsChip(session: session)
					}
					Spacer(minLength: 0)
				} else {
					Button { voice.cancel() } label: { Icon(name: "x") }
						.buttonStyle(.mark(size: Th.row))
						.accessibilityLabel("Cancel dictation")
						.help("Cancel dictation")
					if voice.phase == .recording || voice.phase == .transcribing {
						VoiceWave(voice: voice).frame(maxWidth: .infinity, alignment: .leading)
					} else {
						Text(voice.label).font(.ui(13, .medium)).lineLimit(1)
						Spacer(minLength: 0)
					}
				}
				if voice.phase == .transcribing {
					Morph(size: 14).frame(width: Th.row, height: Th.row)
				} else if !app.connectedPlans.isEmpty || session.dictating {
					Button { voice.toggle(session, in: app) } label: {
						Icon(name: voice.phase == .recording ? "check" : voice.phase == .retry ? "retry" : "mic", size: 19)
					}
					.buttonStyle(.mark(size: Th.row, active: session.dictating))
					.disabled(voice.phase == .permission || session.sending)
					.help(voice.label)
					.accessibilityLabel(voice.label)
					.accessibilityIdentifier("dictate")
				}
				if session.ready && session.running {
					Button { Task { await session.stop() } } label: {
						RoundedRectangle(cornerRadius: 2).frame(width: 10, height: 10)
					}
					.buttonStyle(ActStyle(stop: true))
					.disabled(session.id == nil || (session.sending && !session.started) || session.stopping)
					.help("Stop (⌘.)")
					.accessibilityLabel("Stop")
					.accessibilityIdentifier("stop")
					.padding(.trailing, 4)
				}
				Button(action: send) { Icon(name: "arrow-up", size: 16, weight: 2.4) }
					.buttonStyle(ActStyle(stop: false))
					.disabled(session.dictating || !session.ready || session.sending || session.stopping || !session.hasDraft || (session.planUnavailable && session.host == nil && route.tiny))
					.help(people.map { "Send to \($0) (Return)" } ?? "Send (Return)")
					.accessibilityLabel(people.map { "Send to \($0)" } ?? "Send")
					.accessibilityIdentifier("act")
			}
			.padding(.leading, -8)
			// A project's servers load the first time one of its sessions needs them.
			.task(id: app.mcp.scope(of: session)) { if session.host == nil { await app.mcp.ensure(app.mcp.scope(of: session)) } }
		}
		.onDisappear { voice.cancel() }
		.onChange(of: ObjectIdentifier(session)) { voice.cancel(); picker.close() }
		.onChange(of: focused) { if !focused { picker.close() } }
		.onChange(of: app.current === session) { if app.current !== session { voice.cancel() } }
		.onChange(of: scenePhase) { if scenePhase == .background { voice.cancel() } }
		.onChange(of: shell.dictationRequest) {
			if app.current === session && !session.sending { voice.toggle(session, in: app) }
		}
		.padding(.top, 13).padding(.trailing, 9).padding(.bottom, 9).padding(.leading, 18)
		// Focus shows as the person's blue, in the edge.
		.card(corner: Th.composerCorner, line: focused ? Th.blueMark.opacity(0.55) : Th.fillStrong)
		.background {
			RoundedRectangle(cornerRadius: Th.composerCorner, style: .continuous).fill(Th.surface)
				// The quick prompt is a window, whose shadow is the system's.
				.shadow(color: .black.opacity(quick == nil ? 0.07 : 0), radius: 14, y: 5).shadow(color: .black.opacity(quick == nil ? 0.04 : 0), radius: 2, y: 1)
		}
		.animation(Th.ease(0.2), value: focused)
		// It floats over what is above the composer, in the paper of a menu.
		.overlay(alignment: .topLeading) {
			if quick == nil, !picker.found.isEmpty { MentionMenu(picker: picker).offset(x: 8, y: -MentionMenu.height(picker.found.count) - 8) }
		}
	}

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			card
			// The quick prompt's window grows to hold it, so there it stands below.
			if quick != nil, !picker.found.isEmpty { MentionMenu(picker: picker, lifted: false).padding(.leading, 8) }
		}
		// Its words begin where the conversation's do, so its edge stands a little outside them.
		.frame(maxWidth: Th.column + (Th.phone || flush ? 0 : 36))
		.padding(.horizontal, flush ? 0 : Th.phone ? 10 : Th.gutter - 18).padding(.bottom, flush ? 0 : Th.phone ? 10 : 18)
		.frame(maxWidth: .infinity)
	}

	private func send() {
		if let quick { quick() } else { Task { await session.send() } }
	}
}

// Where a new session works.
struct ProjectChip: View {
	@Environment(AppModel.self) private var app
	let chosen: String?
	var menu = Edge.chipMenu
	// Each change opens or closes its menu.
	var asked = 0
	let choose: (String?) -> Void
	var closed: () -> Void = {}
	@State private var open = false

	var body: some View {
		let projects = app.projects.filter { !$0.archived }, project = projects.first { $0.id == chosen }
		if !projects.isEmpty {
			Button { open.toggle() } label: {
				HStack(spacing: 6) {
					Icon(name: "folder")
					Text(project?.name ?? "No project").lineLimit(1)
					Icon(name: "chevron-down", size: 14).foregroundStyle(Th.ink3)
				}
			}
			.buttonStyle(.chip(active: open))
			.accessibilityLabel("Project: \(project?.name ?? "none")")
			.accessibilityIdentifier("project-chip")
			.popover(isPresented: $open, attachmentAnchor: .chipStart, arrowEdge: menu) {
				ProjectChoices(all: app.projectChoices, chosen: project?.id) { choose($0); open = false } close: { open = false }.paperMenu()
			}
			.onChange(of: asked) { open.toggle() }
			.onChange(of: open) { if !open { closed() } }
		}
	}
}

// The projects a new session can start in, the last used first. On the Mac the keyboard is in a field that finds one by
// its name, the arrows move in the list, and Return takes the row they are on. That begins at the last project used
// besides the chosen one, so ⌘P and Return go back to it. A phone shows the list alone, which a keyboard would cover.
struct ProjectChoices: View {
	// As they were when the menu opened, so a session that moves meanwhile moves no row.
	@State private var all: [Project?]
	private let chosen: String?
	private let create: (() -> Void)?
	private let choose: (String?) -> Void
	private let close: () -> Void
	@State private var query = ""
	@State private var index: Int
	@State private var pointer: CGPoint?
	@FocusState private var typing: Bool

	init(all: [Project?], chosen: String?, create: (() -> Void)? = nil, choose: @escaping (String?) -> Void, close: @escaping () -> Void) {
		_all = State(initialValue: all)
		_index = State(initialValue: all.firstIndex { $0?.id != chosen } ?? 0)
		self.chosen = chosen
		self.create = create
		self.choose = choose
		self.close = close
	}

	private func name(_ project: Project?) -> String { project?.name ?? "No project" }

	private var found: [Project?] {
		let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
		return needle.isEmpty ? all : all.filter { name($0).lowercased().contains(needle) }
	}

	var body: some View {
		let found = found
		VStack(alignment: .leading, spacing: 0) {
			if Th.phone { MenuLabel(text: "Where it works") } else {
				field
				MenuRule()
			}
			// The list keeps its height while it is searched. Only a long one scrolls, since that would cut the ring around
			// the row with the keyboard.
			if all.count < 9 {
				rows(found).frame(height: Th.row * CGFloat(all.count), alignment: .top)
			} else {
				ScrollViewReader { list in
					ScrollView { rows(found).padding(3) }.frame(height: Th.row * 8.5)
						.onChange(of: index) { if found.indices.contains(index) { list.scrollTo(found[index]?.id ?? "") } }
				}
			}
			if let create {
				MenuRule()
				Button("New project…", action: create).buttonStyle(.menuRow)
			}
		}
	}

	private var field: some View {
		HStack(spacing: 6) {
			Icon(name: "search", size: 16).foregroundStyle(Th.ink3)
			TextField("Choose a project", text: $query, prompt: Text("Choose a project").foregroundStyle(Th.ink3))
				.textFieldStyle(.plain).font(.ui(13))
				.focused($typing)
				.onKeyPress(.downArrow) { step(1) }
				.onKeyPress(.upArrow) { step(-1) }
				.onKeyPress(.escape) { close(); return .handled }
				.onSubmit { if found.indices.contains(index) { choose(found[index]?.id) } }
				.accessibilityIdentifier("find-project")
		}
		.padding(.horizontal, 10).frame(height: Th.row)
		.onAppear { typing = true }
		.onChange(of: query) { index = query.isEmpty ? all.firstIndex { $0?.id != chosen } ?? 0 : 0 }
	}

	private func step(_ by: Int) -> KeyPress.Result {
		if !found.isEmpty { index = (index + by + found.count) % found.count }
		return .handled
	}

	@ViewBuilder private func rows(_ found: [Project?]) -> some View {
		if found.isEmpty {
			Text("No project has that name.").font(.ui(13)).foregroundStyle(Th.ink2).padding(.horizontal, 10).frame(height: Th.row)
		} else {
			VStack(spacing: 0) {
				ForEach(Array(found.enumerated()), id: \.element?.id) { at, project in
					row(project, lit: Th.phone ? nil : at == index)
						// The pointer takes the list only once it moves, not where it lay when the list opened or scrolled under it.
						.onContinuousHover(coordinateSpace: .global) { phase in
							guard case .active(let point) = phase else { return }
							if let pointer, pointer != point { index = at }
							pointer = point
						}
						.id(project?.id ?? "")
				}
			}
		}
	}

	private func row(_ project: Project?, lit: Bool?) -> some View {
		Button { choose(project?.id) } label: {
			HStack(spacing: 6) {
				Text(name(project)).font(.ui(13)).lineLimit(1)
				Spacer(minLength: 0)
				ChosenMark().opacity(project?.id == chosen ? 1 : 0)
			}
		}
		.buttonStyle(.menuRow(lit: lit))
		.accessibilityAddTraits(project?.id == chosen ? .isSelected : [])
	}
}

// The people an @ could mean. The arrow keys move in it and Return takes one, while the keyboard stays in the text.
private struct MentionMenu: View {
	let picker: MentionPicker
	// The quick prompt's window casts the shadow itself.
	var lifted = true

	static func height(_ people: Int) -> CGFloat { min(CGFloat(people) * Th.row, Th.row * 5.5) + 12 }

	var body: some View {
		ScrollViewReader { list in
			ScrollView {
				VStack(spacing: 0) {
					ForEach(Array(picker.found.enumerated()), id: \.element.id) { index, person in
						Button { picker.choose(person) } label: {
							HStack(spacing: 10) {
								if person == .tiny { Mark(.thread, size: 12).frame(width: 20, height: 20) }
								else { PersonMark(person: Person(id: person.id, name: person.name), size: 20, invited: person.invited) }
								Text(verbatim: person.name).lineLimit(1).truncationMode(.middle)
								Spacer(minLength: 0)
								if person == .tiny || person.invited { MenuHint(text: person.invited ? "Invited" : "The agent") }
							}
						}
						.buttonStyle(.menuRow)
						.background(index == picker.index ? Th.fill : .clear, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
						.onHover { if $0 { picker.index = index } }
						.accessibilityLabel(person.invited ? "\(person.name), invited" : person.name)
						.accessibilityAddTraits(index == picker.index ? .isSelected : [])
						.accessibilityIdentifier("mention-\(person.handle)")
						.id(person.id)
					}
				}
				.padding(6)
			}
			.scrollBounceBehavior(.basedOnSize)
			.onChange(of: picker.index) { if picker.found.indices.contains(picker.index) { list.scrollTo(picker.found[picker.index].id) } }
		}
		.frame(width: 248, height: Self.height(picker.found.count))
		.background(Th.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
		.overlay { RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Th.line) }
		.shadow(color: .black.opacity(lifted ? 0.16 : 0), radius: 16, y: 8)
	}
}

// The composer's text. Return sends and Shift-Return starts a new line. It grows up to a limit, then
// scrolls.
#if os(macOS)
struct ComposerText: NSViewRepresentable {
	@Binding var text: String
	@Binding var focused: Bool
	@Binding var height: CGFloat
	// Changes when the person asked to write: a new session, or Return on a session in the list.
	let writing: Int
	let onPaste: ([Data]) -> Void
	let mentions: MentionPicker
	let crowd: [Addressee]
	let onSubmit: () -> Void

	final class Field: NSTextView {
		var onFocus: (Bool) -> Void = { _ in }
		var onPaste: ([Data]) -> Void = { _ in }

		// Advertise images so the Edit menu enables Paste even though the field itself is plain text.
		private static let imageTypes = NSImage.imageTypes.filter { UTType($0)?.conforms(to: .image) == true }.map { NSPasteboard.PasteboardType($0) }
		override var readablePasteboardTypes: [NSPasteboard.PasteboardType] { super.readablePasteboardTypes + Self.imageTypes }

		override func paste(_ sender: Any?) {
			var images: [Data] = []
			for item in NSPasteboard.general.pasteboardItems ?? [] {
				guard let type = item.availableType(from: Self.imageTypes), let data = item.data(forType: type) else { continue }
				images.append(data)
				if images.count > PastedImage.limit { break }
			}
			if images.isEmpty { super.paste(sender) } else { onPaste(images) }
		}

		override func becomeFirstResponder() -> Bool {
			let became = super.becomeFirstResponder()
			if became { onFocus(true) }
			return became
		}

		override func resignFirstResponder() -> Bool {
			let resigned = super.resignFirstResponder()
			if resigned { onFocus(false) }
			return resigned
		}

		// A session that opens takes the keyboard only when nothing else holds it. The person may be walking the
		// sidebar with the arrow keys, and each row they pass opens a session.
		override func viewDidMoveToWindow() {
			super.viewDidMoveToWindow()
			DispatchQueue.main.async { [weak self] in
				guard let self, let window, window.firstResponder === window else { return }
				window.makeFirstResponder(self)
			}
		}
	}

	func makeCoordinator() -> Coordinator { Coordinator(self) }

	func makeNSView(context: Context) -> NSScrollView {
		let field = Field()
		field.delegate = context.coordinator
		field.onFocus = { value in DispatchQueue.main.async { context.coordinator.parent.focused = value } }
		field.onPaste = { context.coordinator.parent.onPaste($0) }
		field.drawsBackground = false
		field.isRichText = false
		field.allowsUndo = true
		field.isAutomaticQuoteSubstitutionEnabled = false
		field.isAutomaticDashSubstitutionEnabled = false
		field.isAutomaticTextReplacementEnabled = false
		field.textContainerInset = NSSize(width: 0, height: 2)
		field.textContainer?.lineFragmentPadding = 0
		field.textContainer?.widthTracksTextView = true
		field.isVerticallyResizable = true
		field.autoresizingMask = [.width]
		let style = NSMutableParagraphStyle()
		style.minimumLineHeight = Th.messageLine
		style.maximumLineHeight = Th.messageLine
		let font = Fonts.text(Th.text)
		field.font = font
		field.defaultParagraphStyle = style
		// The letters stand in the middle of their line, as the placeholder's do.
		field.typingAttributes = [.font: font, .paragraphStyle: style, .foregroundColor: Th.Native.ink, .baselineOffset: (Th.messageLine - (font.ascender - font.descender + font.leading)) / 2]
		field.textColor = Th.Native.ink
		field.insertionPointColor = Th.Native.blueMark
		field.selectedTextAttributes = [.backgroundColor: Th.Native.selection]
		field.string = text
		field.setAccessibilityLabel("Message")
		field.setAccessibilityIdentifier("composer")
		mentions.type = { [weak field] range, text in
			guard let field, NSMaxRange(range) <= (field.string as NSString).length else { return }
			field.window?.makeFirstResponder(field)
			field.insertText(text, replacementRange: range)
		}

		let scroll = NSScrollView()
		scroll.drawsBackground = false
		scroll.hasVerticalScroller = true
		scroll.autohidesScrollers = true
		scroll.scrollerStyle = .overlay
		scroll.documentView = field
		context.coordinator.writing = writing
		DispatchQueue.main.async { context.coordinator.measure(field) }
		return scroll
	}

	func updateNSView(_ scroll: NSScrollView, context: Context) {
		context.coordinator.parent = self
		guard let field = scroll.documentView as? Field else { return }
		if context.coordinator.writing != writing {
			context.coordinator.writing = writing
			DispatchQueue.main.async { field.window?.makeFirstResponder(field) }
		}
		defer { context.coordinator.paint(field) }
		guard field.string != text else { return }
		field.string = text
		field.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
		DispatchQueue.main.async { context.coordinator.measure(field) }
	}

	final class Coordinator: NSObject, NSTextViewDelegate {
		var parent: ComposerText
		var writing = 0
		init(_ parent: ComposerText) { self.parent = parent }

		func textDidChange(_ notification: Notification) {
			guard let field = notification.object as? NSTextView else { return }
			parent.text = field.string
			measure(field)
			paint(field)
			suggest(field)
		}

		// The names the text holds are blue while it is written, so one that reaches someone is told from one that
		// doesn't. Only the drawing changes, so Undo knows nothing of it.
		@MainActor func paint(_ field: NSTextView) {
			guard let layout = field.layoutManager else { return }
			layout.removeTemporaryAttribute(.foregroundColor, forCharacterRange: NSRange(location: 0, length: (field.string as NSString).length))
			guard !parent.crowd.isEmpty else { return }
			for (range, _) in Mentions.all(in: field.string, parent.crowd) { layout.addTemporaryAttribute(.foregroundColor, value: Th.Native.blueMark, forCharacterRange: range) }
		}

		func textViewDidChangeSelection(_ notification: Notification) {
			if let field = notification.object as? NSTextView { suggest(field) }
		}

		// The names an @ could mean, while it is being typed.
		@MainActor private func suggest(_ field: NSTextView) {
			let place = field.selectedRange()
			parent.mentions.update(field.string, caret: place.length == 0 && field.window?.firstResponder === field && !field.hasMarkedText() ? place.location : nil, parent.crowd)
		}

		func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
			if !parent.mentions.found.isEmpty {
				switch selector {
				case #selector(NSResponder.moveUp(_:)): parent.mentions.move(-1); return true
				case #selector(NSResponder.moveDown(_:)): parent.mentions.move(1); return true
				case #selector(NSResponder.cancelOperation(_:)): parent.mentions.decline(); return true
				case #selector(NSResponder.insertTab(_:)): parent.mentions.choose(); return true
				case #selector(NSResponder.insertNewline(_:)) where NSApp.currentEvent?.modifierFlags.contains(.shift) != true: parent.mentions.choose(); return true
				default: break
				}
			}
			guard selector == #selector(NSResponder.insertNewline(_:)) else { return false }
			if NSApp.currentEvent?.modifierFlags.contains(.shift) == true {
				textView.insertNewlineIgnoringFieldEditor(nil)
			} else {
				parent.onSubmit()
			}
			return true
		}

		func measure(_ field: NSTextView) {
			guard let layout = field.layoutManager, let container = field.textContainer else { return }
			layout.ensureLayout(for: container)
			let used = layout.usedRect(for: container).height + field.textContainerInset.height * 2
			// The quick prompt's own window is only as tall as its words.
			let room = field.window is NSPanel ? field.window?.screen?.visibleFrame.height : field.window?.frame.height
			let limit = max(120, (room ?? 800) * 0.4)
			let height = min(max(24, ceil(used)), limit)
			if parent.height != height { parent.height = height }
		}
	}
}

#else

// The composer's text on the iPhone. The keyboard's Return starts a new line, as it does in every app that writes
// messages there, and the round button sends. With a keyboard attached, Return sends and Shift-Return starts a line.
struct ComposerText: UIViewRepresentable {
	@Binding var text: String
	@Binding var focused: Bool
	@Binding var height: CGFloat
	// Grows when the person asked to write: a new session.
	let writing: Int
	let onPaste: ([Data]) -> Void
	let mentions: MentionPicker
	let crowd: [Addressee]
	let onSubmit: () -> Void

	// The newest request to write that a composer answered. A new session's composer comes on screen after the request
	// was made, so it compares with this and not with what it first saw.
	private static var answered = 0

	final class Field: UITextView {
		var onPaste: ([Data]) -> Void = { _ in }
		var onSubmit: () -> Void = {}
		var onWidth: () -> Void = {}
		var wantsKeyboard = false
		private var width: CGFloat = 0

		override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
			if action == #selector(paste(_:)), UIPasteboard.general.hasImages { return true }
			return super.canPerformAction(action, withSender: sender)
		}

		override func paste(_ sender: Any?) {
			let board = UIPasteboard.general
			guard board.hasImages else { return super.paste(sender) }
			// Read the source bytes so ImageIO can downsample before decoding a large photo.
			let items = board.types(forItemSet: nil) ?? []
			var images: [Data] = []
			for (index, types) in items.enumerated() {
				guard let type = types.first(where: { UTType($0)?.conforms(to: .image) == true }),
				      let data = board.data(forPasteboardType: type, inItemSet: IndexSet(integer: index))?.first else { continue }
				images.append(data)
				if images.count > PastedImage.limit { break }
			}
			if images.isEmpty { images = board.images?.prefix(PastedImage.limit + 1).compactMap { $0.pngData() } ?? [] }
			if images.isEmpty { super.paste(sender) } else { onPaste(images) }
		}

		override func didMoveToWindow() {
			super.didMoveToWindow()
			guard window != nil, wantsKeyboard else { return }
			wantsKeyboard = false
			DispatchQueue.main.async { [weak self] in self?.becomeFirstResponder() }
		}

		override func layoutSubviews() {
			super.layoutSubviews()
			guard bounds.width != width else { return }
			width = bounds.width
			onWidth()
		}

		override var keyCommands: [UIKeyCommand]? {
			let send = UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(submit))
			send.wantsPriorityOverSystemBehavior = true
			return [send]
		}

		@objc private func submit() { onSubmit() }
	}

	func makeCoordinator() -> Coordinator { Coordinator(self) }

	func makeUIView(context: Context) -> Field {
		let coordinator = context.coordinator
		let field = Field(usingTextLayoutManager: false)
		field.delegate = coordinator
		field.onPaste = { coordinator.parent.onPaste($0) }
		field.onSubmit = {
			if coordinator.parent.mentions.found.isEmpty { coordinator.parent.onSubmit() } else { coordinator.parent.mentions.choose() }
		}
		mentions.type = { [weak field] range, text in
			guard let field, NSMaxRange(range) <= (field.text as NSString).length else { return }
			field.selectedRange = range
			field.insertText(text)
		}
		field.onWidth = { [weak field] in
			guard let field else { return }
			DispatchQueue.main.async { coordinator.measure(field) }
		}
		field.backgroundColor = .clear
		field.smartQuotesType = .no
		field.smartDashesType = .no
		field.textContainerInset = UIEdgeInsets(top: 2, left: 0, bottom: 2, right: 0)
		field.textContainer.lineFragmentPadding = 0
		field.font = Fonts.text(Th.text)
		field.textColor = Th.Native.ink
		field.tintColor = Th.Native.blueMark
		field.text = text
		coordinator.dress(field)
		field.accessibilityLabel = "Message"
		field.accessibilityIdentifier = "composer"
		field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
		answer(field)
		return field
	}

	func updateUIView(_ field: Field, context: Context) {
		context.coordinator.parent = self
		answer(field)
		guard field.text != text else { return }
		field.text = text
		context.coordinator.dress(field)
		DispatchQueue.main.async { context.coordinator.measure(field) }
	}

	private func answer(_ field: Field) {
		guard writing > Self.answered else { return }
		Self.answered = writing
		if field.window == nil { field.wantsKeyboard = true } else { DispatchQueue.main.async { field.becomeFirstResponder() } }
	}

	final class Coordinator: NSObject, UITextViewDelegate {
		var parent: ComposerText
		init(_ parent: ComposerText) { self.parent = parent }

		// The letters stand in the middle of their line, as the placeholder's do. UIKit forgets a text view's typing
		// attributes whenever its text is set, so the whole text is dressed after each change.
		func dress(_ field: UITextView) {
			let style = NSMutableParagraphStyle()
			style.minimumLineHeight = Th.messageLine
			style.maximumLineHeight = Th.messageLine
			let font = Fonts.text(Th.text)
			let attributes: [NSAttributedString.Key: Any] = [.font: font, .paragraphStyle: style, .foregroundColor: Th.Native.ink, .baselineOffset: (Th.messageLine - (font.ascender - font.descender + font.leading)) / 2]
			field.textStorage.addAttributes(attributes, range: NSRange(location: 0, length: field.textStorage.length))
			// The names the text holds are blue while it is written, so one that reaches someone is told from one that doesn't.
			if !parent.crowd.isEmpty {
				for (range, _) in Mentions.all(in: field.text, parent.crowd) { field.textStorage.addAttribute(.foregroundColor, value: Th.Native.blueMark, range: range) }
			}
			field.typingAttributes = attributes
		}

		func textViewDidChange(_ field: UITextView) {
			parent.text = field.text
			// Text an input method is still composing keeps the attributes that mark it.
			if field.markedTextRange == nil { dress(field) }
			measure(field)
			suggest(field)
		}

		func textViewDidChangeSelection(_ field: UITextView) { suggest(field) }

		// The names an @ could mean, while it is being typed.
		@MainActor private func suggest(_ field: UITextView) {
			let place = field.selectedRange
			parent.mentions.update(field.text, caret: place.length == 0 && field.isFirstResponder ? place.location : nil, parent.crowd)
		}

		func textViewDidBeginEditing(_ field: UITextView) { DispatchQueue.main.async { self.parent.focused = true } }
		func textViewDidEndEditing(_ field: UITextView) { DispatchQueue.main.async { self.parent.focused = false } }

		// The composer grows to a quarter of the screen, which leaves the conversation in view above the keyboard.
		func measure(_ field: UITextView) {
			field.layoutManager.ensureLayout(for: field.textContainer)
			let used = field.layoutManager.usedRect(for: field.textContainer).height + field.textContainerInset.top + field.textContainerInset.bottom
			let limit = max(120, (field.window?.bounds.height ?? 800) * 0.25)
			let height = min(max(24, ceil(used)), limit)
			if parent.height != height { parent.height = height }
		}
	}
}
#endif

// ---- The model and effort ----

private struct ModelChip: View {
	let session: SessionModel
	let menu: Edge
	let closed: () -> Void
	@State private var open = false

	var body: some View {
		let effort = effortOption(session.effort)
		Button { open.toggle() } label: {
			HStack(spacing: 6) {
				ViewThatFits(in: .horizontal) {
					HStack(spacing: 6) {
						Text(session.modelName)
						Text(effort.name).font(.ui(12.5)).foregroundStyle(Th.ink2)
					}
					HStack(spacing: 6) {
						Text(session.modelName).lineLimit(1)
						Text(effort.label).font(.ui(12.5)).foregroundStyle(Th.ink2).fixedSize()
					}
				}
				if session.host == nil { Icon(name: "chevron-down", size: 14).foregroundStyle(Th.ink3) }
			}
		}
		.buttonStyle(.chip(active: open, tone: session.host == nil ? Th.ink : Th.ink2))
		.layoutPriority(1)
		.accessibilityLabel("\(session.modelName), \(effort.name)")
		.allowsHitTesting(session.host == nil)
		.disabled(session.sending && session.id == nil)
		.popover(isPresented: $open, attachmentAnchor: .chipStart, arrowEdge: menu) { ModelMenu(session: session).paperMenu() }
		.onChange(of: open) { if !open { closed() } }
		.help(session.host.map { "\($0.name) chooses the model of this session" } ?? "Model and effort")
		.accessibilityIdentifier("model")
	}
}

// A session keeps its provider. A draft can choose any of the account's models.
private struct ModelMenu: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel

	private func choices(_ options: ArraySlice<ModelOption>, compact: Bool = false) -> some View {
		VStack(spacing: 0) {
			ForEach(options, id: \.value) { option in
				let chosen = option.value == session.model
				Button { app.choose(model: option.value, effort: session.effort, for: session) } label: {
					HStack(spacing: 6) {
						VStack(alignment: .leading, spacing: 1) {
							Text(option.label).font(.ui(13, chosen ? .semibold : .regular))
							if !compact { MenuHint(text: option.hint) }
						}
						Spacer(minLength: 0)
						ChosenMark().opacity(chosen ? 1 : 0)
					}
				}
				.buttonStyle(.menuRow)
				.accessibilityIdentifier(option.value)
				.accessibilityAddTraits(chosen ? .isSelected : [])
			}
		}
	}

	var body: some View {
		let models = session.models
		let efforts = session.provider?.efforts.map(effortOption) ?? []
		let level = efforts.firstIndex { $0.value == session.effort } ?? 0
		VStack(alignment: .leading, spacing: 0) {
			if models.count > 1 || session.planUnavailable {
				MenuLabel(text: "model")
				// Keep every choice and the effort scale above the phone keyboard.
				if Th.phone && models.count > 4 {
					let split = (models.count + 1) / 2
					HStack(alignment: .top, spacing: 0) {
						choices(models.prefix(split), compact: true)
						choices(models.dropFirst(split), compact: true)
					}
				} else {
					choices(models[...])
				}
				if !efforts.isEmpty { MenuRule() }
			}
			if !efforts.isEmpty {
				MenuLabel(text: "effort")
				HStack(spacing: 4) {
					ForEach(Array(efforts.enumerated()), id: \.element.value) { index, option in
						Button { app.choose(effort: option.value, for: session) } label: { Text(option.label) }
							.buttonStyle(EffortStepStyle(index: index, chosen: index == level, below: index < level))
							.help(option.name)
							.accessibilityLabel(option.name)
							.accessibilityAddTraits(index == level ? .isSelected : [])
					}
				}
				.padding(.horizontal, 4).padding(.top, 2)
				Text(efforts[level].hint).font(.ui(11.5)).foregroundStyle(Th.ink3).padding(.horizontal, 10).padding(.top, 8).padding(.bottom, 6)
			}
		}
	}
}

private struct EffortStepStyle: ButtonStyle {
	let index: Int
	let chosen: Bool
	let below: Bool

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			VStack(spacing: 6) {
				Rectangle()
					.fill(chosen ? Th.red : below ? Th.ink : state.lit ? Th.ink3 : Th.fillStrong)
					.frame(maxWidth: 36).frame(height: CGFloat(index + 1) * 6)
					.frame(height: 30, alignment: .bottom)
				label.font(.ui(11, chosen ? .semibold : .regular)).foregroundStyle(chosen || state.lit ? Th.ink : Th.ink3)
			}
			.padding(.top, 6).padding(.bottom, 4)
			.frame(maxWidth: .infinity)
			.background(state.down ? Th.fillStrong : state.lit ? Th.fill : .clear)
			.animation(Th.ease(0.2), value: chosen)
		}
		.makeBody(configuration: configuration)
	}
}

// ---- Pieces of a paper menu ----

extension Edge {
	// A chip sits at the foot of the composer, so its menu opens above it. The Mac names that side by the chip's edge
	// and the iPhone by the menu's.
	static var chipMenu: Edge {
		#if os(macOS)
		.top
		#else
		.bottom
		#endif
	}
}

extension PopoverAttachmentAnchor {
	// A chip's menu hangs from the chip's first word, not its middle. What is chosen in the menu changes the chip's
	// words and so its width, and a menu hung from the middle would slide under the pointer with every choice.
	static var chipStart: PopoverAttachmentAnchor { .rect(.rect(CGRect(x: 0, y: 0, width: 72, height: 30))) }
}

// A menu's lowercase label.
struct MenuLabel: View {
	let text: String
	var body: some View {
		Text(text.sentence).foregroundStyle(Th.ink3).font(.ui(11.5, .semibold)).lineLimit(2)
			.fixedSize(horizontal: false, vertical: true)
			.padding(.horizontal, 10).padding(.vertical, 6)
			.accessibilityAddTraits(.isHeader)
	}
}

// The quiet second line of a menu row.
struct MenuHint: View {
	let text: String
	var body: some View { Text(text).font(.ui(11.5)).foregroundStyle(Th.ink3) }
}

struct ChosenMark: View {
	var body: some View { Circle().fill(Th.blueMark).frame(width: 10, height: 10).accessibilityHidden(true) }
}

// A hairline between two parts of a menu. It only divides, so it is not the black edge of something to act on, and
// it stops short of the popover's rounded sides.
struct MenuRule: View {
	var body: some View { Rectangle().fill(Th.line).frame(height: 1).padding(.horizontal, 10).padding(.vertical, 6) }
}

// What a choice in a paper menu means, under it.
struct MenuNote: View {
	let text: String
	var body: some View {
		Text(text).font(.ui(11.5)).foregroundStyle(Th.ink3).fixedSize(horizontal: false, vertical: true)
			.padding(.horizontal, 10).padding(.top, 2).padding(.bottom, 8)
	}
}

// ---- The session's connections ----

// Which of the usable servers the agent may use in this session.
private struct ConnectionsChip: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	@State private var open = false

	var body: some View {
		let mcp = app.mcp!
		let usable = mcp.usable(for: session)
		let on = mcp.enabled(for: session)
		let source = app.projects.first { $0.id == mcp.scope(of: session) }
		let postponed = session.sending ? [] : app.postponed(for: session)
		if !usable.isEmpty && !mcp.isLoading(session) {
			let label = Self.label(on: on, usable: usable)
			Button { open.toggle() } label: {
				HStack(spacing: 6) {
					Icon(name: "plug", size: 16)
					ViewThatFits(in: .horizontal) {
						Text(label)
						Text(on.isEmpty ? "Off" : String(on.count))
					}
					Icon(name: "chevron-down", size: 14).foregroundStyle(Th.ink3)
				}
			}
			.buttonStyle(.chip(active: open, tone: on.isEmpty ? Th.ink3 : Th.ink))
			.accessibilityLabel(label)
			.disabled(session.sending)
			.popover(isPresented: $open, attachmentAnchor: .chipStart, arrowEdge: .chipMenu) {
				ConnectionsMenu(session: session) {
					open = false
					app.sheet = .connections(source?.id)
				}
				.paperMenu()
			}
			.help(on.isEmpty ? "The agent can use no connections in this session" : "The agent can use \(on.map(\.shownTitle).joined(separator: ", ")) in this session")
			.accessibilityIdentifier("connections")
		} else if let source, mcp.byProject[source.id] != nil, usable.isEmpty, session.id == nil, !session.sending, postponed.isEmpty, app.waiting(for: session).isEmpty {
			Button { app.sheet = .connections(source.id) } label: {
				HStack(spacing: 6) {
					Icon(name: "plug", size: 16)
					Text("Add connection")
				}
			}
			.buttonStyle(.chip(tone: Th.ink2))
		}
		// What the person put off on the welcome's card, which this brings back.
		if let first = postponed.first {
			let label = postponed.count == 1 ? "Connect \(app.title(of: first))" : "\(postponed.count) to connect"
			Button { app.putOff([], for: session) } label: {
				HStack(spacing: 6) {
					Icon(name: "plug", size: 16)
					ViewThatFits(in: .horizontal) {
						Text(label)
						Text("Connect")
					}
				}
			}
			.buttonStyle(.chip(tone: Th.ink2))
			.accessibilityLabel(label)
			.accessibilityIdentifier("ready-chip")
		}
	}

	static func label(on: [Server], usable: [Server]) -> String {
		if on.isEmpty { return "Connections off" }
		if on.count == usable.count { return usable.count == 1 ? usable[0].shownTitle : "\(usable.count) connections" }
		return "\(on.count) of \(usable.count) connections"
	}
}

// A switch for each usable server of the session's scope. A switch that is on is the person's blue.
private struct ConnectionsMenu: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	let manage: () -> Void

	var body: some View {
		let mcp = app.mcp!
		let on = Set(mcp.enabled(for: session).map(\.name))
		let source = app.projects.first { $0.id == mcp.scope(of: session) }
		VStack(alignment: .leading, spacing: 0) {
			MenuLabel(text: "\(source?.name ?? "Account") connections in this session")
			ScrollView {
				VStack(spacing: 0) {
					ForEach(mcp.usable(for: session)) { server in
						if server.name == "github" {
							HStack(spacing: 10) {
								ServerMark(name: server.name, title: server.shownTitle)
								Text(server.shownTitle)
								Spacer(minLength: 8)
								Text("Always on").font(.ui(11.5)).foregroundStyle(Th.ink3)
							}
							.padding(.horizontal, 10).frame(minHeight: Th.row)
							.accessibilityElement(children: .combine)
						} else {
							// The name keeps one weight on and off, so nothing but the switch moves.
							Toggle(isOn: Binding { on.contains(server.name) } set: { _ in mcp.toggle(server.name, for: session) }) {
								HStack(spacing: 10) {
									ServerMark(name: server.name, title: server.shownTitle)
									Text(server.shownTitle).lineLimit(1).truncationMode(.tail)
								}
							}
							.toggleStyle(.paper(row: true))
							.accessibilityLabel(server.shownTitle)
						}
					}
				}
				// Room for a row's focus ring, which the scroll view would otherwise cut off at its edges.
				.padding(4)
			}
			.padding(-4)
			.frame(maxHeight: 320)
			.fixedSize(horizontal: false, vertical: true)
			if mcp.usable(for: session).contains(where: { $0.name != "github" }) {
				Text("Switch off connections when the agent reads content you don’t trust.")
					.font(.ui(11.5)).lineSpacing(2).foregroundStyle(Th.ink3)
					.fixedSize(horizontal: false, vertical: true)
					.padding(.horizontal, 10).padding(.top, 8).padding(.bottom, 6)
			}
			MenuRule()
			Button(action: manage) {
				HStack(spacing: 10) {
					Icon(name: "plug")
					Text("Manage connections")
				}
			}
			.buttonStyle(.menuRow)
		}
	}
}

// ---- Send and Stop ----

struct ActStyle: ButtonStyle {
	let stop: Bool

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			let color: Color = stop ? Th.red : state.enabled ? Th.blueMark : Th.fillStrong
			label
				.foregroundStyle(state.enabled || stop ? Th.white : Th.ink3)
				.frame(width: 30, height: 30)
				.background(RoundedRectangle(cornerRadius: stop ? 8 : 15, style: stop ? .continuous : .circular).fill(state.down ? color.mix(with: Th.black, by: 0.28) : state.lit ? color.mix(with: Th.black, by: 0.14) : color))
				.opacity(stop && !state.enabled ? 0.6 : 1)
				.scaleEffect(state.down ? 0.94 : 1)
				.focusShape(RoundedRectangle(cornerRadius: stop ? 8 : 15))
		}
		.makeBody(configuration: configuration)
	}
}
