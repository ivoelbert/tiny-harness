// What every sheet is made of. A sheet is the system's own: a heading, a grouped form of system controls in the system
// font, and its buttons in the sheet's own bar, which `.toolbar` items with `.confirmationAction`,
// `.cancellationAction`, and `.destructiveAction` fill. On the Mac, Return presses the confirming button and Esc the
// cancelling one without any code here. On the iPhone the bar holds the buttons and the heading opens the form, where
// a long one wraps whole, as it does on the Mac.
// Nothing in a sheet uses the paper styles of Design/Controls.swift.
#if os(macOS)
import AppKit
#else
import UIKit
#endif
import SwiftUI

// The sheet over the window, one at a time (Sheet in Core/AppModel.swift).
struct SheetView: View {
	let sheet: Sheet
	// A sheet opened from a page is still a sheet, with its own way out.
	var body: some View { SheetStack { SheetContent(sheet: sheet) }.environment(\.isPage, false) }
}

// The same content as a page of Settings.
struct SettingsPage: View {
	let sheet: Sheet
	var body: some View { SheetContent(sheet: sheet).environment(\.isPage, true) }
}

private struct SheetContent: View {
	@Environment(AppModel.self) private var app
	let sheet: Sheet

	var body: some View {
		Group {
			switch sheet {
			case .plans: PlansSheet()
			case .plan(let plan): PlanSheet(plan: plan)
			case .preferences: PreferencesSheet()
			case .settings: SessionSettingsSheet(session: app.current)
			case .mac: MacSheet(session: app.current)
			case .preview: PreviewSheet(session: app.current)
			case .connections(let project, let service): ConnectionsSheet(projectId: project, token: service)
			case .channels(let project, let team): ChannelsSheet(model: ProjectChannels(app: app, project: project), team: team)
			case .secrets(let project, let adding): SecretsSheet(projectId: project, adding: adding)
			case .tools(let project): ToolsSheet(projectId: project)
			case .billing: BillingSheet()
			case .invitations: InvitationsSheet()
			case .projectEditor(let id): ProjectEditorSheet(projectId: id)
			case .people(let id): PeopleSheet(projectId: id)
			case .join(let invitation): JoinSheet(invitation: invitation)
			case .schedule(let id): ScheduleSheet(id: id)
			case .scheduleEditor: ScheduleEditorSheet()
			case .renameArtifact(let id): RenameArtifactSheet(id: id)
			}
		}
	}
}

// What a sheet is shown in. The Mac's sheet has its bar already. The iPhone's gets one from a navigation stack of its
// own, so every sheet, also one opened over another, is wrapped in this.
struct SheetStack<Content: View>: View {
	@ViewBuilder let content: () -> Content

	var body: some View {
		#if os(macOS)
		content()
		#else
		NavigationStack { content().leadsToPages() }
		#endif
	}
}

extension EnvironmentValues {
	// Whether a sheet's content is a page of something else: the Mac's Settings window, or an iPhone's sheet it was
	// pushed in. A page is left by going elsewhere, so it leaves out the sheet's bar.
	@Entry var isPage = false
}

extension View {
	// Lets the rows of a stack go to pages with `NavigationLink(value:)` and a Sheet, so nothing in Settings opens a
	// sheet over a sheet.
	func leadsToPages() -> some View {
		navigationDestination(for: Sheet.self) { SettingsPage(sheet: $0) }
	}

	// The buttons of a sheet that can also be a page, which has none. What a page still needs is in its PageActions.
	func sheetBar<Bar: ToolbarContent>(@ToolbarContentBuilder _ bar: () -> Bar) -> some View {
		modifier(SheetBar(bar: bar()))
	}
}

private struct SheetBar<Bar: ToolbarContent>: ViewModifier {
	@Environment(\.isPage) private var isPage
	let bar: Bar
	func body(content: Content) -> some View {
		if isPage { content } else { content.toolbar { bar } }
	}
}

// What an iPhone's page can do besides going back, at the end of its form. As a sheet, the same content has these in
// its bar. The Mac's pages have none.
struct PageActions<Content: View>: View {
	@Environment(\.isPage) private var isPage
	@ViewBuilder let content: () -> Content

