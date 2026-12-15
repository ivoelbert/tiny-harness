// The signed-in window: sessions on the left, the open one on the right, and the composer below it.
import SwiftUI

struct MainView: View {
	@Environment(AppModel.self) private var app
	@State private var height: CGFloat = 800

	var body: some View {
		HStack(spacing: 0) {
			Sidebar().frame(width: 272)
			if app.showingSchedules {
				CalendarColumn()
			} else {
				SessionColumn(session: app.current)
					.id(ObjectIdentifier(app.current))
			}
		}
		.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
		.overlay {
			if let dialog = app.dialog {
				ZStack {
					Th.scrim.closesOnPress { app.dialog = nil }
					Group {
						switch dialog {
						case .claude: ClaudeSheet()
						case .projects: ProjectsSheet(projectId: nil)
						case .project(let id): ProjectsSheet(projectId: id)
						case .projectEditor(let id): ProjectEditorSheet(projectId: id)
						case .finder(let mode): FinderSheet(mode: mode)
						case .settings: SettingsSheet(session: app.current)
						case .connections(let project): ConnectionsSheet(projectId: project)
						case .schedule(let id): ScheduleSheet(id: id)
						case .scheduleEditor: ScheduleEditorSheet()
						}
					}
					.environment(\.dialogRoom, height - 48)
					.padding(24)
				}
				.transition(.opacity)
			}
		}
		.animation(Th.ease(0.2), value: app.dialog)
		.overlay(alignment: .bottom) { Toast() }
	}
}

// ---- The sidebar ----

struct Sidebar: View {
	@Environment(AppModel.self) private var app

	private var groups: [(key: String, project: Project?, rows: [Family])] {
		var order: [String] = []
		var rows: [String: [Family]] = [:]
		// A schedule's run stays out of the list until the person writes in it, unless it is the session on show.
		let open = app.showingSchedules ? nil : app.current.id
		// A thread is listed under its session, in the order the agent started them, so it keeps its place.
		let listed = Set(app.sessions.map(\.id))
		var threads: [String: [SessionRow]] = [:]
		for session in app.sessions { if let parent = session.parentId, listed.contains(parent) { threads[parent, default: []].append(session) } }
		for session in app.sessions {
			if let parent = session.parentId, listed.contains(parent) { continue }
			let under = (threads[session.id] ?? []).sorted { $0.createdAt < $1.createdAt }
			let project = app.projects.first { $0.id == session.projectId }
			if (project?.archived == true || session.run) && session.id != open && !under.contains(where: { $0.id == open }) { continue }
			let key = project?.id ?? ""
			if rows[key] == nil { order.append(key) }
			rows[key, default: []].append(Family(session: session, threads: under))
		}
		return order.map { key in (key, app.projects.first { $0.id == key }, rows[key]!) }
	}

	var body: some View {
		let waiting = app.schedules.waitingCount
		VStack(spacing: 0) {
			// The window's buttons sit here, and Find at the other end.
			HStack {
				Spacer()
				Button { app.find(.all) } label: {
					Icon(name: "search").foregroundStyle(Th.ink2).frame(width: 32, height: 32).contentShape(Rectangle())
				}
				.buttonStyle(.plain)
				.help("Find projects and sessions (⌘K)")
			}
			.padding(.horizontal, 12).frame(height: 44)
			.titleStrip()
			VStack(spacing: 0) {
				SideLink(title: "new session") {
					Icon(name: "plus", size: 18, weight: 2.4).foregroundStyle(Th.white).background(Th.red)
				} action: { app.find(.new) }
				SideLink(title: "projects") {
					Icon(name: "projects", size: 18).foregroundStyle(Th.ink)
				} action: { app.dialog = .projects }
				// The count is of the schedules the agent proposed that wait for an answer.
				SideLink(title: "schedules", badge: waiting > 0 ? "\(waiting)" : nil, selected: app.showingSchedules) {
					Icon(name: "calendar", size: 18).foregroundStyle(Th.ink)
				} action: { app.showSchedules() }
				.help(waiting == 0 ? "schedules" : waiting == 1 ? "1 proposed schedule waits for you" : "\(waiting) proposed schedules wait for you")
			}
			.padding(.horizontal, 10).padding(.bottom, 10)

			ScrollView {
				LazyVStack(alignment: .leading, spacing: 0) {
					if app.sessions.isEmpty {
						Text("Your sessions appear here.").font(.jost(13.5)).foregroundStyle(Th.ink3).padding(.horizontal, 4).padding(.vertical, 14)
					}
					ForEach(Array(groups.enumerated()), id: \.element.key) { index, group in
						GroupLabel(project: group.project).padding(.top, index == 0 ? 8 : 32)
						ForEach(group.rows) { family in
							if family.threads.isEmpty { SessionRowView(row: family.session) } else { FamilyView(family: family) }
						}
					}
				}
				.padding(.horizontal, 12).padding(.top, 4).padding(.bottom, 16)
			}
			.scrollIndicators(.never)

			VStack(alignment: .leading, spacing: 10) {
				if app.updater.state != .current {
					let installing = app.updater.state == .installing
					SideLink(title: installing ? "Updating…" : "Update tiny-harness") {
						Icon(name: "arrow-down", size: 18, weight: 2.4).foregroundStyle(Th.bg).background(Th.ink)
					} action: {
						Task { if await !app.updater.install() { app.toast("The update is downloading in your browser instead", failed: true) } }
					}
					.disabled(installing)
				}
				SideLink(title: "account connections", trailing: app.mcp.usableCount > 0 ? "\(app.mcp.usableCount)" : nil) {
					Icon(name: "plug", size: 18).foregroundStyle(Th.ink2)
				} action: { app.dialog = .connections(nil) }
				AccountButton()
			}
			.padding(12)
		}
		.background(Th.side)
	}
}

