// Every control drawn on paper goes through this file, so each one answers the pointer, the press, the keyboard, and
// being disabled the same way. A view never writes `.buttonStyle(.plain)` with its own `onHover`: it picks a style
// here, or adds one here when none fits. Controls in the window's own chrome (toolbar, sidebar, sheets, menus) are the
// system's and take no style at all. macos/AGENTS.md has the rules. On the iPhone a control has no pointer over it, so
// the press is what it answers.
import SwiftUI

// What a control's look may depend on.
struct ControlState {
	var hover = false
	var pressed = false
	var enabled = true
	// The control's menu or popover is open, or it is the chosen one of a set.
	var active = false

	// A disabled control answers nothing.
	var lit: Bool { enabled && (hover || active) }
	var down: Bool { enabled && pressed }
}

// The one button style. It tracks the pointer and the press, and hands both to the closure that draws the control.
// The named styles below are all made of it.
struct ControlStyle<Body: View>: ButtonStyle {
	var active = false
	@ViewBuilder let draw: (ButtonStyleConfiguration.Label, ControlState) -> Body

	func makeBody(configuration: Configuration) -> some View {
		Tracked(configuration: configuration, active: active, draw: draw)
	}

	private struct Tracked: View {
		let configuration: ButtonStyleConfiguration
		let active: Bool
		let draw: (ButtonStyleConfiguration.Label, ControlState) -> Body
		@State private var hover = false
		@Environment(\.isEnabled) private var enabled

		var body: some View {
			let state = ControlState(hover: hover, pressed: configuration.isPressed, enabled: enabled, active: active)
			draw(configuration.label, state)
				.contentShape(Rectangle())
				.onHover { hover = $0 }
				// A press shows at once and lets go softly. Hover eases both ways.
				.animation(configuration.isPressed ? nil : Th.ease(0.12), value: configuration.isPressed)
				.animation(Th.ease(0.12), value: hover)
				.animation(Th.ease(0.15), value: active)
		}
	}
}

// ---- Buttons with words ----

// The kinds of button the page has (.btn-* in public/style.css). A view has one `act`: the red means "this acts".
enum ButtonKind { case act, plain, quiet, quietDanger, danger }

struct PaperButtonStyle: ButtonStyle {
	let kind: ButtonKind
	var height: CGFloat = 34
	var busy = false

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			HStack(spacing: 8) {
				label
				if busy { Spinner(size: 9) }
			}
			.font(.ui(height < 32 ? 12 : 13, .medium))
			.lineLimit(1)
			.foregroundStyle(foreground(state))
			.padding(.horizontal, height < 32 ? 10 : 14)
			.frame(height: height)
			.background(background(state), in: corner)
			.overlay { if kind == .plain { corner.strokeBorder(Th.fillStrong, lineWidth: 1) } }
			.opacity(state.enabled ? 1 : 0.45)
			.focusShape(corner)
		}
		.makeBody(configuration: configuration)
	}

	private var corner: RoundedRectangle { RoundedRectangle(cornerRadius: Th.control, style: .continuous) }

	private func foreground(_ state: ControlState) -> Color {
		switch kind {
		case .act, .danger: Th.white
		case .plain: Th.ink
		case .quiet: state.lit || state.down ? Th.ink : Th.ink2
		case .quietDanger: Th.danger
		}
	}

	private func background(_ state: ControlState) -> Color {
		switch kind {
		case .act: state.down ? Th.red.mix(with: Th.black, by: 0.26) : state.lit ? Th.red.mix(with: Th.black, by: 0.14) : Th.red
		case .danger: state.down ? Th.danger.mix(with: Th.black, by: 0.26) : state.lit ? Th.danger.mix(with: Th.black, by: 0.14) : Th.danger
		case .plain: state.down ? Th.fillStrong : state.lit ? Th.fill : Th.surface
		case .quiet: state.down ? Th.fillStrong : state.lit ? Th.fill : .clear
		case .quietDanger: state.down ? Th.danger.opacity(0.2) : state.lit ? Th.dangerSoft : .clear
		}
	}
}

extension ButtonStyle where Self == PaperButtonStyle {
	static func paper(_ kind: ButtonKind, height: CGFloat = 34, busy: Bool = false) -> PaperButtonStyle { PaperButtonStyle(kind: kind, height: height, busy: busy) }
}

