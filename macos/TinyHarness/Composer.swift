// Writing to the agent: the composer, the model and effort menu, and the one button that sends and stops.
import AppKit
import SwiftUI

struct Dock: View {
	@Environment(AppModel.self) private var app
	@Bindable var session: SessionModel
	@Binding var modelMenu: Bool
	@State private var focused = false
	@State private var height: CGFloat = 24

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			ZStack(alignment: .topLeading) {
				if session.draft.isEmpty {
					Text("Ask the agent to build, fix, or explore something").font(.geist(15)).foregroundStyle(Th.ink3).padding(.top, 2).allowsHitTesting(false)
				}
				ComposerText(text: $session.draft, focused: $focused, height: $height) { Task { await session.send() } }
					.frame(height: height)
			}
			HStack(spacing: 4) {
				ModelChip(session: session, open: $modelMenu).fixedSize()
				// Which connections the session uses (Connections.swift). It gives way first when the dock is narrow.
				ConnectionsChip(session: session)
				Spacer(minLength: 0)
				ActButton(session: session)
			}
			.padding(.leading, -6)
			// A project's servers load the first time one of its sessions needs them, as loadSessionServers() does.
			.task(id: app.mcp.scope(of: session)) { await app.mcp.ensure(app.mcp.scope(of: session)) }
		}
		.padding(.top, 12).padding(.trailing, 12).padding(.bottom, 10).padding(.leading, 16)
		.background(Th.surface)
		.edge()
		// Focus shows as the person's blue, a bar under the composer.
		.background(Th.blueMark.offset(y: focused ? 4 : 0))
		.animation(Th.ease(0.2), value: focused)
		.frame(maxWidth: 760)
		.padding(.horizontal, 28).padding(.bottom, 20)
		.frame(maxWidth: .infinity)
		.overlay(alignment: .top) {
			LinearGradient(colors: [Th.bg.opacity(0), Th.bg], startPoint: .top, endPoint: .bottom)
				.frame(height: 24).offset(y: -24).allowsHitTesting(false)
		}
		.background(Th.bg)
	}
}

// The composer's text: Return sends and Shift-Return starts a new line. It grows with its text up to a limit, then
// scrolls.
struct ComposerText: NSViewRepresentable {
	@Binding var text: String
	@Binding var focused: Bool
	@Binding var height: CGFloat
	let onSubmit: () -> Void

	final class Field: NSTextView {
		var onFocus: (Bool) -> Void = { _ in }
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
		override func viewDidMoveToWindow() {
			super.viewDidMoveToWindow()
			DispatchQueue.main.async { [weak self] in self?.window?.makeFirstResponder(self) }
		}
	}

	func makeCoordinator() -> Coordinator { Coordinator(self) }

	func makeNSView(context: Context) -> NSScrollView {
		let field = Field()
		field.delegate = context.coordinator
		field.onFocus = { value in DispatchQueue.main.async { context.coordinator.parent.focused = value } }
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
		style.minimumLineHeight = 22.5
		style.maximumLineHeight = 22.5
		let font = Fonts.nsFont("Geist", 15, 400)
		field.font = font
		field.defaultParagraphStyle = style
		field.typingAttributes = [.font: font, .paragraphStyle: style, .foregroundColor: Th.nsInk, .baselineOffset: 2.5]
		field.textColor = Th.nsInk
		field.insertionPointColor = Th.nsInk
		field.selectedTextAttributes = [.backgroundColor: Th.nsYellow, .foregroundColor: Th.nsBlack]
		field.string = text
		field.setAccessibilityLabel("Message")

		let scroll = NSScrollView()
		scroll.drawsBackground = false
		scroll.hasVerticalScroller = true
		scroll.autohidesScrollers = true
		scroll.scrollerStyle = .overlay
		scroll.documentView = field
		DispatchQueue.main.async { context.coordinator.measure(field) }
		return scroll
	}

	func updateNSView(_ scroll: NSScrollView, context: Context) {
		context.coordinator.parent = self
		guard let field = scroll.documentView as? Field, field.string != text else { return }
		field.string = text
		field.setSelectedRange(NSRange(location: (text as NSString).length, length: 0))
		DispatchQueue.main.async { context.coordinator.measure(field) }
	}

	final class Coordinator: NSObject, NSTextViewDelegate {
		var parent: ComposerText
		init(_ parent: ComposerText) { self.parent = parent }

		func textDidChange(_ notification: Notification) {
			guard let field = notification.object as? NSTextView else { return }
			parent.text = field.string
			measure(field)
		}

		func textView(_ textView: NSTextView, doCommandBy selector: Selector) -> Bool {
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
			let limit = max(120, (field.window?.frame.height ?? 800) * 0.4)
			let height = min(max(24, ceil(used)), limit)
			if parent.height != height { parent.height = height }
		}
	}
}

// ---- The model and effort ----

struct ChipAnchor: PreferenceKey {
	static let defaultValue: Anchor<CGRect>? = nil
	static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = value ?? nextValue() }
}

private struct ModelChip: View {
	let session: SessionModel
	@Binding var open: Bool
	@State private var hover = false