private struct SideLink<Mark: View>: View {
	let title: String
	var hint: String?
	var trailing: String?
	// A count that asks for attention, on black.
	var badge: String?
	// The place the window shows now.
	var selected = false
	@ViewBuilder let mark: () -> Mark
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			HStack(spacing: 10) {
				mark()
				Text(title).font(.jost(15, 550))
				Spacer(minLength: 0)
				if let trailing { Text(trailing).font(.jost(12.5, 500)).foregroundStyle(Th.ink3) }
				if let badge {
					Text(badge).font(.jost(11.5, 600)).foregroundStyle(Th.bg)
						.padding(.horizontal, 6).frame(minWidth: 20, minHeight: 20).background(Th.ink)
				}
			}
			.padding(.horizontal, 8).frame(height: 38)
			.background(hover || selected ? Th.fill : .clear)
			.overlay(alignment: .leading) { if selected { Th.ink.frame(width: 3) } }
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.help(hint.map { "\(title) (\($0))" } ?? title)
	}
}

// A group's name, standing alone above its rows. Hovering it offers a new session in that project.
private struct GroupLabel: View {
	@Environment(AppModel.self) private var app
	let project: Project?
	@State private var hover = false

	var body: some View {
		HStack(spacing: 10) {
			Text(project?.name ?? "no project").font(.jost(12.5, 600)).lineLimit(1)
			Spacer(minLength: 0)
			Button { app.open(nil, projectId: project?.id) } label: {
				Icon(name: "plus", size: 14, weight: 2).foregroundStyle(Th.ink2).frame(width: 22, height: 22).contentShape(Rectangle())
			}
			.buttonStyle(.plain)
			.opacity(hover ? 1 : 0)
			.help("New session in \(project?.name ?? "no project")")
		}
		.padding(.horizontal, 6).frame(height: 22).padding(.bottom, 4)
		.onHover { hover = $0 }
	}
}

// A session with the threads its agent started.
private struct Family: Identifiable {
	let session: SessionRow
	let threads: [SessionRow]
	var id: String { session.id }
}

// A session with its threads under it, set in from a hairline. The button at the end of the session's row counts
// them and folds them away. The session wears the running shape while any thread of it runs.
private struct FamilyView: View {
	@Environment(AppModel.self) private var app
	let family: Family

	var body: some View {
		let open = app.showingSchedules ? nil : app.current.id
		// The open thread always shows, whatever was folded.
		let folded = app.folded.contains(family.session.id) && !family.threads.contains { $0.id == open }
		VStack(alignment: .leading, spacing: 0) {
			SessionRowView(row: family.session, busy: family.session.running || family.threads.contains { $0.running }, threads: family.threads.count, folded: folded)
			if !folded {
				VStack(alignment: .leading, spacing: 0) {
					ForEach(family.threads) { thread in SessionRowView(row: thread, thread: true) }
				}
				.padding(.leading, 5)
				.overlay(alignment: .leading) { Rectangle().fill(Th.line).frame(width: 1) }
				.padding(.leading, 13)
				.transition(.opacity)
			}
		}
		.animation(Th.ease(0.2), value: folded)
	}
}

