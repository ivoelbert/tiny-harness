// What can be done with a session, wherever it is offered: a toolbar's menu, a row's menu, and on the Mac the Session
// menu. Menus are drawn outside the window's views (the menu bar, a context menu), where the environment does not
// reach, so the model is handed in. Rename asks the list for the new name: the Mac's sidebar turns the row into a
// field, and the iPhone asks in an alert.
import SwiftUI

struct SessionActions: View {
	let app: AppModel
	let row: SessionRow

	var body: some View {
		let thread = row.parentId != nil
		let parent = app.parent(of: row.id)
		let root = parent ?? row
		let archive = app.archive(for: row.id)
		// A coworker's session is theirs to rename, file and archive.
		let mine = row.owner == nil
		// What a person read or muted is theirs, whoever's session it is.
		if archive == nil {
			if row.marks {
				Button(row.unread ? "Mark as Read" : "Mark as Unread") { Task { await app.setUnread(row.id, !row.unread) } }
			}
			Button("\(row.muted ? "Unmute" : "Mute") \(row.mutesSchedule ? "Schedule" : thread ? "Thread" : "Session")") { Task { await app.setMuted(row.id, !row.muted) } }
			Divider()
		}
		if !mine {
			EmptyView()
		} else if let archive {
			Button(archive.restoreTitle) { Task { await app.setArchived(archive.id, false) } }
				.disabled(app.filing.contains(archive.id))
		} else {
			if root.expires {
				Button("Keep Session") { Task { await app.keep(root.id) } }
					.disabled(app.filing.contains(root.id))
			}
			Button("Rename") { app.renaming = row.id }
			if app.shown == row.id { Button("Session Settings…") { app.sheet = .settings } }
			if !thread, let project = app.projects.first(where: { $0.id == row.projectId }), project.takesShares {
				Toggle("Share with \(project.name)", isOn: Binding { row.shared } set: { on in Task { await app.setShared(row.id, on) } })
					.disabled(app.filing.contains(row.id))
			}
		}
		if app.shown == row.id, app.current.mac != nil { Button("Show Mac…") { app.sheet = .mac } }
		// A thread stays with its session, so it does not move by itself.
		if mine && !thread && archive == nil {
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
		if let above = parent { Button("Open “\(Words.title(above.title))”") { app.open(above.id) } }
		else if let project = row.projectId, app.projects.contains(where: { $0.id == project }) { Button("Show Project") { app.showProject(project) } }
		if let link = root.slackThread { Button("Open Slack Thread") { Platform.open(link) } }
		let address = URL(string: "/s/\(row.id)", relativeTo: app.api.base)!.absoluteURL
		Button("Copy Session Link") { Clipboard.copy(address.absoluteString) }
		Button("Open in Browser") { Platform.open(app.browserAddress(row.id)) }
			.keyboardShortcut(app.shown == row.id ? KeyboardShortcut("o", modifiers: [.command, .shift]) : nil)
		if mine { Divider() }
		if mine && archive == nil {
			Button { Task { await app.setArchived(row.id, true) } } label: {
				Text(thread ? "Archive Thread" : "Archive Session")
				// The Mac leaves an empty line for it in a context menu and a toolbar's menu.
				if Th.phone { Text("Deleted after 7 days") }
			}
			// As Archive in Mail. A sheet over the session keeps it from going unseen. The iPhone has ArchiveKey.
			.keyboardShortcut(!Th.phone && app.shown == row.id && app.sheet == nil ? KeyboardShortcut("a", modifiers: [.control, .command]) : nil)
			.disabled(app.filing.contains(row.id))
		}
		if app.canDelete(row) {
			Button(thread ? "Delete Thread…" : "Delete Session…", role: .destructive) { Task { await app.delete(row.id) } }
		}
	}
}

// ⌃⌘A on a keyboard connected to the iPhone, which does not reach the shortcuts in a closed menu. It belongs to the
// session's screen, because over the list the model still has the last session and a menu of commands would archive it.
struct ArchiveKey: View {
	let app: AppModel
	let row: SessionRow?

	var body: some View {
		if Th.phone, let row, row.owner == nil, app.shown == row.id, app.sheet == nil, app.archive(for: row.id) == nil {
			Button("Archive") { Task { await app.setArchived(row.id, true) } }
				.keyboardShortcut("a", modifiers: [.control, .command])
				.hidden()
				.accessibilityHidden(true)
		}
	}
}