// ---- A button that is only a mark ----

// A square that lights on hover (.icon-btn). Give the button an accessibility label and `.help`.
struct MarkButtonStyle: ButtonStyle {
	var size = Th.chip
	var active = false

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle(active: active) { label, state in
			label
				.foregroundStyle(state.lit || state.down ? Th.ink : Th.ink2)
				.frame(width: size, height: size)
				.background(state.down ? Th.fillStrong : state.lit ? Th.fill : .clear, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
				.opacity(state.enabled ? 1 : 0.4)
				.focusShape(RoundedRectangle(cornerRadius: Th.control, style: .continuous))
		}
		.makeBody(configuration: configuration)
	}
}

extension ButtonStyle where Self == MarkButtonStyle {
	static var mark: MarkButtonStyle { MarkButtonStyle() }
	static func mark(size: CGFloat = Th.chip, active: Bool = false) -> MarkButtonStyle { MarkButtonStyle(size: size, active: active) }
}

// ---- A chip: a mark and a word that opens a menu, as under the composer ----

struct ChipStyle: ButtonStyle {
	var active = false
	var tone = Th.ink

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle(active: active) { label, state in
			label
				.font(.ui(12.5, .medium))
				.lineLimit(1)
				.foregroundStyle(tone)
				.padding(.horizontal, 8)
				.frame(height: Th.chip)
				.background(state.down ? Th.fillStrong : state.lit ? Th.fill : .clear, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
				.opacity(state.enabled ? 1 : 0.45)
				.focusShape(RoundedRectangle(cornerRadius: Th.control, style: .continuous))
		}
		.makeBody(configuration: configuration)
	}
}

extension ButtonStyle where Self == ChipStyle {
	static var chip: ChipStyle { ChipStyle() }
	static func chip(active: Bool = false, tone: Color = Th.ink) -> ChipStyle { ChipStyle(active: active, tone: tone) }
}

// ---- A row that acts: a step of a card, a thread, a run, a project ----

// The whole row is the button. It fills on hover and darkens while pressed. `inset` is for rows that already sit on a
// filled block, where the hover has to be one tone stronger to show.
// `corner` is for a row that stands free on its paper.
struct RowStyle: ButtonStyle {
	var inset = false
	var active = false
	var corner: CGFloat = 0

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle(active: active) { label, state in
			label
				.frame(maxWidth: .infinity, alignment: .leading)
				.environment(\.rowLit, state.lit || state.down)
				.background(state.down ? Th.fillStrong : state.lit ? (inset ? Th.fillStrong.opacity(0.6) : Th.fill) : .clear, in: RoundedRectangle(cornerRadius: corner, style: .continuous))
				.opacity(state.enabled ? 1 : 0.5)
				.focusShape(RoundedRectangle(cornerRadius: corner, style: .continuous))
		}
		.makeBody(configuration: configuration)
	}
}

extension ButtonStyle where Self == RowStyle {
	static var row: RowStyle { RowStyle() }
	static func row(inset: Bool = false, active: Bool = false, corner: CGFloat = 0) -> RowStyle { RowStyle(inset: inset, active: active, corner: corner) }
}

extension EnvironmentValues {
	// Whether the row a mark stands in is filled, so a mark with a quiet ground of its own still shows on it.
	@Entry var rowLit = false
}

// ---- Something on a card that opens it, and keeps its look ----

struct StillStyle: ButtonStyle {
	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			label.opacity(state.down ? 0.6 : 1).focusShape(RoundedRectangle(cornerRadius: Th.control, style: .continuous))
		}
		.makeBody(configuration: configuration)
	}
}

extension ButtonStyle where Self == StillStyle {
	static var still: StillStyle { StillStyle() }
}

// ---- A step of a workflow's map ----

// `ring` says where a run is, and is a hairline without one.
extension View {
	func stepBox(_ fill: Color = Th.surface, ring: Color? = nil) -> some View {
		background(fill, in: RoundedRectangle(cornerRadius: Th.card, style: .continuous))
			.overlay(RoundedRectangle(cornerRadius: Th.card, style: .continuous).strokeBorder(ring ?? Th.line, lineWidth: ring == nil ? 1 : 2).allowsHitTesting(false))
	}
}

