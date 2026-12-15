// The signed-in window. All of its frame is the Mac's own: a split view with the sidebar's list, a toolbar, and sheets.
// The column on the right shows one place at a time (Place in Core/AppModel.swift), and each place is paper.
import SwiftUI

struct MainWindow: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	@State private var columns = NavigationSplitViewVisibility.all

	var body: some View {
		@Bindable var app = app
		NavigationSplitView(columnVisibility: $columns) {
			Sidebar()
				.navigationSplitViewColumnWidth(min: 220, ideal: 264, max: 400)
		} detail: {
			Group {
				switch app.place {
				case .session: SessionPlace(session: app.current).id(ObjectIdentifier(app.current))
				case .schedules: SchedulesPlace()
				case .projects: ProjectsPlace()
				case .project(let id): ProjectPlace(id: id).id(id)
				}
			}
			.toolbar {
				ToolbarItemGroup(placement: .navigation) {
					Button { app.goBack() } label: { Label("Back", systemImage: "chevron.left") }
						.disabled(!app.canGoBack)
						.help("Back")
					Button { app.goForward() } label: { Label("Forward", systemImage: "chevron.right") }
						.disabled(!app.canGoForward)
						.help("Forward")
				}
				ToolbarItem(placement: .primaryAction) {
					Button { shell.newSession(app, in: app.projectHere) } label: { Label("New Session", systemImage: "square.and.pencil") }
						.help("New session (⌘N)")
				}
			}
		}
		.sheet(item: $app.sheet) { SheetView(sheet: $0) }
		// Renaming and finding happen in the sidebar, so asking for either brings it back.
		.onChange(of: app.renaming) { if app.renaming != nil { columns = .all } }
		.onChange(of: shell.finding) { columns = .all }
	}
}

// The sheet over the window. Each is a system sheet with the system's controls (Sheets/).
struct SheetView: View {
	@Environment(AppModel.self) private var app
	let sheet: Sheet

	var body: some View {
		switch sheet {
		case .claude: ClaudeSheet()
		case .settings: SessionSettingsSheet(session: app.current)
		case .connections(let project): ConnectionsSheet(projectId: project)
		case .projectEditor(let id): ProjectEditorSheet(projectId: id)
		case .schedule(let id): ScheduleSheet(id: id)
		case .scheduleEditor: ScheduleEditorSheet()
		}
	}
}

// What can be done with a session, wherever it is offered: the toolbar's menu, a row's menu, and the Session menu.
// Menus are drawn outside the window's views (the menu bar, a context menu), where the environment does not reach, so
// the model is handed in.
struct SessionActions: View {
	let app: AppModel
	let row: SessionRow

	var body: some View {
		let thread = row.parentId != nil
		Button("Rename") { app.renaming = row.id }
		if app.shown == row.id { Button("Session Settings…") { app.sheet = .settings } }
		// A thread stays with its session, so it does not move by itself.
		if !thread {
			Menu("Move to Project") {
				ForEach(app.projects.filter { !$0.archived && $0.id != row.projectId }) { project in
					Button(project.name) { Task { await app.move(row.id, to: project.id) } }
				}
				if row.projectId != nil {
					Divider()
					Button("No Project") { Task { await app.move(row.id, to: nil) } }
				}
			}
		}
		if let above = app.parent(of: row.id) { Button("Open “\(Words.title(above.title))”") { app.open(above.id) } }
		else if let project = row.projectId, app.projects.contains(where: { $0.id == project }) { Button("Show Project") { app.show(.project(project)) } }
		Button("Open in Browser") { Platform.open(URL(string: "/s/\(row.id)", relativeTo: app.api.base)!.absoluteURL) }
			.keyboardShortcut(app.shown == row.id ? KeyboardShortcut("o", modifiers: [.command, .shift]) : nil)
		Divider()
		Button(thread ? "Delete Thread…" : "Delete Session…", role: .destructive) { Task { await app.delete(row.id) } }
	}
}
