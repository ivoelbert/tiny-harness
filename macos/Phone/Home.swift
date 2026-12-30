// The iPhone's first screen: the list of sessions, which is the Mac's sidebar as the iPhone's own list. Its rows, its
// search, and its menus are the system's. The only marks of ours in it are the one a session's row starts with and the
// person's avatar, as in the Mac's sidebar. Core/Listing.swift decides what is listed.
import SwiftUI

struct Home: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	// What is typed in Find. While it holds words, the list shows what they match in place of the sessions.
	@State private var query = ""
	// The rows on screen, which say what is unread out of sight.
	@State private var sight = Sight()

	var body: some View {
		List {
			if query.trimmingCharacters(in: .whitespaces).isEmpty { places } else { results }
		}
		.modifier(UnreadJumps(sight: $sight))
		.searchable(text: $query, prompt: "Find")
		.navigationTitle("Sessions")
		.navigationBarTitleDisplayMode(.inline)
		.toolbar {
			ToolbarItem(placement: .topBarLeading) { AccountMenu(app: app, shell: shell) }
			ToolbarItem(placement: .primaryAction) {
				Button { shell.newSession(app, in: nil) } label: { Label("New Session", systemImage: "square.and.pencil") }
					.accessibilityIdentifier("new-session")
			}
		}
		.refreshable { await app.refresh() }
	}

	@ViewBuilder private var places: some View {
		let waiting = app.schedules.waitingCount
		if let invitations = app.me?.invitations, !invitations.isEmpty {
			Section("Invitations") {
				ForEach(invitations) { invitation in
					GoRow(chevron: false) { app.sheet = .join(invitation) } title: {
						VStack(alignment: .leading, spacing: 2) {
							Text(invitation.project).fontWeight(.medium)
							Text("\(invitation.by) invited you").font(.subheadline).foregroundStyle(.secondary)
						}
					} detail: {
						Text("Join").fontWeight(.semibold).foregroundStyle(.tint)
					}
					.accessibilityIdentifier("invitation-\(invitation.id)")
				}
			}
		}
		// Sessions run on the person's plan, so the list says first when none is connected.
		if app.connectedPlans.isEmpty && !app.plans.isEmpty {
			let only = app.plans.count == 1 ? app.plans.first : nil
			let ended = only.flatMap { app.me?[$0]?.state } == "ended"
			let name = only.map { app.planName($0) } ?? "a Plan"
			Section {
				Button { app.sheet = only.map(Sheet.plan) ?? .plans } label: {
					Label(ended ? "Reconnect \(name)" : "Connect \(name)", systemImage: "exclamationmark.circle")
				}
				.accessibilityIdentifier("connect-plan")
			} footer: {
				Text(ended ? "Your connection ended. Sign in again to keep working." : "Connect your own plan to run sessions on all your devices.")
			}
		}
		Section {
			GoRow { app.show(.projects) } title: {
				Label { Text("Projects") } icon: { Image(systemName: "folder").foregroundStyle(.tint) }
			}
			// The count is of the schedules the agent proposed that wait for an answer.
			GoRow { app.showSchedules() } title: {
				Label { Text("Schedules") } icon: { Image(systemName: "calendar").foregroundStyle(.tint) }
			} detail: {
				if waiting > 0 {
					Text("\(waiting)").foregroundStyle(.secondary)
						.accessibilityLabel(waiting == 1 ? "1 proposed schedule waits for you" : "\(waiting) proposed schedules wait for you")
				}
			}
			// The count is of proposals, questions, and runs that stopped.
			let needs = app.workflows.needs.count
			GoRow { app.show(.workflows) } title: {
				Label { Text("Workflows") } icon: { Image(systemName: Workflows.symbol).foregroundStyle(.tint) }
			} detail: {
				if needs > 0 { Text("\(needs)").foregroundStyle(.secondary).accessibilityLabel(needs == 1 ? "1 needs you" : "\(needs) need you") }
			}
			GoRow { app.show(.artifacts) } title: {
				Label { Text("Artifacts") } icon: { Image(systemName: "macwindow").foregroundStyle(.tint) }
			}
		}
		let (groups, archived) = app.listing
		ForEach(groups) { group in
			let name = group.project?.name ?? "No Project"
			Section {
				rows(group.families)
				if !group.older.isEmpty {
					DisclosureGroup(isExpanded: Binding { app.showsOlder(group) } set: { if $0 { app.openOlder.insert(group.id) } else { app.openOlder.remove(group.id) } }) {
						rows(group.older)
					} label: {
						HStack(spacing: 8) {
							WorkMark(work: nil)
							Text("Older")
							Spacer(minLength: 0)
							Text("\(group.older.count)").monospacedDigit()
						}
						.foregroundStyle(.secondary)
					}
				}
			} header: {
				HStack {
					Text(name).lineLimit(1)
					Spacer(minLength: 8)
					Button { shell.newSession(app, in: group.project?.id) } label: { Image(systemName: "plus") }
						.accessibilityLabel("New session in \(name)")
				}
			}
		}
		if !archived.isEmpty {
			Section {
				DisclosureGroup {
					rows(archived)
				} label: {
					Label("Archived", systemImage: "archivebox").badge(archived.count)
				}
			}
		} else if groups.isEmpty {
			Section {
				Text("Your sessions appear here.").foregroundStyle(.secondary)
			}
		}
	}

	private func rows(_ families: [Family]) -> some View {
		ForEach(families) { family in
			if family.threads.isEmpty {
				line(family.session, family.work(folded: false))
			} else {
				DisclosureGroup(isExpanded: Binding { !app.isFolded(family) } set: { app.fold(family.id, !$0) }) {
					ForEach(family.threads) { line($0, $0.work) }
				} label: {
					line(family.session, family.work(folded: app.isFolded(family)), chevron: false)
				}
			}
		}
	}

	private func line(_ row: SessionRow, _ work: SessionRow.Work?, chevron: Bool = true) -> some View {
		SessionLine(row: row, work: work, chevron: chevron)
			.modifier(InSight(id: row.id, sight: $sight))
	}

	@ViewBuilder private var results: some View {
		let found = app.find(query)
		if !found.projects.isEmpty {
			Section("Projects") {
				ForEach(found.projects) { project in
					GoRow { app.showProject(project.id) } title: {
						Label { Text(project.name).lineLimit(1) } icon: { Image(systemName: project.archived ? "archivebox" : "folder").foregroundStyle(.tint) }
					}
				}
			}
		}
		if !found.sessions.isEmpty {
			Section("Sessions") {
				ForEach(found.sessions) { row in
					GoRow { app.open(row.id) } title: {
						SessionName(row: row, showProject: true)
					}
				}
			}
		}
		if found.projects.isEmpty && found.sessions.isEmpty {
			Section {
				Text("No matches. Try another name.").foregroundStyle(.secondary)
			}
		}
	}
}