// ---- A project's emblem or icon that opens its settings ----

struct EmblemStyle: ButtonStyle {
	let size: CGFloat
	// A picture covers the ground, so its edge answers instead.
	var covered = false

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			label
				.background(state.lit || state.down ? Th.fillStrong : Th.fill, in: EmblemMark.corner(size))
				.overlay { if covered, state.lit || state.down { EmblemMark.corner(size).strokeBorder(Th.ink3) } }
				.focusShape(EmblemMark.corner(size))
		}
		.makeBody(configuration: configuration)
	}
}

// ---- A row of a paper menu ----

// A menu here is the Mac's own rounded popover with paper inside (`paperMenu`). Its rows answer the pointer with the
// quiet fill, as every other row on paper does. The page's rows turn black, which suits its square menu with a hard
// edge; a black block inside a rounded popover fights the popover's shape.
struct MenuRowStyle: ButtonStyle {
	var danger = false
	// Set in a list that the arrow keys and the pointer move in together, so only one row is ever lit.
	var lit: Bool?

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			label
				.font(.ui(13))
				.foregroundStyle(state.enabled ? (danger ? Th.danger : Th.ink) : Th.ink3)
				.padding(.horizontal, 10).padding(.vertical, 6)
				.frame(maxWidth: .infinity, minHeight: Th.row, alignment: .leading)
				.background(state.down ? (danger ? Th.danger.opacity(0.2) : Th.fillStrong) : lit ?? state.lit ? (danger ? Th.dangerSoft : Th.fill) : .clear, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
		}
		.makeBody(configuration: configuration)
	}
}

extension ButtonStyle where Self == MenuRowStyle {
	static var menuRow: MenuRowStyle { MenuRowStyle() }
	static func menuRow(lit: Bool?) -> MenuRowStyle { MenuRowStyle(lit: lit) }
	static func menuRow(danger: Bool) -> MenuRowStyle { MenuRowStyle(danger: danger) }
}

// ---- A link in the harness's own words ----

struct LinkStyle: ButtonStyle {
	var tone = Th.blueMark

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			label
				.foregroundStyle(state.enabled ? tone : Th.ink3)
				.underline(state.lit || state.down)
				.opacity(state.down ? 0.6 : 1)
		}
		.makeBody(configuration: configuration)
		.pointingHand()
	}
}

extension ButtonStyle where Self == LinkStyle {
	// Not `.link`, which is the system's own, for a link in a sheet.
	static var paperLink: LinkStyle { LinkStyle() }
}

// ---- A picture that opens ----

struct ImagePreviewStyle: ButtonStyle {
	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			label.opacity(!state.enabled ? 0.4 : state.down ? 0.65 : state.lit ? 0.85 : 1)
		}
		.makeBody(configuration: configuration)
	}
}

// ---- A round button that floats over the content ----

// `solid` is the small dark one on a picture, which has to show on anything. The other, which goes to the newest
// output, is the paper's own, lifted by a soft shadow.
struct FloatingStyle: ButtonStyle {
	var diameter: CGFloat = 32
	var target: CGFloat? = nil
	var visible = true
	var solid = false

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			label
				.foregroundStyle(solid ? Th.bg : Th.ink)
				.frame(width: diameter, height: diameter)
				.background {
					if solid { Circle().fill(state.down ? Th.ink2 : Th.ink) }
					else {
						Circle().fill(state.down ? Th.fillStrong : state.lit ? Th.fill : Th.surface)
							.overlay(Circle().strokeBorder(Th.line, lineWidth: 1))
							.shadow(color: .black.opacity(0.14), radius: 8, y: 3)
					}
				}
				.opacity(visible ? 1 : 0)
				.frame(minWidth: target, minHeight: target)
				.contentShape(Circle())
				.focusShape(Circle())
		}
		.makeBody(configuration: configuration)
	}
}

extension ButtonStyle where Self == FloatingStyle {
	static var floating: FloatingStyle { FloatingStyle() }
}

// ---- A switch on paper ----

