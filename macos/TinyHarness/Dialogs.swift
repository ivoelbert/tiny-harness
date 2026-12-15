// The window's dialogs, as the page's <dialog class="sheet"> elements: one at a time over a scrim, cut from paper with
// a heavy red bar across the top. `AppModel.dialog` names the one that is open; MainView draws it.
import SwiftUI

enum Dialog: Equatable {
	// The connected plan, or connecting it (Claude.swift).
	case claude
	// The projects directory, and one project's page inside it (Projects.swift).
	case projects
	case project(String)
	// Creating a project (nil) or one project's settings (Projects.swift).
	case projectEditor(String?)
	// Find: every project and session, a project for a new session, or another project for the open one (Finder.swift).
	case finder(FinderMode)
	// The open session's starting point or settings (Settings.swift).
	case settings
	// MCP connections for the account (nil) or one project (Connections.swift).
	case connections(String?)
	// One schedule with its runs, and the form for a new schedule (Schedules.swift).
	case schedule(String)
	case scheduleEditor
}

// How tall a dialog may be in the window as it is now, so a long one scrolls inside its card instead of running off
// the window. MainView sets it.
extension EnvironmentValues {
	@Entry var dialogRoom: CGFloat = 700
}

enum FinderMode: Equatable { case all, new, change, move }

// The card every dialog sits on. Small dialogs are 420 points wide and the others 600, as on the page. A card is as
// tall as what it holds; a dialog with a long list scrolls the list inside a ScrollView capped with
// `.frame(maxHeight:)` and `.fixedSize(horizontal: false, vertical: true)`, as Find does.
struct DialogCard<Content: View>: View {
	var small = false
	@ViewBuilder let content: () -> Content

	var body: some View {
		content()
			.frame(width: small ? 420 : 600)
			.fixedSize(horizontal: false, vertical: true)
			.background(Th.bg)
			.edge()
			.overlay(alignment: .top) { Th.red.frame(height: 10) }
			.compositingGroup()
			.shadow(color: .black.opacity(0.3), radius: 28, y: 14)
	}
}

// A dialog's lowercase heading and the plain words under it.
struct DialogTitle: View {
	let title: String
	var lede: String?

	var body: some View {
		VStack(alignment: .leading, spacing: 8) {
			Text(title.lowercased()).font(.jost(22, 700)).tracking(-0.66).fixedSize(horizontal: false, vertical: true)
			if let lede {
				Text(lede).font(.jost(14)).lineSpacing(3).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
			}
		}
		.frame(maxWidth: .infinity, alignment: .leading)
	}
}

struct CloseButton: View {
	let action: () -> Void
	var body: some View {
		Button(action: action) {
			Icon(name: "x").foregroundStyle(Th.ink2).frame(width: 32, height: 32).contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.help("Close")
	}
}

// The page's .btn-secondary, .btn-ghost, and .btn-ghost-danger. PrimaryButton is the red one.
struct PlainButton: View {
	enum Kind { case secondary, ghost, danger }
	let title: String
	var kind = Kind.secondary
	var icon: String?
	var busy = false
	let action: () -> Void
	@State private var hover = false
	@Environment(\.isEnabled) private var enabled

	var body: some View {
		Button(action: action) {
			HStack(spacing: 8) {
				if let icon { Icon(name: icon, size: 16) }
				Text(title).font(.jost(14, 600))
				if busy { Spinner(size: 8) }
			}
			.foregroundStyle(kind == .danger ? Th.danger : kind == .ghost && !hover ? Th.ink2 : Th.ink)
			.padding(.horizontal, 14).frame(height: 34)
			.background(hover && enabled ? (kind == .danger ? Th.dangerSoft : Th.fill) : kind == .secondary ? Th.surface : .clear)
			.overlay { if kind == .secondary { Rectangle().strokeBorder(Th.ink, lineWidth: 2) } }
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.opacity(enabled ? 1 : 0.5)
		.onHover { hover = $0 }
	}
}

// The page's text field: a two-point edge on the surface, blue underneath while it has focus.
struct Field: View {
	let placeholder: String
	@Binding var text: String
	var mono = false
	var invalid = false
	@FocusState private var focused: Bool

