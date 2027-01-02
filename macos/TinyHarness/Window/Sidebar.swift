// The sidebar: the Mac's own source list. Its rows, selection, keyboard, search field, and menus are the system's;
// the only marks of ours in it are the one a session's row starts with and the person's avatar.
import SwiftUI

// What a row of the sidebar stands for, which is also what the list's selection holds.
enum SideItem: Hashable {
	// The session being written, which has no row of its own until its first message is sent.
	case newSession
	case projects, schedules, workflows, artifacts
	case project(String)
	case session(String)
}

struct Sidebar: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	// What is typed in Find. While it holds words, the list shows what they match in place of the sessions.
	@State private var query = ""
	@State private var archiveExpanded = false
	// The rows on screen, which say what is unread out of sight.
	@State private var sight = Sight()
	// The sessions listed when the pointer came into the list. One that starts by itself waits until it leaves, so no
	// row slides from under it.
	@State private var known: Set<String>?
	@FocusState private var inList: Bool

	// The list's selection is where the window is. Choosing a row goes there.
	private var selection: Binding<SideItem?> {
		Binding {
			switch app.place {
			// A project's page is a new session in it, and is found under Projects.
			case .session: app.current.id.map(SideItem.session) ?? app.projectShown.map { query.isEmpty ? .projects : .project($0.id) } ?? .newSession
			case .schedules: .schedules
			case .workflows, .workflow: .workflows
			case .artifacts, .artifact: .artifacts
			case .projects: .projects
			}
		} set: { item in
			switch item {
			case .session(let id):
				guard app.shown != id else { return }
				releaseAfterClick()
				app.open(id)
			case .newSession:
				// The second click of a double click stays on the project's page that the first one opened.
				guard !writingNew, NSApp.currentEvent?.repeatsClick != true else { return }
				releaseAfterClick()
				// A project's page is already a new session in it, so from there the row leads to one without a project.
				app.fresh(app.projectShown == nil ? app.projectHere : nil, carry: false)
			case .schedules: if app.place != .schedules { app.showSchedules() }
			case .workflows: if app.place != .workflows { app.show(.workflows) }
			case .artifacts: if app.place != .artifacts { app.show(.artifacts) }
			case .projects: if app.place != .projects { app.show(.projects) }
			case .project(let id): app.showProject(id)
			case nil: break
			}
		}
	}

	// A project's page is found under Projects, so New Session still leads somewhere from it.
	private var writingNew: Bool { app.place == .session && app.current.id == nil && app.projectShown == nil }

	// Release the list for the incoming composer while the click is still the current event.
	// By MainWindow's onChange it can already be a mouse exit. Arrows keep focus here.
	private func releaseAfterClick() {
		guard let event = NSApp.currentEvent, event.type == .leftMouseDown || event.type == .leftMouseUp else { return }
		event.window?.makeFirstResponder(nil)
	}

	var body: some View {
		List(selection: selection) {
			if query.trimmingCharacters(in: .whitespaces).isEmpty { places } else { results }
		}
		.onHover { known = $0 ? Set(app.sessions.map(\.id)) : nil }
		// The pointer can leave unseen while another app is in front.
		.onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in known = nil }
		.modifier(UnreadJumps(sight: $sight))
		.contextMenu(forSelectionType: SideItem.self) { items in
			if case .session(let id) = items.first, let row = app.sessions.first(where: { $0.id == id }) { SessionActions(app: app, row: row) }
			if case .project(let id) = items.first { Button("New Session") { shell.newSession(app, in: id) } }
		} primaryAction: { items in
			// Return, or a double click, on a session or New Session goes on to write in it.
			switch items.first {
			case .session, .newSession: shell.writing += 1
			default: break
			}
		}
		.focused($inList)
		.accessibilityIdentifier("sidebar")
		// Bars, so the list ends at each with the system's edge and no row shows through the field or the account.
		.safeAreaBar(edge: .top, spacing: 0) {
			FindField(text: $query, focus: shell.finding, submit: go, down: walk)
				.padding(.horizontal, 10).padding(.bottom, 6)
		}
		.safeAreaBar(edge: .bottom, spacing: 0) { SidebarFoot() }
		.scrollEdgeEffectStyle(.soft, for: .vertical)
		// The list has no ground of its own, so it, the field, and the account are one sheet of the sidebar's material.
		.scrollContentBackground(.hidden)
	}

	private var firstMatch: SideItem? {
		let found = app.find(query)
		return found.projects.first.map { .project($0.id) } ?? found.sessions.first.map { .session($0.id) }
	}

	// Return in Find goes to the first match, and on to write if it is a session. The list of sessions comes back.
	private func go() -> Bool {
		guard let item = firstMatch else { return false }
		selection.wrappedValue = item
		query = ""
		if case .session = item { shell.writing += 1 }
		return true
	}

	// The down arrow in Find steps into the matches, where the arrows go on through them.
	private func walk() {
		guard let item = firstMatch else { return }
		selection.wrappedValue = item
		inList = true
	}

	@ViewBuilder private var places: some View {
		let waiting = app.schedules.waitingCount
		Section {
			writingRow(.newSession, open: writingNew) { Label("New Session", systemImage: "square.and.pencil") }
				.help("New session (⌘N)")
			// The list says nothing of a click on the row it has already chosen, so the way back from a project is a tap.
			Label("Projects", systemImage: "folder")
				.frame(maxWidth: .infinity, alignment: .leading)
				.contentShape(Rectangle().inset(by: -8))
				.simultaneousGesture(TapGesture().onEnded { app.show(.projects) }, isEnabled: app.projectShown != nil)
				.tag(SideItem.projects)
			// The count is of the schedules the agent proposed that wait for an answer.
			Label("Schedules", systemImage: "calendar")
				.badge(waiting)
				.help(waiting == 0 ? "Schedules" : waiting == 1 ? "1 proposed schedule waits for you" : "\(waiting) proposed schedules wait for you")
				.tag(SideItem.schedules)
			// The count is of proposals, questions, and runs that stopped. A page of one leads back as a project's does.
			let needs = app.workflows.needs.count
			Label("Workflows", systemImage: Workflows.symbol)
				.frame(maxWidth: .infinity, alignment: .leading)
				.contentShape(Rectangle().inset(by: -8))
				.simultaneousGesture(TapGesture().onEnded { app.show(.workflows) }, isEnabled: app.showingWorkflows && app.place != .workflows)
				.badge(needs)
				.help(needs == 0 ? "Workflows" : needs == 1 ? "1 needs you" : "\(needs) need you")
				.tag(SideItem.workflows)
			Label("Artifacts", systemImage: "macwindow").tag(SideItem.artifacts)
		}
		if let invitations = app.me?.invitations, !invitations.isEmpty {
			Section("Invitations") {
				ForEach(invitations) { invitation in
					HStack(spacing: 8) {
						VStack(alignment: .leading, spacing: 1) {
							Text(invitation.project).lineLimit(1)
							Text("\(invitation.by) invited you").font(.caption).foregroundStyle(.secondary).lineLimit(1)
						}
						Spacer(minLength: 0)
						Button("Join") { app.sheet = .join(invitation) }
							.controlSize(.small)
							.accessibilityLabel("Join \(invitation.project)")
							.accessibilityIdentifier("invitation-\(invitation.id)")
					}
					.padding(.vertical, 3)
					.selectionDisabled()
				}
			}
		}
		let (groups, archived) = app.listing(without: known.map { known in Set(app.sessions.map(\.id).filter { !known.contains($0) && $0 != app.shown }) } ?? [])
		ForEach(groups) { group in
			Section {
				rows(group.families)
				if !group.older.isEmpty {
					DisclosureGroup(isExpanded: Binding { app.showsOlder(group) } set: { if $0 { app.openOlder.insert(group.id) } else { app.openOlder.remove(group.id) } }) {
						rows(group.older)
					} label: {
						HStack(spacing: 6) {
							WorkMark(work: nil)
							Text("Older")
							Spacer(minLength: 0)
							Text("\(group.older.count)").font(.caption).monospacedDigit()
						}
						.foregroundStyle(.secondary)
					}
					.selectionDisabled()
				}
			} header: {
				GroupHeader(project: group.project)
			}
		}
		if !archived.isEmpty {
			Section("Archived", isExpanded: $archiveExpanded) { rows(archived) }
		} else if groups.isEmpty {
			Section {
				Text("Your sessions appear here.").foregroundStyle(.secondary).selectionDisabled()
			}
		}
	}

	// The list handles selection. Only a click on the already selected row needs a separate
	// focus request, since the session won't change. Leave the rename field alone.
	private func sessionRow(_ id: String, @ViewBuilder label: () -> some View) -> some View {
		// Before the row's tag, which the list would otherwise not find.
		writingRow(.session(id), open: app.shown == id) { label().modifier(InSight(id: id, sight: $sight)) }
	}

	private func writingRow(_ item: SideItem, open: Bool, @ViewBuilder label: () -> some View) -> some View {
		label()
			.frame(maxWidth: .infinity, alignment: .leading)
			.contentShape(Rectangle().inset(by: -8)) // Include the list’s padding around the label.
			.simultaneousGesture(TapGesture().onEnded { shell.writing += 1 }, isEnabled: open && app.renaming == nil)
			.tag(item)
	}

	private func rows(_ families: [Family]) -> some View {
		ForEach(families) { family in
			let label = sessionRow(family.id) { SessionLabel(row: family.session, work: family.work(folded: app.isFolded(family))) }
			if family.threads.isEmpty {
				label
			} else {
				DisclosureGroup(isExpanded: Binding { !app.isFolded(family) } set: { app.fold(family.id, !$0) }) {
					ForEach(family.threads) { thread in
						sessionRow(thread.id) { SessionLabel(row: thread, work: thread.work) }
					}
				} label: { label }
			}
		}
	}

	@ViewBuilder private var results: some View {
		let found = app.find(query)
		if !found.projects.isEmpty {
			Section("Projects") {
				ForEach(found.projects) { project in
					Label(project.name, systemImage: project.archived ? "archivebox" : "folder").tag(SideItem.project(project.id))
				}
			}
		}
		if !found.sessions.isEmpty {
			Section("Sessions") {
				ForEach(found.sessions) { row in
					sessionRow(row.id) { SessionName(row: row, showProject: true) }
				}
			}
		}
		if found.projects.isEmpty && found.sessions.isEmpty {
			Section {
				Text("No matches. Try another name.").foregroundStyle(.secondary).selectionDisabled()
			}
		}
	}
}