// A circle that slides along a track, which is the person's blue when it is on.
struct SwitchMark: View {
	let on: Bool
	var body: some View {
		ZStack(alignment: on ? .trailing : .leading) {
			Capsule().fill(on ? Th.blueMark : Th.fillStrong)
			Circle().fill(Th.white).frame(width: 14, height: 14).padding(2)
		}
		.frame(width: 30, height: 18)
		.animation(Th.spring(0.25), value: on)
		.accessibilityHidden(true)
	}
}

// A toggle on paper: the switch, then what it turns on. As a row of a menu it is as wide as the menu, with what it
// turns on first and the switch at the far edge, and a click anywhere on the row turns it.
struct PaperSwitchStyle: ToggleStyle {
	var row = false

	func makeBody(configuration: Configuration) -> some View {
		Button { configuration.isOn.toggle() } label: {
			HStack(spacing: 10) {
				if !row { SwitchMark(on: configuration.isOn) }
				configuration.label
				if row {
					Spacer(minLength: 0)
					SwitchMark(on: configuration.isOn)
				}
			}
		}
		.buttonStyle(ControlStyle { label, state in
			label
				.font(.ui(row ? 13 : 12.5))
				.padding(.horizontal, row ? 10 : 8).frame(maxWidth: row ? .infinity : nil, minHeight: row ? Th.row : Th.chip)
				.background(state.down ? Th.fillStrong : state.lit ? Th.fill : .clear, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
				.opacity(state.enabled ? 1 : 0.5)
		})
		.accessibilityAddTraits(.isToggle)
		.accessibilityValue(configuration.isOn ? "On" : "Off")
	}
}

extension ToggleStyle where Self == PaperSwitchStyle {
	static var paper: PaperSwitchStyle { PaperSwitchStyle() }
	static func paper(row: Bool) -> PaperSwitchStyle { PaperSwitchStyle(row: row) }
}

// ---- Small pieces on paper ----

// A heading over a list.
struct SectionLabel: View {
	let text: String
	var body: some View {
		Text(text.sentence).font(.ui(11.5, .semibold)).foregroundStyle(Th.ink3).accessibilityAddTraits(.isHeader)
	}
}

// What went wrong, where it went wrong: a red square and the words.
struct Problem: View {
	let text: String
	var body: some View {
		HStack(alignment: .top, spacing: 10) {
			Mark(.failed, size: 16).padding(.top, 1)
			Text(text).font(.ui(13)).foregroundStyle(Th.ink).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
			Spacer(minLength: 0)
		}
		.padding(.vertical, 12).padding(.horizontal, 14)
		.background(Th.dangerSoft, in: RoundedRectangle(cornerRadius: Th.card, style: .continuous))
	}
}

// Copies text, and says so on the button for a moment.
struct CopyButton: View {
	let text: String
	var label = "Copy"
	@State private var copied = false

	var body: some View {
		Button {
			Clipboard.copy(text)
			copied = true
			Task {
				try? await Task.sleep(for: .seconds(1.6))
				copied = false
			}
		} label: {
			HStack(spacing: 6) {
				Icon(name: copied ? "check" : "copy", size: 13)
				// Both words take the wider one's room, so the button never changes size.
				ZStack(alignment: .leading) {
					Text(label).opacity(copied ? 0 : 1)
					Text("Copied").opacity(copied ? 1 : 0)
				}
			}
		}
		.buttonStyle(.paper(.quiet, height: 26))
		.accessibilityLabel(copied ? "Copied" : label)
	}
}

// The system's own scroll view around a piece of SwiftUI, for the one thing SwiftUI cannot do: move what is on show by
// an exact distance. `ScrollPosition.scrollTo(y:)` counts from under the bar the first time and from somewhere else
// when the content is next drawn. Put `ScrollReach.Inside(reach:)` behind the scroll view's content.
@MainActor
final class ScrollReach {
	nonisolated init() {}

	#if os(macOS)
	fileprivate weak var inside: NSView?

	func scroll(by distance: CGFloat) {
		guard let scroll = inside?.enclosingScrollView else { return }
		let clip = scroll.contentView
		let down: CGFloat = scroll.documentView?.isFlipped == false ? -1 : 1
		clip.scroll(to: CGPoint(x: clip.bounds.origin.x, y: clip.bounds.origin.y + down * distance))
		scroll.reflectScrolledClipView(clip)
	}