private struct FoldButton: View {
	@Environment(AppModel.self) private var app
	let id: String
	let count: Int
	let folded: Bool
	let selected: Bool
	@State private var hover = false

	var body: some View {
		let hint = "\(folded ? "Show" : "Hide") \(Words.plural(count, "thread"))"
		Button { app.fold(id) } label: {
			HStack(spacing: 2) {
				Text("\(count)").font(.jost(12, 500)).monospacedDigit()
				Icon(name: "chevron-down", size: 14).rotationEffect(.degrees(folded ? -90 : 0))
			}
			.foregroundStyle(selected ? Th.black : hover ? Th.ink : Th.ink3)
			.padding(.horizontal, 4).frame(width: 42, height: 26, alignment: .trailing)
			.background(hover ? (selected ? Color.black.opacity(0.1) : Th.fillStrong) : .clear)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.help(hint)
		.accessibilityLabel(hint)
	}
}

private struct SessionRowView: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow
	// Whether to show the running shape, when that is not only the row's own turn.
	var busy: Bool?
	// How many threads the session has, and whether they are folded away.
	var threads = 0
	var folded = false
	// A row under its session.
	var thread = false
	@State private var hover = false
	@State private var name = ""
	@FocusState private var editing: Bool

	var body: some View {
		// A button, so a click opens the session even when the pointer moves a little before it lets go, as a trackpad
		// click often does. Renaming turns the title into a field, which takes the clicks itself.
		Group {
			if app.renaming == row.id { label } else { Button { app.open(row.id) } label: { label }.buttonStyle(.plain) }
		}
		.onHover { hover = $0 }
		.help(Words.title(row.title))
		.contextMenu {
			Button("Rename") { app.renaming = row.id }
			// A thread stays with its session, so it does not move by itself.
			if row.parentId == nil { Button("Move to project") { app.find(.move, moving: row.id) } }
			Button("Open in Browser") { NSWorkspace.shared.open(URL(string: "/s/\(row.id)", relativeTo: app.api.base)!) }
			Divider()
			Button(row.parentId == nil ? "Delete session" : "Delete thread", role: .destructive) { Task { await app.delete(row.id) } }
		}
		.overlay(alignment: .trailing) {
			if threads > 0 { FoldButton(id: row.id, count: threads, folded: folded, selected: app.current.id == row.id && !app.showingSchedules) }
		}
	}

	private var label: some View {
		let selected = app.current.id == row.id && !app.showingSchedules
		return HStack(spacing: 10) {
			if app.renaming == row.id {
				TextField("New session", text: $name)
					.textFieldStyle(.plain).font(.jost(14, 500)).foregroundStyle(Th.ink)
					.padding(.horizontal, 6).frame(height: 26).background(Th.surface).edge()
					.padding(.leading, -6)
					.focused($editing)
					.onAppear { name = row.title; editing = true }
					.onChange(of: name) { if name.count > 80 { name = String(name.prefix(80)) } }
					.onSubmit { Task { await app.rename(row.id, to: name) } }
					.onExitCommand { app.renaming = nil }
					.onChange(of: editing) { if !editing, app.renaming == row.id { Task { await app.rename(row.id, to: name) } } }
			} else {
				Text(Words.title(row.title)).lineLimit(1).truncationMode(.tail)
					.id(row.title)
					.transition(.opacity.animation(Th.ease(0.5)))
			}
			Spacer(minLength: 0)
			if busy ?? row.running { Morph(size: 10, edged: selected).padding(.trailing, 2) }
			else if app.hasDraft(row.id) { Text("draft").font(Font(Fonts.nsFont("Jost", 12, 400, slanted: true))) }
			// Room for the button that counts and folds the threads.
			if threads > 0 { Color.clear.frame(width: 32, height: 1) }
		}
		.font(.jost(thread ? 13.5 : 14, selected ? 600 : 400))
		.foregroundStyle(selected ? Th.black : hover ? Th.ink : Th.ink2)
		.padding(.horizontal, 8).frame(height: thread ? 32 : 36)
		.background(selected ? Th.yellow : hover ? Th.fill : .clear)
		.contentShape(Rectangle())
		.padding(.horizontal, thread ? 0 : -2)
	}
}

