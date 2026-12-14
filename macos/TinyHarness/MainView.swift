// The signed-in window: sessions on the left, the open one on the right, and the composer below it.
import SwiftUI

struct MainView: View {
	@Environment(AppModel.self) private var app
	@State private var modelMenu = Fixture.menu

	var body: some View {
		HStack(spacing: 0) {
			Sidebar().frame(width: 272)
			SessionColumn(session: app.current, modelMenu: $modelMenu)
				.id(ObjectIdentifier(app.current))
		}
		.overlayPreferenceValue(ChipAnchor.self) { anchor in
			GeometryReader { proxy in
				if modelMenu, let anchor {
					let rect = proxy[anchor]
					ZStack(alignment: .bottomLeading) {
						Color.clear.contentShape(Rectangle()).onTapGesture { modelMenu = false }
						ModelMenu(session: app.current) { modelMenu = false }
							.offset(x: rect.minX, y: rect.minY - 8 - proxy.size.height)
							.transition(.opacity.combined(with: .offset(y: 4)))
					}
				}
			}
			.animation(Th.ease(0.15), value: modelMenu)
		}
		.overlay {
			if app.showingClaude && app.connected {
				ZStack {
					Th.scrim.contentShape(Rectangle()).onTapGesture { app.showingClaude = false }
					ClaudeSheet()
				}
				.onExitCommand { app.showingClaude = false }
				.transition(.opacity)
			}
		}
		.animation(Th.ease(0.2), value: app.showingClaude && app.connected)
		.overlay(alignment: .bottom) { Toast() }
	}
}

// ---- The sidebar ----

struct Sidebar: View {
	@Environment(AppModel.self) private var app

	private var groups: [(key: String, project: Project?, rows: [SessionRow])] {
		var order: [String] = []
		var rows: [String: [SessionRow]] = [:]
		for session in app.sessions {
			let project = app.projects.first { $0.id == session.projectId }
			if project?.archived == true && session.id != app.current.id { continue }
			let key = project?.id ?? ""
			if rows[key] == nil { order.append(key) }
			rows[key, default: []].append(session)
		}
		return order.map { key in (key, app.projects.first { $0.id == key }, rows[key]!) }
	}