	struct Inside: NSViewRepresentable {
		let reach: ScrollReach
		func makeNSView(context: Context) -> NSView {
			let view = NSView()
			reach.inside = view
			return view
		}
		func updateNSView(_ view: NSView, context: Context) {}
	}
	#else
	fileprivate weak var inside: UIView?

	func scroll(by distance: CGFloat) {
		var view = inside?.superview
		while let above = view, !(above is UIScrollView) { view = above.superview }
		guard let scroll = view as? UIScrollView else { return }
		scroll.setContentOffset(CGPoint(x: scroll.contentOffset.x, y: scroll.contentOffset.y + distance), animated: false)
	}

	struct Inside: UIViewRepresentable {
		let reach: ScrollReach
		func makeUIView(context: Context) -> UIView {
			let view = UIView()
			view.isUserInteractionEnabled = false
			reach.inside = view
			return view
		}
		func updateUIView(_ view: UIView, context: Context) {}
	}
	#endif
}

// A menu's label is not a button a style can draw, so the one in the sidebar's foot answers the pointer through this:
// the system's own quiet fill, as a toolbar button has. It is for the window's chrome only. On paper, use a style.
struct ChromeHover: ViewModifier {
	@State private var hover = false
	@Environment(\.isEnabled) private var enabled

	func body(content: Content) -> some View {
		content
			.background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.primary.opacity(hover && enabled ? 0.07 : 0)))
			.contentShape(Rectangle())
			.onHover { hover = $0 }
			.animation(.easeOut(duration: 0.12), value: hover)
	}
}

extension View {
	// A link is the one control the Mac gives a pointing hand.
	func pointingHand() -> some View {
		#if os(macOS)
		pointerStyle(.link)
		#else
		self
		#endif
	}

	// The shape of the keyboard's focus ring around a control that is not a rectangle. Only the Mac draws one.
	func focusShape(_ shape: some Shape) -> some View {
		#if os(macOS)
		contentShape(.focusEffect, shape)
		#else
		self
		#endif
	}

	// Dragging the conversation puts the iPhone's keyboard away.
	func dismissingKeyboard() -> some View {
		#if os(macOS)
		self
		#else
		scrollDismissesKeyboard(.interactively)
		#endif
	}

	// For a place whose top stays put: the bar above it draws no band of its own, so the paper runs to the top.
	func barless() -> some View {
		#if os(macOS)
		toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
		#else
		toolbarBackgroundVisibility(.hidden, for: .navigationBar)
		#endif
	}

	// For a place whose words scroll under the bar. The iPhone's bar is glass, and the words behind the session's name
	// would show through it, so there the bar is paper and the words are cut at its edge. The Mac's toolbar cuts them
	// already (`scrollEdgeEffectStyle(.hard)`).
	func paperBar() -> some View {
		#if os(macOS)
		self
		#else
		toolbarBackground(Th.bg, for: .navigationBar).toolbarBackgroundVisibility(.visible, for: .navigationBar)
		#endif
	}

	// A link among a sheet's system controls. The iPhone has no link style, and its borderless button is one.
	func sheetLink() -> some View {
		#if os(macOS)
		buttonStyle(.link)
		#else
		buttonStyle(.borderless)
		#endif
	}

	// The paper every place in the window's detail column sits on.
	// A place whose top is a scroll view lets its content pass under the toolbar, which the system then softens. One
	// whose top stays put (the calendar's bar, sign-in) hides the toolbar's own band instead, with `.barless()`.
	func onPaper() -> some View {
		frame(maxWidth: .infinity, maxHeight: .infinity).background(Th.bg).foregroundStyle(Th.ink)
	}

	// A paper menu inside the system's own popover, which places it and closes it on Esc or a click anywhere else. On
	// the iPhone it stays a popover that points at its chip, and does not become a sheet.
	func paperMenu(width: CGFloat = 288) -> some View {
		padding(8).frame(width: width).foregroundStyle(Th.ink).presentationBackground(Th.surface).presentationCompactAdaptation(.popover)
	}
}

extension String {
	// The first letter as a capital, and the rest as it was written.
	var sentence: String { prefix(1).uppercased() + dropFirst() }
}