	var body: some View {
		Button { open.toggle() } label: {
			HStack(spacing: 6) {
				Text(MODELS.first { $0.value == session.model }?.label ?? session.model).font(.jost(13.5, 500))
				Text(session.effort == "medium" ? "Medium" : EFFORTS.first { $0.value == session.effort }?.label ?? session.effort).font(.jost(13.5)).foregroundStyle(Th.ink2)
				Icon(name: "chevron-down", size: 14).foregroundStyle(Th.ink3)
			}
			.padding(.horizontal, 8).frame(height: 30)
			.background(hover || open ? Th.fill : .clear)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.disabled(session.sending && session.id == nil)
		.anchorPreference(key: ChipAnchor.self, value: .bounds) { $0 }
		.help("Model and effort")
	}
}

// A menu cut from paper. Effort is a stair of five steps, lit up to the one chosen, with the chosen step in red.
struct ModelMenu: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	let close: () -> Void

	var body: some View {
		let level = EFFORTS.firstIndex { $0.value == session.effort } ?? 2
		VStack(alignment: .leading, spacing: 0) {
			Text("model").font(.jost(12.5, 600)).padding(.horizontal, 10).padding(.vertical, 6)
			ForEach(MODELS, id: \.value) { option in
				MenuRow(chosen: option.value == session.model, title: option.label, hint: option.hint) {
					app.choose(model: option.value, effort: session.effort)
				}
			}
			Rectangle().fill(Th.ink).frame(height: 2).padding(.horizontal, -6).padding(.vertical, 6)
			Text("effort").font(.jost(12.5, 600)).padding(.horizontal, 10).padding(.vertical, 6)
			HStack(spacing: 4) {
				ForEach(Array(EFFORTS.enumerated()), id: \.element.value) { index, option in
					EffortStep(index: index, label: option.label, chosen: index == level, lit: index < level) {
						app.choose(model: session.model, effort: option.value)
					}
					.help(option.name)
				}
			}
			.padding(.horizontal, 4).padding(.top, 2)
			Text(EFFORTS[level].hint).font(.jost(12.5)).foregroundStyle(Th.ink3).padding(.horizontal, 10).padding(.top, 8).padding(.bottom, 6)
		}
		.padding(6)
		.frame(width: 288)
		.foregroundStyle(Th.ink)
		.cutPaper()
		.onExitCommand(perform: close)
	}
}

private struct MenuRow: View {
	let chosen: Bool
	let title: String
	let hint: String
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			HStack(spacing: 10) {
				VStack(alignment: .leading, spacing: 1) {
					Text(title).font(.jost(14, chosen ? 600 : 400))
					Text(hint).font(.jost(12.5)).foregroundStyle(hover ? Th.bg : Th.ink3)
				}
				Spacer(minLength: 0)
				// The chosen option is marked by the person's blue circle.
				Circle().fill(hover ? Th.bg : Th.blueMark).frame(width: 10, height: 10).opacity(chosen ? 1 : 0)
			}
			.foregroundStyle(hover ? Th.bg : Th.ink)
			.padding(.horizontal, 10).padding(.vertical, 6).frame(minHeight: 34)
			.background(hover ? Th.ink : .clear)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.accessibilityAddTraits(chosen ? .isSelected : [])
	}
}

private struct EffortStep: View {
	let index: Int
	let label: String
	let chosen: Bool
	let lit: Bool
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			VStack(spacing: 6) {
				Rectangle()
					.fill(chosen ? Th.red : lit ? Th.ink : hover ? Th.ink3 : Th.fillStrong)
					.frame(maxWidth: 36).frame(height: CGFloat(index + 1) * 6)
					.frame(height: 30, alignment: .bottom)
				Text(label).font(.jost(12, chosen ? 600 : 400)).foregroundStyle(chosen || hover ? Th.ink : Th.ink3)
			}
			.padding(.top, 6).padding(.bottom, 4)
			.frame(maxWidth: .infinity)
			.background(hover ? Th.fill : .clear)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.animation(Th.ease(0.2), value: chosen)
		.accessibilityAddTraits(chosen ? .isSelected : [])
	}
}

// Send and Stop are one button: a blue circle with an arrow, which becomes a red square while a turn runs.
private struct ActButton: View {
	let session: SessionModel
	@State private var hover = false

	var body: some View {
		let running = session.running && session.ready
		let disabled = running
			? session.id == nil || (session.sending && !session.started) || session.stopping
			: !session.ready || session.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
		let color: Color = running ? Th.red : disabled ? Th.fillStrong : Th.blueMark
		Button {
			Task { if running { await session.stop() } else { await session.send() } }
		} label: {
			ZStack {
				Icon(name: "arrow-up", size: 17, weight: 2.4)
					.opacity(running ? 0 : 1).offset(y: running ? -6 : 0)
				RoundedRectangle(cornerRadius: 2.5).frame(width: 12, height: 12)
					.opacity(running ? 1 : 0).scaleEffect(running ? 1 : 0.4)
			}
			.foregroundStyle(disabled && !running ? Th.ink3 : Th.white)
			.frame(width: 34, height: 34)
			.background(RoundedRectangle(cornerRadius: running ? 0 : 17).fill(hover && !disabled ? color.mix(with: Th.black, by: 0.14) : color))
			.opacity(running && disabled ? 0.6 : 1)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.disabled(disabled)
		.onHover { hover = $0 }
		.animation(Th.spring(0.35), value: running)
		.help(running ? "Stop" : "Send")
		.accessibilityLabel(running ? "Stop" : "Send")
	}
}