// A row that goes somewhere: its words, what it has to say at its far end, and the chevron every such row has on an
// iPhone. It is a button and not a navigation link, because going somewhere is the model's to do (Shell.pushed).
private struct GoRow<Title: View, Detail: View>: View {
	var chevron = true
	let action: () -> Void
	@ViewBuilder let title: () -> Title
	@ViewBuilder let detail: () -> Detail

	var body: some View {
		Button(action: action) {
			HStack(spacing: 8) {
				title()
				Spacer(minLength: 0)
				detail()
				if chevron {
					Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary).accessibilityHidden(true)
				}
			}
			// A button's words take its tint. A row's words are the list's own black, and only its picture is tinted.
			.foregroundStyle(Color.primary)
			.contentShape(Rectangle())
		}
	}
}

extension GoRow where Detail == EmptyView {
	init(action: @escaping () -> Void, @ViewBuilder title: @escaping () -> Title) {
		self.init(action: action, title: title) { EmptyView() }
	}
}

// One session's row: whether it is at work or unread, its name, and its marks. A long press offers what can be done
// with it. A swipe archives or restores a session or thread, and offers Delete where it applies. A swipe the other way
// marks it read or unread, as in Mail.
private struct SessionLine: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow
	let work: SessionRow.Work?
	var chevron = true

	var body: some View {
		GoRow(chevron: chevron) { app.open(row.id) } title: {
			WorkMark(work: work)
			SessionName(row: row).fontWeight(work == .unread ? .semibold : nil)
		} detail: {
			SessionState(row: row)
		}
		.contextMenu { SessionActions(app: app, row: row) }
		.swipeActions(edge: .leading) {
			if app.archive(for: row.id) == nil && row.marks {
				Button(row.unread ? "Read" : "Unread", systemImage: row.unread ? "envelope.open" : "envelope.badge") { Task { await app.setUnread(row.id, !row.unread) } }.tint(Th.blue)
			}
		}
		.swipeActions(edge: .trailing, allowsFullSwipe: false) {
			// A coworker's session is theirs to file.
			if row.owner != nil {
				EmptyView()
			} else if let archive = app.archive(for: row.id) {
				Button(archive.id == row.id ? "Restore" : "Restore Session", systemImage: "arrow.uturn.backward") {
					Task { await app.setArchived(archive.id, false) }
				}
			} else {
				Button("Archive", systemImage: "archivebox") { Task { await app.setArchived(row.id, true) } }
				if row.expires {
					Button("Keep", systemImage: "bookmark") { Task { await app.keep(row.id) } }
				}
			}
			if app.canDelete(row) {
				Button { Task { await app.delete(row.id) } } label: { Label("Delete", systemImage: "trash") }.tint(.red)
			}
		}
		.accessibilityIdentifier("session-\(row.id)")
	}
}

// The person, whose menu holds the account. A menu is drawn outside the screen's views, so the models are handed in.
private struct AccountMenu: View {
	let app: AppModel
	@Bindable var shell: Shell

	var body: some View {
		let profile = app.me?.profile
		Menu {
			Section([profile?.name, profile?.email].compactMap { $0 }.joined(separator: " · ")) {
				Button("Settings…", systemImage: "gearshape") { app.sheet = .preferences }
				Button("Open in Browser", systemImage: "safari") { Platform.open(app.api.base) }
			}
			Section {
				Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right") { Task { await app.signOut() } }
			}
		} label: {
			Avatar(name: profile?.name ?? "?", image: app.avatar, size: 30)
		}
		.accessibilityLabel("Account")
		.accessibilityIdentifier("account")
	}
}