	var body: some View {
		if isPage { Section { content() } }
	}
}

struct SheetPage<Content: View>: View {
	@Environment(\.dismiss) private var dismiss
	@Environment(\.isPage) private var isPage
	let title: String
	var lede: String?
	var width: CGFloat = 460
	@ViewBuilder let content: () -> Content

	#if os(macOS)
	@State private var scrolled = false

	// A sheet is as tall as what it holds, up to the room its window has. Past that the form scrolls, and the heading
	// and the buttons stay in view.
	private var room: CGFloat {
		let window = NSApp.windows.first { $0.identifier?.rawValue == "main" }?.frame.height ?? 700
		return max(220, window - 230)
	}

	var body: some View {
		if isPage { page } else { sheet }
	}

	// The window has the page's name, and keeps its size from page to page.
	private var page: some View {
		Form {
			if let lede {
				Section {} header: { Text(lede).font(.body).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
			}
			content()
		}
		.formStyle(.grouped)
		.navigationTitle(title)
		// The toolbar's background ends in a line, which only makes sense over words that have scrolled under it.
		.onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y + $0.contentInsets.top > 1 } action: { scrolled = $1 }
		.toolbarBackgroundVisibility(scrolled ? .visible : .hidden, for: .windowToolbar)
	}

	private var sheet: some View {
		VStack(alignment: .leading, spacing: 0) {
			VStack(alignment: .leading, spacing: 4) {
				Text(title).font(.title2.weight(.semibold)).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
				if let lede { Text(lede).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
			}
			.padding(.horizontal, 20).padding(.top, 20).padding(.bottom, 2)
			Form { content() }
				.formStyle(.grouped)
				.scrollBounceBehavior(.basedOnSize)
				.frame(maxHeight: room)
		}
		.frame(width: width)
		.fixedSize(horizontal: false, vertical: true)
		// Esc closes every sheet, also one whose only button is Done.
		.background { Button("Close") { dismiss() }.keyboardShortcut(.cancelAction).hidden().accessibilityHidden(true) }
	}
	#else
	// The form fills the sheet, and its first words are the sheet's heading and what the sheet is for. The bar keeps
	// the name for VoiceOver and shows only the buttons: a name set between two buttons is cut short. A row of a form
	// is one button to a touch unless its buttons are borderless, so here they all are.
	var body: some View {
		Form {
			Section {
				VStack(alignment: .leading, spacing: 6) {
					Text(title).font(.title2.weight(.bold)).accessibilityAddTraits(.isHeader)
					if let lede { Text(lede).font(.subheadline).foregroundStyle(.secondary) }
				}
				.fixedSize(horizontal: false, vertical: true)
				.listRowBackground(Color.clear)
				.listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
			}
			content()
		}
		.buttonStyle(.borderless)
		// A switch that is on is the person's blue, as on the Mac, where the accent color already makes it so.
		.tint(Color.accentColor)
		.contentMargins(.top, 4, for: .scrollContent)
		.navigationTitle(title)
		.navigationBarTitleDisplayMode(.inline)
		.toolbar(removing: .title)
	}
	#endif
}

// A field of a sheet's form. The Mac's form sets a field's name before it. The iPhone's shows the name only while the
// field is empty, so there the row says it, and what is typed sits at the row's far end as a value does.
struct SheetField: View {
	let title: String
	@Binding var text: String
	var prompt: String?
	// The field takes the keyboard when this is set, as `.focused` would on the field itself.
	var focus: FocusState<Bool>.Binding?

	init(_ title: String, text: Binding<String>, prompt: String? = nil, focus: FocusState<Bool>.Binding? = nil) {
		self.title = title
		_text = text
		self.prompt = prompt
		self.focus = focus
	}

	var body: some View {
		#if os(macOS)
		field
		#else
		LabeledContent(title) { field.multilineTextAlignment(.trailing) }
		#endif
	}