// A project's name above its sessions. The pointer over it offers a new session there.
private struct GroupHeader: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	let project: Project?
	@State private var hover = false

	var body: some View {
		let name = project?.name ?? "No Project"
		HStack(spacing: 4) {
			Text(name).lineLimit(1)
			Spacer(minLength: 0)
			Button { shell.newSession(app, in: project?.id) } label: {
				Image(systemName: "plus")
					.imageScale(.large)
					.frame(width: 24, height: 24)
					.contentShape(Rectangle())
			}
			.buttonStyle(.borderless)
			.opacity(hover ? 1 : 0)
			.help("New session in \(name)")
			.accessibilityLabel("New session in \(name)")
		}
		.padding(.trailing, 6)
		.contentShape(Rectangle())
		.onHover { hover = $0 }
		.contextMenu {
			Button("New Session") { shell.newSession(app, in: project?.id) }
			if let project { Button("Show Project") { app.showProject(project.id) } }
		}
	}
}

// One session's row: whether it is at work or unread, its name, which turns into a field to rename it, and its marks.
private struct SessionLabel: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow
	let work: SessionRow.Work?

	var body: some View {
		HStack(spacing: 6) {
			WorkMark(work: work)
			if app.renaming == row.id {
				RenameField(row: row)
			} else {
				SessionName(row: row)
					.fontWeight(work == .unread ? .semibold : nil)
					.help(row.help)
					.accessibilityIdentifier("session-\(row.id)")
			}
			Spacer(minLength: 0)
			// The name takes the row while it is edited.
			if app.renaming != row.id { SessionState(row: row) }
		}
	}
}