struct Meter: View {
	let name: String
	let percent: Int
	@State private var drawn = false

	var body: some View {
		VStack(spacing: 4) {
			HStack(alignment: .firstTextBaseline) {
				Text(name).font(.jost(12.5)).foregroundStyle(Th.ink2)
				Spacer()
				Text("\(percent)%").font(.jost(22, 700)).tracking(-0.66).foregroundStyle(percent >= 95 ? Th.danger : Th.ink)
			}
			GeometryReader { box in
				Rectangle().fill(percent >= 75 ? Th.red : Th.ink)
					.frame(width: box.size.width * CGFloat(drawn ? min(100, percent) : 0) / 100)
			}
			.frame(height: 6).background(Th.fillStrong)
		}
		.accessibilityElement(children: .ignore)
		.accessibilityLabel("\(name), \(percent)% used")
		.onAppear { withAnimation(Th.easeOut(0.8)) { drawn = true } }
	}
}

private struct AccountButton: View {
	@Environment(AppModel.self) private var app
	@State private var hover = false
	@AppStorage("appearance") private var appearance = "auto"

	var body: some View {
		let profile = app.me?.profile
		let state = app.claudeState
		Menu {
			Section("\(profile?.name ?? "") · \(profile?.email ?? "")") {
				Button(state == "connected" ? "Claude: Connected" : state == "ended" ? "Claude: Reconnect…" : "Claude: Connect…") { app.openClaude() }
				Button("Connections") { app.dialog = .connections(nil) }
				Picker("Appearance", selection: $appearance) {
					Text("Auto").tag("auto")
					Text("Light").tag("light")
					Text("Dark").tag("dark")
				}
				Button("Open in Browser") { NSWorkspace.shared.open(app.api.base) }
			}
			Divider()
			Button("Sign Out") { Task { await app.signOut() } }
		} label: {
			HStack(spacing: 10) {
				ZStack {
					Circle().fill(Th.blue)
					Text((profile?.name ?? "?").prefix(1).uppercased()).font(.jost(13.5, 600)).foregroundStyle(Th.white)
					if let avatar = app.avatar { Image(nsImage: avatar).resizable().interpolation(.high).scaledToFill().clipShape(Circle()) }
				}
				.frame(width: 30, height: 30)
				VStack(alignment: .leading, spacing: 1) {
					Text(profile?.name ?? "").font(.jost(14, 600)).lineLimit(1)
					Text(state == "connected" ? "Claude plan" : state == "ended" ? "Reconnect Claude" : "Claude not connected")
						.font(.jost(12, state == "connected" ? 400 : 500))
						.foregroundStyle(state == "connected" ? Th.ink3 : Th.danger)
				}
				Spacer(minLength: 0)
				Icon(name: "chevron-down", size: 14).foregroundStyle(Th.ink3)
			}
			.padding(.horizontal, 8).frame(height: 48)
			.background(hover ? Th.fill : .clear)
			.contentShape(Rectangle())
		}
		.menuStyle(.button)
		.buttonStyle(.plain)
		.menuIndicator(.hidden)
		.onHover { hover = $0 }
	}
}

// ---- The open session ----

struct SessionColumn: View {
	@Environment(AppModel.self) private var app
	@Bindable var session: SessionModel

	var body: some View {
		VStack(spacing: 0) {
			Header(session: session)
			TranscriptView(session: session)
			if let error = session.checkoutError { CheckoutError(session: session, text: error) }
			// An archived project takes no new sessions until it is restored.
			if !(session.id == nil && app.project?.archived == true) {
				Dock(session: session)
			}
		}
		.background(Th.bg)
	}
}

// The branch could not be checked out: why, and the two ways on.
private struct CheckoutError: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	let text: String

	var body: some View {
		HStack(spacing: 10) {
			Icon(name: "alert").foregroundStyle(Th.danger)
			Text(text).font(.jost(14)).fixedSize(horizontal: false, vertical: true)
			Spacer(minLength: 8)
			PlainButton(title: "Change branch", kind: .ghost) { app.dialog = .settings }
			PlainButton(title: "Retry") { Task { await session.send() } }
		}
		.padding(.vertical, 8).padding(.horizontal, 12)
		.background(Th.dangerSoft)
		.overlay(alignment: .leading) { Th.danger.frame(width: 3) }
		.frame(maxWidth: 760)
		.padding(.horizontal, 28).padding(.top, 8)
		.transition(.opacity)
	}
}