	var body: some View {
		VStack(spacing: 0) {
			// The window's buttons sit here.
			Color.clear.frame(height: 40)
			SideLink(title: "New session", hint: "⌘N") {
				Icon(name: "plus", size: 18, weight: 2.4).foregroundStyle(Th.white).background(Th.red)
			} action: { app.open(nil, projectId: app.current.projectId) }
			.padding(.horizontal, 10).padding(.bottom, 10)

			ScrollView {
				LazyVStack(alignment: .leading, spacing: 0) {
					if app.sessions.isEmpty {
						Text("Your sessions appear here.").font(.jost(13.5)).foregroundStyle(Th.ink3).padding(.horizontal, 4).padding(.vertical, 14)
					}
					ForEach(Array(groups.enumerated()), id: \.element.key) { index, group in
						GroupLabel(project: group.project).padding(.top, index == 0 ? 8 : 32)
						ForEach(group.rows) { row in SessionRowView(row: row) }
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
	@ViewBuilder let mark: () -> Mark
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			HStack(spacing: 10) {
				mark()
				Text(title).font(.jost(15, 550))
				Spacer(minLength: 0)
			}
			.padding(.horizontal, 8).frame(height: 38)
			.background(hover ? Th.fill : .clear)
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

private struct SessionRowView: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow
	@State private var hover = false
	@State private var name = ""
	@FocusState private var editing: Bool

	var body: some View {
		let selected = app.current.id == row.id
		HStack(spacing: 10) {
			if app.renaming == row.id {
				TextField("New session", text: $name)
					.textFieldStyle(.plain).font(.jost(14, 500)).foregroundStyle(Th.ink)
					.padding(.horizontal, 6).frame(height: 26).background(Th.surface).edge()
					.padding(.leading, -6)
					.focused($editing)
					.onAppear { name = row.title; editing = true }
					.onSubmit { Task { await app.rename(row.id, to: name) } }
					.onExitCommand { app.renaming = nil }
					.onChange(of: editing) { if !editing, app.renaming == row.id { Task { await app.rename(row.id, to: name) } } }
			} else {
				Text(Words.title(row.title)).lineLimit(1).truncationMode(.tail)
			}
			Spacer(minLength: 0)
			if row.running { Morph(size: 10, edged: selected).padding(.trailing, 2) }
			else if app.hasDraft(row.id) { Text("draft").font(Font(Fonts.nsFont("Jost", 12, 400, slanted: true))) }
		}
		.font(.jost(14, selected ? 600 : 400))
		.foregroundStyle(selected ? Th.black : hover ? Th.ink : Th.ink2)
		.padding(.horizontal, 8).frame(height: 36)
		.background(selected ? Th.yellow : hover ? Th.fill : .clear)
		.contentShape(Rectangle())
		.padding(.horizontal, -2)
		.onHover { hover = $0 }
		.onTapGesture { if app.renaming != row.id { app.open(row.id) } }
		.help(Words.title(row.title))
		.contextMenu {
			Button("Rename") { app.renaming = row.id }
			Button("Open in Browser") { NSWorkspace.shared.open(URL(string: "/s/\(row.id)", relativeTo: app.api.base)!) }
			Divider()
			Button("Delete…", role: .destructive) { Task { await app.delete(row.id) } }
		}
	}
}

private struct Meter: View {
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

	var body: some View {
		let profile = app.me?.profile
		let state = app.claudeState
		Menu {
			Section(profile?.email ?? "") {
				Button(state == "connected" ? "Claude Plan…" : state == "ended" ? "Reconnect Claude…" : "Connect Claude…") { app.openClaude() }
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
	@Binding var modelMenu: Bool

	var body: some View {
		VStack(spacing: 0) {
			Header(session: session)
			TranscriptView(session: session)
			Dock(session: session, modelMenu: $modelMenu)
		}
		.background(Th.bg)
	}
}

private struct Header: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel

	var body: some View {
		let row = app.sessions.first { $0.id == session.id }
		HStack(spacing: 10) {
			if let project = app.project {
				Text(project.name).font(.jost(14)).foregroundStyle(Th.ink2).lineLimit(1)
				Text("/").font(.jost(16.5)).foregroundStyle(Th.ink3)
			}
			Text(session.id == nil ? "New session" : Words.title(row?.title))
				.font(.jost(16.5, 600)).tracking(-0.25).lineLimit(1)
				.id(row?.title)
				.transition(.opacity.animation(Th.ease(0.5)))
			if session.running && session.ready { Morph(size: 10) }
			Spacer(minLength: 0)
			if let id = session.id {
				Menu {
					Button("Rename") { app.renaming = id }
					Button("Open in Browser") { app.openInBrowser() }
					Divider()
					Button("Delete…", role: .destructive) { Task { await app.delete(id) } }
				} label: {
					Icon(name: "more").foregroundStyle(Th.ink2).frame(width: 32, height: 32).contentShape(Rectangle())
				}
				.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
				.help("Session options")
			}
		}
		.padding(.leading, 28).padding(.trailing, 12)
		.frame(height: 54)
		.background(Th.bg)
		.overlay(alignment: .bottom) { Rectangle().fill(Th.line).frame(height: 1) }
	}
}

// ---- The welcome: a small poster of the three shapes ----

struct WelcomeView: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	@State private var composed = false
	@State private var hovered: String?

	static let ideas = [
		("circle", "Build a tiny web page and show me a screenshot"),
		("square", "Clone a GitHub repo and run its tests"),
		("triangle", "Write a Python script that charts some data"),
	]

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			ZStack(alignment: .topLeading) {
				Circle().fill(Th.blue).frame(width: 116, height: 116)
					.offset(y: hovered == "circle" ? -6 : 0)
					.compose(composed, from: CGSize(width: -24, height: 0), delay: 0)
				Rectangle().fill(Th.red).frame(width: 76, height: 76)
					.rotationEffect(.degrees(hovered == "square" ? -8 : 0))
					.offset(x: 88, y: 40)
					.compose(composed, from: CGSize(width: 0, height: -24), delay: 0.07)
				Triangle().fill(Th.yellow).frame(width: 88, height: 76)
					.offset(x: 172, y: hovered == "triangle" ? 32 : 40)
					.compose(composed, from: CGSize(width: 24, height: 0), delay: 0.14)
				Rectangle().fill(Th.ink).frame(width: composed ? 264 : 0, height: 8).offset(y: 124)
					.opacity(composed ? 1 : 0)
					.animation(Th.easeOut(0.7).delay(0.2), value: composed)
			}
			.frame(width: 264, height: 132, alignment: .topLeading)
			.animation(Th.spring(0.4), value: hovered)
			.padding(.bottom, 36)
			.accessibilityHidden(true)

			Headline(text: "what should the agent work on?", size: 46, tracking: -0.04)
				.padding(.bottom, 12)
			if let setup = session.setup, !setup.repo.isEmpty {
				HStack(spacing: 8) {
					Image("github").resizable().frame(width: 14, height: 14)
					Text(setup.repo).lineLimit(1)
					if !setup.branch.isEmpty { Text(setup.branch).fontWeight(.semibold).lineLimit(1) }
				}
				.font(.jost(14)).foregroundStyle(Th.ink2)
				.padding(.bottom, 18)
			}
			if app.project == nil {
				Text("Each session is its own Linux machine with Node, Python, git, and Chromium. Its files are kept between turns.")
					.font(.jost(15.5)).foregroundStyle(Th.ink2)
					.frame(maxWidth: 440, alignment: .leading)
					.fixedSize(horizontal: false, vertical: true)
					.padding(.bottom, 28)
			}
			if app.connected {
				if app.project == nil {
					HStack(spacing: 12) {
						ForEach(Self.ideas, id: \.0) { shape, text in
							IdeaButton(shape: shape, text: text, hovered: $hovered) { session.draft = text }
						}
					}
				}
			} else {
				ConnectCard()
			}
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

private struct IdeaButton: View {
	let shape: String
	let text: String
	@Binding var hovered: String?
	let action: () -> Void

	var body: some View {
		let on = hovered == shape
		let color = shape == "circle" ? Th.blue : shape == "square" ? Th.red : Th.yellow
		Button(action: action) {
			VStack(alignment: .leading, spacing: 22) {
				Group {
					switch shape {
					case "circle": Circle().fill(on ? Th.white : Th.ink)
					case "square": Rectangle().fill(on ? Th.white : Th.ink)
					default: Triangle().fill(on ? Th.black : Th.ink)
					}
				}
				.frame(width: 16, height: 16)
				Spacer(minLength: 0)
				Text(text).font(.jost(14.5, 500)).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
			}
			.foregroundStyle(on ? (shape == "triangle" ? Th.black : Th.white) : Th.ink)
			.padding(14)
			.frame(maxWidth: .infinity, minHeight: 104, alignment: .topLeading)
			.background(on ? color : .clear)
			.edge()
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hovered = $0 ? shape : (hovered == shape ? nil : hovered) }
		.animation(Th.ease(0.15), value: on)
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
				Text(ended ? "Your Claude connection ended. Sign in again to keep working." : "Sessions run on your Pro or Max plan. It takes a minute, once, in your browser.")
					.font(.jost(13.5)).foregroundStyle(Th.ink2)
			}
			Spacer(minLength: 0)
			PrimaryButton(title: ended ? "Reconnect" : "Connect") { app.openClaudeInBrowser() }
		}
		.padding(16).background(Th.surface).edge()
	}
}

// The connected plan, as the page's Claude dialog shows it: how much of its limits is used, when it was connected,
// and Disconnect. Connecting runs in the browser, so this sheet only ever shows a connected plan.
private struct ClaudeSheet: View {
	@Environment(AppModel.self) private var app
	@State private var hoverDisconnect = false

	private func day(_ ms: Double?) -> String {
		guard let ms else { return "" }
		return Date(timeIntervalSince1970: ms / 1000).formatted(.dateTime.month(.wide).day().year())
	}

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			HStack(alignment: .top) {
				Icon(name: "spark").foregroundStyle(Th.white).frame(width: 36, height: 36).background(Th.red)
				Spacer()
				Button { app.showingClaude = false } label: {
					Icon(name: "x").foregroundStyle(Th.ink2).frame(width: 32, height: 32).contentShape(Rectangle())
				}
				.buttonStyle(.plain)
				.help("Close")
				.offset(x: 2, y: -4)
			}
			.padding(.bottom, 18)
			Text("claude is connected").font(.jost(22, 700)).tracking(-0.66).padding(.bottom, 8)
			Text("Every session runs on your plan. What the agent does counts toward your plan's limits, as Claude Code on your computer would.")
				.font(.jost(14)).lineSpacing(3).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
			if !app.usage.isEmpty {
				VStack(spacing: 14) { ForEach(app.usage, id: \.name) { Meter(name: $0.name, percent: $0.percent) } }
					.padding(.top, 20).padding(.bottom, 2)
			}
			Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
				row("Plan", "Your Claude plan")
				Rectangle().fill(Th.line).frame(height: 1).gridCellUnsizedAxes(.horizontal)
				row("Connected", day(app.me?.claude?.connectedAt))
				Rectangle().fill(Th.line).frame(height: 1).gridCellUnsizedAxes(.horizontal)
				row("Good until", day(app.me?.claude?.expiresAt))
			}
			.edge()
			.padding(.top, 18)
			HStack(spacing: 8) {
				Button { Task { await app.disconnectClaude() } } label: {
					Text("Disconnect").font(.jost(14, 600)).foregroundStyle(Th.danger)
						.padding(.horizontal, 14).frame(height: 34)
						.background(hoverDisconnect ? Th.dangerSoft : .clear)
						.contentShape(Rectangle())
				}
				.buttonStyle(.plain)
				.onHover { hoverDisconnect = $0 }
				Spacer()
				PrimaryButton(title: "Done") { app.showingClaude = false }
					.keyboardShortcut(.defaultAction)
			}
			.padding(.top, 22)
		}
		.padding(.horizontal, 22).padding(.top, 20).padding(.bottom, 18)
		.frame(width: 420)
		.background(Th.bg)
		.edge()
		.overlay(alignment: .top) { Th.red.frame(height: 10) }
		.compositingGroup()
		.shadow(color: .black.opacity(0.3), radius: 28, y: 14)
	}

	private func row(_ name: String, _ value: String) -> some View {
		GridRow {
			Text(name).font(.jost(14)).foregroundStyle(Th.ink3).padding(.horizontal, 14).padding(.vertical, 9)
			Text(value).font(.jost(14, 500)).padding(.horizontal, 14).padding(.vertical, 9)
				.frame(maxWidth: .infinity, alignment: .leading)
		}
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
