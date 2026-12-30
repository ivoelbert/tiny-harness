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
				// Twice this fits in the narrowest window (RootView), because the split view counts the sidebar twice in
				// the least width it asks for. Where that is more than there is, the window's sides are cut off.
				.navigationSplitViewColumnWidth(min: 220, ideal: 264, max: 360)
		} detail: {
			Group {
				switch app.place {
				case .session: SessionPlace(session: app.current).id(ObjectIdentifier(app.current))
				case .schedules: SchedulesPlace()
				case .workflows: WorkflowsPlace()
				case .workflow(let id): WorkflowPlace(id: id).id(id)
				case .projects: ProjectsPlace()
				case .artifacts: ArtifactsPlace()
				case .artifact(let id): ArtifactPlace(id: id).id(id)
				}
			}
			// A place takes the room there is. Its own least width would push the sidebar out of the window.
			.frame(minWidth: 0, maxWidth: .infinity)
			.toolbar {
				ToolbarItemGroup(placement: .navigation) {
					Button { app.goBack() } label: { Label("Back", systemImage: "chevron.left") }
						.disabled(!app.canGoBack)
						.help("Back")
					Button { app.goForward() } label: { Label("Forward", systemImage: "chevron.right") }
						.disabled(!app.canGoForward)
						.help("Forward")
				}
				// New Session is the sidebar's first row, so the toolbar offers it only while the sidebar is hidden.
				if columns == .detailOnly {
					ToolbarItem(placement: .navigation) {
						Button { if NSApp.currentEvent?.repeatsClick != true { shell.newSession(app, in: app.projectHere) } } label: { Label("New Session", systemImage: "square.and.pencil") }
							.help("New session (⌘N)")
					}
				}
			}
		}
		.sheet(item: $app.sheet) { SheetView(sheet: $0) }
		.onGeometryChange(for: Bool.self) { $0.size.width >= 1080 } action: { app.previewsBeside = $0 }
		// A click opens a session for writing. Arrow keys keep the keyboard in the list.
		.onChange(of: app.shown) { _, id in
			guard id != nil, let event = NSApp.currentEvent, event.type == .leftMouseDown || event.type == .leftMouseUp else { return }
			NSApp.keyWindow?.makeFirstResponder(nil)
		}
		// Renaming and finding happen in the sidebar, so asking for either brings it back.
		.onChange(of: app.renaming) { if app.renaming != nil { columns = .all } }
		.onChange(of: shell.finding) { columns = .all }
	}
}

extension NSEvent {
	// The second click of a double click, or a later one. Only a mouse event may be asked for its count.
	var repeatsClick: Bool { (type == .leftMouseDown || type == .leftMouseUp) && clickCount > 1 }
}