private struct Header: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel

	var body: some View {
		let row = app.sessions.first { $0.id == session.id }
		HStack(spacing: 10) {
			// A thread is read under its session, and a session under its project.
			if let above = app.parent(of: session.id) {
				Button { app.open(above.id) } label: {
					Text(Words.title(above.title)).font(.jost(14)).foregroundStyle(Th.ink2).lineLimit(1)
				}
				.buttonStyle(.plain)
				.help("Open \(Words.title(above.title))")
				Text("/").font(.jost(16.5)).foregroundStyle(Th.ink3)
			} else if let project = app.project {
				Button { app.dialog = .project(project.id) } label: {
					Text(project.name).font(.jost(14)).foregroundStyle(Th.ink2).lineLimit(1)
				}
				.buttonStyle(.plain)
				.help("Open \(project.name)")
				Text("/").font(.jost(16.5)).foregroundStyle(Th.ink3)
			}
			if app.renamingTitle, let id = session.id {
				TitleField(id: id, title: row?.title ?? "")
			} else {
				Text(session.id == nil ? "New session" : Words.title(row?.title))
					.font(.jost(16.5, 600)).tracking(-0.25).lineLimit(1)
					.id(row?.title)
					.transition(.opacity.animation(Th.ease(0.5)))
			}
			if session.running && session.ready { Morph(size: 10) }
			Spacer(minLength: 0)
			if session.id == nil && !session.sending {
				Chip(title: app.project == nil ? "Choose project" : "Change project", icon: "folder", trailing: "chevron-down") { app.find(.change) }
			}
			if let id = session.id {
				Menu {
					Button("Rename") { app.renamingTitle = true }
					Button("Session settings") { app.dialog = .settings }
					if row?.parentId == nil { Button("Move to project") { app.find(.move, moving: id) } }
					Button("Open in Browser") { app.openInBrowser() }
					Divider()
					Button(row?.parentId == nil ? "Delete session" : "Delete thread", role: .destructive) { Task { await app.delete(id) } }
				} label: {
					Icon(name: "more").foregroundStyle(Th.ink2).frame(width: 32, height: 32).contentShape(Rectangle())
				}
				.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
				.help("Session options")
			}
		}
		.padding(.leading, 28).padding(.trailing, 12)
		.frame(height: 54)
		.titleStrip()
		.background(Th.bg)
		.overlay(alignment: .bottom) { Rectangle().fill(Th.line).frame(height: 1) }
	}
}

// The title turned into a field, in the same place and type: Enter or leaving it saves, Esc keeps the old title.
private struct TitleField: View {
	@Environment(AppModel.self) private var app
	let id: String
	let title: String
	@State private var name = ""
	@FocusState private var focused: Bool

	var body: some View {
		TextField("New session", text: $name)
			.textFieldStyle(.plain).font(.jost(16.5, 600)).tracking(-0.25).foregroundStyle(Th.ink)
			.autocorrectionDisabled()
			.padding(.horizontal, 6).frame(height: 30).frame(maxWidth: 420).background(Th.surface).edge()
			.padding(.leading, -8)
			.focused($focused)
			.onAppear { name = title; focused = true }
			.onChange(of: name) { if name.count > 80 { name = String(name.prefix(80)) } }
			.onSubmit { Task { await app.rename(id, to: name) } }
			.onExitCommand { app.renamingTitle = false }
			.onChange(of: focused) { if !focused, app.renamingTitle { Task { await app.rename(id, to: name) } } }
	}
}

// ---- The welcome: a small poster of the three shapes ----