// Enter or leaving the field saves the name. Esc keeps the old one.
private struct RenameField: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow
	@State private var name = ""
	@FocusState private var focused: Bool

	var body: some View {
		TextField("New session", text: $name)
			.focused($focused)
			.onAppear {
				name = row.title
				focused = true
			}
			.onChange(of: name) { if name.count > 80 { name = String(name.prefix(80)) } }
			.onSubmit { Task { await app.rename(row.id, to: name) } }
			.onExitCommand { app.renaming = nil }
			.onChange(of: focused) { if !focused, app.renaming == row.id { Task { await app.rename(row.id, to: name) } } }
			.accessibilityIdentifier("rename")
	}
}

// Find: the Mac's own search field, held directly. SwiftUI's searchable draws the same field, but in a sidebar on
// macOS 26 it never reports Return (onSubmit(of: .search) does not fire; checked on 26.3), and Find is how the
// keyboard gets anywhere: ⌘K, a few letters, Return.
private struct FindField: NSViewRepresentable {
	@Binding var text: String
	// Changes when the field should take the keyboard.
	let focus: Int
	// Return: goes to the first match, and says whether there was one.
	let submit: () -> Bool
	let down: () -> Void

	func makeCoordinator() -> Coordinator { Coordinator(self) }

	func makeNSView(context: Context) -> NSSearchField {
		let field = NSSearchField()
		field.placeholderString = "Find"
		field.controlSize = .large
		field.delegate = context.coordinator
		field.setAccessibilityIdentifier("find")
		context.coordinator.focus = focus
		return field
	}