	var body: some View {
		TextField("", text: $text, prompt: Text(placeholder).foregroundStyle(Th.ink3))
			.textFieldStyle(.plain)
			.font(mono ? .mono(14) : .jost(15))
			.foregroundStyle(Th.ink)
			.autocorrectionDisabled()
			.focused($focused)
			.padding(.horizontal, 12).frame(height: 40)
			.background(Th.surface)
			.overlay(Rectangle().strokeBorder(invalid ? Th.danger : focused ? Th.blueMark : Th.ink, lineWidth: 2))
			.overlay(alignment: .bottom) { if focused && !invalid { Th.blueMark.frame(height: 3).offset(y: 3) } }
	}
}

// A field's name above it, as the page's labels.
struct FieldLabel: View {
	let text: String
	var hint: String?
	var body: some View {
		HStack(alignment: .firstTextBaseline) {
			Text(text).font(.jost(13.5, 600))
			if let hint { Text(hint).font(.jost(13)).foregroundStyle(Th.ink3) }
		}
	}
}

// What went wrong, under the fields it is about.
struct FieldError: View {
	let text: String?
	var body: some View {
		if let text, !text.isEmpty {
			Text(text).font(.jost(13.5)).foregroundStyle(Th.danger).fixedSize(horizontal: false, vertical: true)
		}
	}
}

// A small control on the page's .chip: words and an icon, filled on hover.
struct Chip: View {
	let title: String
	var icon: String?
	var trailing: String?
	var dim = false
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			HStack(spacing: 6) {
				if let icon { Icon(name: icon, size: 15).foregroundStyle(Th.ink3) }
				Text(title).font(.jost(13.5, dim ? 400 : 500)).foregroundStyle(dim ? Th.ink2 : Th.ink).lineLimit(1)
				if let trailing { Icon(name: trailing, size: 14).foregroundStyle(Th.ink3) }
			}
			.padding(.horizontal, 8).frame(height: 30)
			.background(hover ? Th.fill : .clear)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
	}
}

// A row in a list of choices, as in Find and the repository picker: dark when chosen by mouse or keyboard.
struct ChoiceRow<Label: View>: View {
	let selected: Bool
	let action: () -> Void
	@ViewBuilder let label: () -> Label

	var body: some View {
		Button(action: action) {
			HStack(spacing: 10) { label() }
				.padding(.horizontal, 10).frame(minHeight: 38)
				.frame(maxWidth: .infinity, alignment: .leading)
				.foregroundStyle(selected ? Th.bg : Th.ink)
				.background(selected ? Th.ink : .clear)
				.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
	}
}

// The page's .segmented: a few choices side by side in one edge, the chosen one black. Every choice is as wide as the
// widest, so choosing another moves nothing.
struct Segmented<Value: Hashable>: View {
	let options: [(Value, String)]
	let selection: Value
	let choose: (Value) -> Void

	var body: some View {
		EqualWidths {
			ForEach(options.indices, id: \.self) { index in
				let on = options[index].0 == selection
				Button { choose(options[index].0) } label: {
					Text(options[index].1).font(.jost(12.5, 500)).lineLimit(1).fixedSize()
						.foregroundStyle(on ? Th.bg : Th.ink2)
						.padding(.horizontal, 14).frame(maxWidth: .infinity).frame(height: 30)
						.background(on ? Th.ink : .clear)
						.contentShape(Rectangle())
				}
				.buttonStyle(.plain)
				.accessibilityAddTraits(on ? .isSelected : [])
			}
		}
		.edge()
		.animation(Th.ease(0.15), value: selection)
	}
}

// Lays its views side by side, each as wide as the widest of them.
struct EqualWidths: Layout {
	private func cell(_ subviews: Subviews) -> CGSize {
		subviews.map { $0.sizeThatFits(.unspecified) }.reduce(.zero) { CGSize(width: max($0.width, $1.width), height: max($0.height, $1.height)) }
	}

	func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
		let size = cell(subviews)
		return CGSize(width: size.width * CGFloat(subviews.count), height: size.height)
	}

	func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
		let size = cell(subviews)
		for (index, subview) in subviews.enumerated() {
			subview.place(at: CGPoint(x: bounds.minX + CGFloat(index) * size.width, y: bounds.minY), proposal: ProposedViewSize(size))
		}
	}
}

// The page's select: Field's look, a small black triangle, and the Mac's own menu of the choices.
struct Select: View {
	let options: [(String, String)]
	let selection: String
	let choose: (String) -> Void
	@State private var hover = false

	var body: some View {
		Menu {
			Picker("", selection: Binding(get: { selection }, set: choose)) {
				ForEach(options, id: \.0) { Text($0.1).tag($0.0) }
			}
			.pickerStyle(.inline).labelsHidden()
		} label: {
			HStack(spacing: 8) {
				Text(options.first { $0.0 == selection }?.1 ?? "").font(.jost(15)).lineLimit(1).truncationMode(.tail)
				Spacer(minLength: 0)
				Triangle().fill(Th.ink).frame(width: 10, height: 5).rotationEffect(.degrees(180))
			}
			.foregroundStyle(Th.ink)
			.padding(.horizontal, 12).frame(height: 40)
			.background(hover ? Th.fill : Th.surface)
			.edge()
			.contentShape(Rectangle())
		}
		.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
		.onHover { hover = $0 }
	}
}