struct WelcomeView: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	@State private var composed = false

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			ZStack(alignment: .topLeading) {
				Circle().fill(Th.blue).frame(width: 116, height: 116)
					.compose(composed, from: CGSize(width: -24, height: 0), delay: 0)
				Rectangle().fill(Th.red).frame(width: 76, height: 76)
					.offset(x: 88, y: 40)
					.compose(composed, from: CGSize(width: 0, height: -24), delay: 0.07)
				Triangle().fill(Th.yellow).frame(width: 88, height: 76)
					.offset(x: 172, y: 40)
					.compose(composed, from: CGSize(width: 24, height: 0), delay: 0.14)
				Rectangle().fill(Th.ink).frame(width: composed ? 264 : 0, height: 8).offset(y: 124)
					.opacity(composed ? 1 : 0)
					.animation(Th.easeOut(0.7).delay(0.2), value: composed)
			}
			.frame(width: 264, height: 132, alignment: .topLeading)
			.padding(.bottom, 36)
			.accessibilityHidden(true)

			Headline(text: app.project?.name ?? "what should we work on?", size: 46, tracking: -0.04)
				.padding(.bottom, 12)
			let repo = session.setup.map { !$0.repo.isEmpty } ?? false
			if let setup = session.setup, repo {
				StartingPoint(repo: setup.repo, branch: setup.branch) { app.dialog = .settings }
					.padding(.leading, -8).padding(.bottom, 18)
			}
			if !app.connected { ConnectCard().padding(.top, repo ? 0 : 16) }
		}
		.padding(.top, 72).padding(.bottom, 24)
		.onAppear { composed = true }
	}
}

private extension View {
	func compose(_ composed: Bool, from: CGSize, delay: Double) -> some View {
		opacity(composed ? 1 : 0).offset(composed ? .zero : from).animation(Th.easeOut(0.7).delay(delay), value: composed)
	}
}

private struct ConnectCard: View {
	@Environment(AppModel.self) private var app

	var body: some View {
		let ended = app.claudeState == "ended"
		HStack(spacing: 14) {
			Icon(name: "spark").foregroundStyle(Th.white).frame(width: 36, height: 36).background(Th.red)
			VStack(alignment: .leading, spacing: 2) {
				Text(ended ? "Reconnect Claude" : "Connect your Claude plan").font(.jost(15, 600))
				Text(ended ? "Your Claude connection ended. Sign in again to keep working." : "Sessions run on your Pro or Max plan. It takes a minute, once.")
					.font(.jost(13.5)).foregroundStyle(Th.ink2)
			}
			Spacer(minLength: 0)
			PrimaryButton(title: ended ? "Reconnect" : "Connect") { app.openClaude() }
		}
		.padding(16).background(Th.surface).edge()
	}
}

// Where a new session starts: its repository and branch, which open the starting point to change the branch.
private struct StartingPoint: View {
	let repo: String
	let branch: String
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			HStack(spacing: 6) {
				Image("github").resizable().frame(width: 14, height: 14)
				Text(repo).lineLimit(1).truncationMode(.middle)
				if !branch.isEmpty {
					Icon(name: "branch", size: 14).foregroundStyle(Th.ink3).padding(.leading, 4)
					Text(branch).fontWeight(.semibold).lineLimit(1).truncationMode(.middle)
				}
				Icon(name: "chevron-down", size: 13).foregroundStyle(Th.ink3)
			}
			.font(.jost(14)).foregroundStyle(Th.ink2)
			.padding(.horizontal, 8).frame(height: 30)
			.background(hover ? Th.fill : .clear)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.help("Starting point: \(repo) · \(branch)")
	}
}

struct PrimaryButton: View {
	let title: String
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			Text(title).font(.jost(14, 600)).foregroundStyle(Th.white)
				.padding(.horizontal, 14).frame(height: 34)
				.background(hover ? Th.red.mix(with: Th.black, by: 0.14) : Th.red)
				.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
	}
}

// ---- The toast ----

private struct Toast: View {
	@Environment(AppModel.self) private var app

	var body: some View {
		Group {
			if let text = app.toastText {
				HStack(spacing: 10) {
					Icon(name: app.toastFailed ? "alert" : "check").foregroundStyle(Th.yellow)
					Text(text).font(.jost(14, 500))
				}
				.foregroundStyle(Th.bg)
				.padding(.vertical, 10).padding(.leading, 12).padding(.trailing, 16)
				.background(Th.ink)
				.shadow(color: .black.opacity(0.3), radius: 28, y: 14)
				.transition(.opacity.combined(with: .offset(y: 12)))
				.padding(.bottom, 24)
			}
		}
		.animation(Th.easeOut(0.3), value: app.toastText)
		.allowsHitTesting(false)
	}
}