	func updateNSView(_ field: NSSearchField, context: Context) {
		context.coordinator.parent = self
		if field.stringValue != text { field.stringValue = text }
		if context.coordinator.focus != focus {
			context.coordinator.focus = focus
			// The sidebar may be on its way back in, so the field takes the keyboard once it is in the window.
			DispatchQueue.main.async { field.window?.makeFirstResponder(field) }
		}
	}

	final class Coordinator: NSObject, NSSearchFieldDelegate {
		var parent: FindField
		var focus = 0

		init(_ parent: FindField) { self.parent = parent }

		func controlTextDidChange(_ note: Notification) {
			if let field = note.object as? NSSearchField { parent.text = field.stringValue }
		}

		// These arrive after an input method has had the key, so Return that only confirms a composition is not ours.
		func control(_ control: NSControl, textView: NSTextView, doCommandBy command: Selector) -> Bool {
			switch command {
			case #selector(NSResponder.insertNewline(_:)):
				// The field lets go of the keyboard, so the session that opens takes it (ComposerText).
				if parent.submit() { control.window?.makeFirstResponder(nil) }
			case #selector(NSResponder.moveDown(_:)): parent.down()
			default: return false
			}
			return true
		}
	}
}

// Under the list: the update on offer, and the person, whose menu holds the account.
private struct SidebarFoot: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell

	@ViewBuilder private var update: some View {
		let button = Button {
			Task { if await !shell.updater.install() { app.report("The update could not be installed here, so it is downloading in your browser instead.") } }
		} label: {
			Label("Update tiny-harness", systemImage: "arrow.down.circle").frame(maxWidth: .infinity)
		}
		.controlSize(.large)
		switch shell.updater.state {
		case .current: EmptyView()
		case .available: button
		case .downloading(let progress):
			button.hidden().overlay { DownloadProgress(progress: progress) }
		case .installing:
			button.hidden().overlay {
				HStack {
					ProgressView().controlSize(.small)
					Text("Installing…")
				}
			}
		}
	}

	var body: some View {
		@Bindable var shell = shell
		let profile = app.me?.profile
		let connected = app.connectedPlans.map { app.planName($0) }
		let missing = app.place == .session && !app.current.connected
		let subtitle = switch (missing, app.current.plan) {
		case (true, let plan?) where app.me?[plan]?.state == "ended": "Reconnect \(app.planName(plan))"
		case (true, let plan?) where !connected.isEmpty: "\(app.planName(plan)) not connected"
		case (true, nil): "Model unavailable"
		case _ where connected.isEmpty: "No plan connected"
		case _ where connected.count == 1: "\(connected[0]) plan"
		case _ where connected.count == 2: connected.joined(separator: " and ")
		default: "\(connected.count) plans connected"
		}
		VStack(spacing: 8) {
			update
			Menu {
				Section("\(profile?.name ?? "") · \(profile?.email ?? "")") {
					SettingsLink { Text("Settings…") }
					Button("Open in Browser") { Platform.open(app.api.base) }
				}
				Divider()
				Button("Sign Out") { Task { await app.signOut() } }
			} label: {
				HStack(spacing: 8) {
					Avatar(name: profile?.name ?? "?", image: app.avatar, size: 26)
					VStack(alignment: .leading, spacing: 0) {
						Text(profile?.name ?? "").fontWeight(.medium).lineLimit(1)
						Text(subtitle)
							.font(.caption)
							.foregroundStyle(missing || connected.isEmpty ? AnyShapeStyle(Th.danger) : AnyShapeStyle(.secondary))
					}
					Spacer(minLength: 0)
				}
				.frame(maxWidth: .infinity, alignment: .leading)
				.padding(.horizontal, 6).padding(.vertical, 5)
				.modifier(ChromeHover())
			}
			.menuStyle(.button)
			// The plain style is the one that keeps a label's own layout: the others reduce it to a title.
			.buttonStyle(.plain)
			.menuIndicator(.hidden)
			.accessibilityIdentifier("account")
		}
		.padding(10)
	}
}

private struct DownloadProgress: View {
	let progress: Progress
	@State private var fraction = 0.0

	var body: some View {
		ProgressView(value: fraction) {
			HStack {
				Text("Downloading…")
				Spacer()
				Text(fraction, format: .percent.precision(.fractionLength(0))).monospacedDigit()
			}
		}
		.controlSize(.small)
		.accessibilityLabel("Downloading")
		.onReceive(progress.publisher(for: \.fractionCompleted).receive(on: RunLoop.main)) { fraction = $0 }
	}
}