	@ViewBuilder private var field: some View {
		// The iPhone would repeat a field's name inside it as its hint, beside the name the row already shows.
		let field = TextField(Th.phone ? "" : title, text: $text, prompt: prompt.map { Text($0) })
		if let focus { field.focused(focus) } else { field }
	}
}

// An email address to add to a list, with the button that adds it. A form's own field shows its name as a label and
// leaves the place to type unmarked, so on the Mac this one has the system's border. On the iPhone the card around the
// row is the field, as it is everywhere there.
struct SheetEmail: View {
	@Binding var email: String
	// What the button says, such as Invite.
	let action: String
	let busy: Bool
	let add: () -> Void
	@FocusState private var typing: Bool

	private var ready: Bool { !busy && !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

	var body: some View {
		#if os(macOS)
		row
			// The keyboard starts in the field and returns to it for the next address.
			.onAppear { typing = true }
			.onChange(of: busy) { if !busy { typing = true } }
		#else
		row
		#endif
	}

	private var row: some View {
		HStack(spacing: 8) {
			field
				.typedExactly()
				.textContentType(.emailAddress)
				.focused($typing)
				.onSubmit { if ready { add() } }
			Button { if ready { add() } } label: { BusyLabel(title: action, busy: busy) }
				.buttonStyle(.bordered)
				.disabled(!ready)
				.fixedSize()
		}
	}

	private var field: some View {
		let field = TextField("Email address", text: $email, prompt: Text(verbatim: "name@example.com")).labelsHidden()
		#if os(macOS)
		return field.textFieldStyle(.roundedBorder)
		#else
		return field.keyboardType(.emailAddress).submitLabel(.done)
		#endif
	}
}

extension View {
	// The desktop needs the same room while the Mac starts as once it is ready.
	func desktopFrame() -> some View {
		#if os(macOS)
		let window = NSApp.windows.first { $0.identifier?.rawValue == "main" }?.frame.size ?? CGSize(width: 1000, height: 700)
		return frame(width: min(1200, window.width - 80), height: min(800, window.height - 160))
		#else
		frame(maxWidth: .infinity, maxHeight: .infinity).navigationBarTitleDisplayMode(.inline)
		#endif
	}

	// For a field that holds a name a machine reads, such as a branch or an address: nothing corrects it, and the
	// iPhone's keyboard does not capitalize it.
	func typedExactly() -> some View {
		#if os(macOS)
		autocorrectionDisabled()
		#else
		autocorrectionDisabled().textInputAutocapitalization(.never)
		#endif
	}
}

extension ToolbarItemPlacement {
	// Where a sheet's third button goes, such as Delete or Archive: beside the other two on the Mac, and in the bar at
	// the foot of an iPhone's sheet, whose top bar has room for two buttons and the sheet's name.
	static var sheetAside: ToolbarItemPlacement {
		#if os(macOS)
		.destructiveAction
		#else
		.bottomBar
		#endif
	}
}

// What went wrong in a sheet, in the form, next to what it is about.
struct SheetError: View {
	let text: String?
	var body: some View {
		if let text {
			Label(text, systemImage: "exclamationmark.triangle.fill")
				.foregroundStyle(.red)
				.fixedSize(horizontal: false, vertical: true)
				.accessibilityIdentifier("sheet-error")
		}
	}
}

// A quiet line under a section: what a choice means, or what happens next.
struct SheetNote: View {
	let text: String
	var symbol: String?
	var body: some View {
		Group {
			if let symbol { Label(text, systemImage: symbol) } else { Text(text) }
		}
		.font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
	}
}

struct SheetProgress: View {
	let title: String
	@State private var slow = false

	var body: some View {
		ProgressView(title).controlSize(.small).frame(maxWidth: .infinity).opacity(slow ? 1 : 0)
			.listRowBackground(Color.clear)
			.task {
				try? await Task.sleep(for: .milliseconds(250))
				if !Task.isCancelled { slow = true }
			}
	}
}

// A button of a sheet's bar that shows it is waiting on the network, without changing its size.
struct BusyLabel: View {
	let title: String
	let busy: Bool
	var body: some View {
		Text(title).opacity(busy ? 0 : 1).overlay { if busy { ProgressView().controlSize(.small) } }
	}
}
