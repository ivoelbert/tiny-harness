// MCP connections, as the page's public/connections.js: the account's and each project's servers, the dialog that
// connects and adds them, the composer's chip with a switch per server for the open session, and the marks that show
// a server wherever the app names it. Signing in to a server runs in the system's browser sheet and ends at the app,
// which finishes it with its own sign-in (README, "Mac app").
import AppKit
import AuthenticationServices
import SwiftUI

@MainActor @Observable
final class MCP {
	// A session's connections: the servers it may use, by name (`on`), or every usable server but these (`off`).
	// Project sessions name theirs; sessions without a project opt out (connections() in src/session.ts).
	enum Choice: Equatable {
		case on([String])
		case off([String])

		init(_ json: Any?) {
			let object = json as? [String: Any] ?? [:]
			if let on = object["on"] as? [String] { self = .on(on) } else { self = .off(object["off"] as? [String] ?? []) }
		}

		var json: [String: Any] {
			switch self {
			case .on(let names): return ["on": names]
			case .off(let names): return ["off": names]
			}
		}

		func allows(_ name: String) -> Bool {
			switch self {
			case .on(let names): names.contains(name)
			case .off(let names): !names.contains(name)
			}
		}

		// Switches one server, keeping the kind of choice the session has.
		func toggled(_ name: String) -> Choice {
			switch self {
			case .on(let names): .on(names.contains(name) ? names.filter { $0 != name } : names + [name])
			case .off(let names): .off(names.contains(name) ? names.filter { $0 != name } : names + [name])
			}
		}
	}

	// Each project's servers, by project ID, once something asked for them. The account's are AppModel.servers.
	var byProject: [String: [Server]] = [:]
	// Whether the composer's menu of switches is open (ConnectionsMenuLayer).
	var menuOpen = false

	@ObservationIgnored private unowned let app: AppModel
	@ObservationIgnored private var sessions: [ObjectIdentifier: SessionConnections] = [:]
	// The latest list request of each scope ("" is the account). An older answer that arrives late is dropped.
	@ObservationIgnored private var requests: [String: UUID] = [:]
	@ObservationIgnored private var loadingScopes: Set<String> = []
	@ObservationIgnored private let sheet = ProviderSheet()

	init(app: AppModel) {
		self.app = app
	}

	// Signing out forgets every project's servers and each session's choice, so another account starts clean.
	func reset() {
		byProject = [:]
		menuOpen = false
		sessions = [:]
		requests = [:]
	}

	// ---- Servers ----

	// The account's servers that sessions can use, for the sidebar's count.
	var usableCount: Int { app.servers.filter(\.usable).count }

	func servers(for scope: String?) -> [Server] {
		guard let scope else { return app.servers }
		return byProject[scope] ?? []
	}

	func load(_ scope: String?) async throws {
		#if DEBUG
		if Fixture.active {
			if let scope { byProject[scope] = Fixture.servers }
			return
		}
		#endif
		let key = scope ?? ""
		let ticket = UUID()
		requests[key] = ticket
		let servers = try await app.api.get("/mcp\(Self.query(scope))", as: [Server].self)
		guard requests[key] == ticket else { return }
		if let scope { byProject[scope] = servers } else { app.servers = servers }
		if let current = app.current { retitle(current) }
	}

	// Loads a project's servers the first time a session or the composer needs them.
	func ensure(_ scope: String?) async {
		guard let scope, byProject[scope] == nil, !loadingScopes.contains(scope) else { return }
		loadingScopes.insert(scope)
		defer { loadingScopes.remove(scope) }
		do { try await load(scope) } catch is SignedOut {} catch {
			if !Task.isCancelled { app.toast(error.localizedDescription, failed: true) }
		}
	}

	// Signs in to a server at its provider, in the system's browser sheet, then refreshes that scope's servers.
	func signIn(_ name: String, project: String?, region: String?) async throws {
		_ = try await connect(name, project: project, region: region)
	}

	// The same, answering the server's title for the notice that says it is connected. `{"native": true}` marks the
	// sign-in's state as the app's, so the callback page hands the provider's answer to tinyharness://oauth instead of
	// finishing it with a cookie the sheet does not have. The app finishes it with its own sign-in, and the Worker
	// accepts it only for the account whose pending sign-in has that state.
	func connect(_ name: String, project: String?, region: String?) async throws -> String {
		var body: [String: Any] = ["native": true]
		if let region { body["region"] = region }
		let started = try await app.api.object("POST", "/mcp/\(name)/signin\(Self.query(project))", body)
		guard let address = started["url"] as? String, let page = URL(string: address), page.scheme == "https" else {
			throw APIError(message: "The provider did not return a secure sign-in page.")
		}
		let back = try await sheet.open(page)
		guard let parts = URLComponents(url: back, resolvingAgainstBaseURL: false), parts.host == "oauth", let query = parts.percentEncodedQuery, !query.isEmpty else {
			throw APIError(message: "The sign-in could not be finished. Start it again from Connections.")
		}
		let finished = try await app.api.object("POST", "/oauth/finish\(Self.query(project))", ["query": query])
		try? await load(project)
		return finished["title"] as? String ?? finished["server"] as? String ?? name
	}

	func signOut(_ name: String, project: String?) async throws {
		try await app.api.call("POST", "/mcp/\(name)/signout\(Self.query(project))")
		try await load(project)
	}

	func remove(_ name: String, project: String?) async throws {
		try await app.api.call("DELETE", "/mcp/\(name)\(Self.query(project))")
		try await load(project)
	}

	// The path holds the name as the person typed it; the Worker stores the server under a key made from it.
	func save(title: String, url: String, headers: [String: String], tools: [String]?, project: String?) async throws {
		let path = title.addingPercentEncoding(withAllowedCharacters: Self.component) ?? title
		let body: [String: Any] = ["url": url, "headers": headers, "tools": tools.map { $0 as Any } ?? NSNull()]
		try await app.api.call("PUT", "/mcp/\(path)\(Self.query(project))", body)
		try await load(project)
	}

	// The name a server shows: the one it has in the session's scope, then the account's, then any project's.
	func title(of name: String, for session: SessionModel) -> String {
		let lists = [servers(for: scope(of: session)), app.servers] + Array(byProject.values)
		for list in lists { if let server = list.first(where: { $0.name == name }) { return server.shownTitle } }
		return name
	}

	// Calls drawn before their scope's servers loaded show the server's key. They take its name once it is known.
	func retitle(_ session: SessionModel) {
		for i in session.items.indices where session.items[i].kind == .steps {
			for j in session.items[i].steps.indices where session.items[i].steps[j].kind == .mcp {
				let shown = title(of: session.items[i].steps[j].server, for: session)
				if session.items[i].steps[j].title != shown { session.items[i].steps[j].title = shown }
			}
		}
	}

	// encodeURIComponent's characters.
	static let component = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()")
	static func query(_ scope: String?) -> String {
		scope.map { "?project=\($0.addingPercentEncoding(withAllowedCharacters: component) ?? $0)" } ?? ""
	}

	// ---- One session's connections ----

	// The project whose connections a session uses: a new session's project, or the one it started in.
	func scope(of session: SessionModel) -> String? {
		session.id == nil ? session.projectId : session.scope
	}

	func connections(of session: SessionModel) -> SessionConnections {
		let key = ObjectIdentifier(session)
		if let entry = sessions[key], entry.session === session { return entry }
		sessions = sessions.filter { $0.value.session != nil }
		let entry = SessionConnections(session)
		sessions[key] = entry
		return entry
	}

	func usable(for session: SessionModel) -> [Server] {
		servers(for: scope(of: session)).filter(\.usable)
	}

	func enabled(for session: SessionModel) -> [Server] {
		let choice = connections(of: session).choice
		return usable(for: session).filter { choice.allows($0.name) }
	}

	func enabledTitles(for session: SessionModel) -> [String] {
		enabled(for: session).map(\.shownTitle)
	}

	func isLoading(_ session: SessionModel) -> Bool {
		connections(of: session).loading
	}

	// Switches a connection on or off. A new session applies its choice when it is created. Saves run one at a time
	// and each sends the choice it was made with, so quick changes reach the Worker in order; a failed one goes back.
	func toggle(_ name: String, for session: SessionModel) {
		let entry = connections(of: session)
		let choice = entry.choice.toggled(name)
		entry.choice = choice
		guard let id = session.id else { return }
		let previous = entry.saving
		entry.inFlight += 1
		entry.saving = Task { [app = self.app] in
			_ = await previous?.value
			defer { entry.inFlight -= 1 }
			do {
				let answer = try await app.api.object("PUT", "/sessions/\(id)/mcp", choice.json)
				entry.saved = Choice(answer)
				return true
			} catch {
				if entry.choice == choice { entry.choice = entry.saved }
				if !(error is SignedOut) { app.toast(error.localizedDescription, failed: true) }
				return false
			}
		}
	}

	// Waits for the switches still saving. False when the last of them failed, so the message is not sent with
	// connections the person did not choose.
	func waitForSaves(_ session: SessionModel) async -> Bool {
		let entry = connections(of: session)
		guard let saving = entry.saving else { return true }
		if await saving.value { return true }
		if entry.saving == saving { entry.saving = nil }
		return false
	}

	// What POST /sessions takes from the choice: a project session names the servers left on, and only when some
	// were switched off, so that it otherwise starts with whatever the project has when it is created. A session
	// without a project names those switched off.
	func creationFields(for session: SessionModel) -> [String: Any] {
		guard case .off(let off) = connections(of: session).choice else { return [:] }
		if session.projectId != nil { return off.isEmpty ? [:] : ["connections": enabled(for: session).map(\.name)] }
		return ["off": off]
	}

	// POST /sessions answered. A project session now names exactly the servers it started with.
	func created(_ session: SessionModel, view: [String: Any]) {
		let entry = connections(of: session)
		entry.loading = false
		if let setup = view["setup"] as? [String: Any] {
			session.scope = setup["scope"] as? String
			entry.choice = .on(setup["connections"] as? [String] ?? [])
		}
		entry.saved = entry.choice
	}

	// GET /sessions/<id> answered for an opened session: its choice, and the scope its servers come from. A switch
	// flipped while it loaded wins over what the Worker had before.
	func loaded(session: SessionModel, view: [String: Any]) {
		let entry = connections(of: session)
		entry.loading = false
		if entry.inFlight == 0 && entry.choice == entry.saved {
			entry.choice = Choice(view["connections"])
			entry.saved = entry.choice
		}
		retitle(session)
		Task { await ensure(scope(of: session)) }
	}
}

// What the app keeps for one session's connections. MCP holds one for each SessionModel it was asked about.
@MainActor @Observable
final class SessionConnections {
	var choice: MCP.Choice = .off([])
	// What the Worker last confirmed, which a failed save goes back to.
	var saved: MCP.Choice = .off([])
	// An opened session's choice is unknown until GET /sessions/<id> answers. The chip waits for it.
	var loading: Bool
	@ObservationIgnored var saving: Task<Bool, Never>?
	@ObservationIgnored var inFlight = 0
	@ObservationIgnored weak var session: SessionModel?

	init(_ session: SessionModel) {
		self.session = session
		loading = session.id != nil
	}
}

// The provider's sign-in page, in the system's browser sheet. The provider sends the sheet to the harness's
// /oauth/callback, its registered address, and that page sends a sign-in the app started on to tinyharness://oauth,
// where the sheet ends with what the provider answered.
@MainActor
final class ProviderSheet: NSObject, ASWebAuthenticationPresentationContextProviding {
	struct Cancelled: Error {}

	private var session: ASWebAuthenticationSession?

	nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
		MainActor.assumeIsolated { NSApp.keyWindow ?? NSApp.windows.first ?? ASPresentationAnchor() }
	}

	func open(_ page: URL) async throws -> URL {
		// A second sheet would replace the first, which then never ends.
		if session != nil { throw APIError(message: "Finish the sign-in that is already open first.") }
		let failed = APIError(message: "The sign-in page could not open. Try again.")
		let back: URL = try await withCheckedThrowingContinuation { continuation in
			let session = ASWebAuthenticationSession(url: page, callback: .customScheme("tinyharness")) { url, error in
				if let url { continuation.resume(returning: url) }
				else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { continuation.resume(throwing: Cancelled()) }
				else { continuation.resume(throwing: failed) }
			}
			session.presentationContextProvider = self
			self.session = session
			if !session.start() { continuation.resume(throwing: failed) }
		}
		session = nil
		return back
	}
}

// A server's mark: a yellow square with its logo when the app has one, otherwise its first letter (markOf in
// public/connections.js). In a menu row under the pointer it turns to paper, as the page's does.
struct ServerMark: View {
	static let logos: Set<String> = ["github", "slack", "posthog", "datadog"]
	let name: String
	let title: String
	var size: CGFloat = 22
	var hover = false

	var body: some View {
		let large = size > 30
		Group {
			if Self.logos.contains(name) {
				Image(name).renderingMode(.template).resizable().scaledToFit().frame(width: large ? 18 : 13, height: large ? 18 : 13)
			} else {
				Text(title.prefix(1).uppercased()).font(.jost(large ? 15 : 11.5, 700))
			}
		}
		.foregroundStyle(hover ? Th.ink : Th.black)
		.frame(width: size, height: size)
		.background(hover ? Th.bg : Th.yellow)
		.accessibilityHidden(true)
	}
}

// ---- The composer's chip and its menu of switches ----

struct ConnectionsAnchor: PreferenceKey {
	static let defaultValue: Anchor<CGRect>? = nil
	static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = value ?? nextValue() }
}

// Which connections the open session uses, and the way to switch them. A new session in a project with nothing
// connected offers to add a connection instead.
struct ConnectionsChip: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	@State private var hover = false

	var body: some View {
		let mcp = app.mcp!
		let usable = mcp.usable(for: session)
		let on = mcp.enabled(for: session)
		let source = app.projects.first { $0.id == mcp.scope(of: session) }
		if !usable.isEmpty && !mcp.isLoading(session) {
			Button { mcp.menuOpen.toggle() } label: {
				HStack(spacing: 6) {
					Icon(name: "plug", size: 16)
					Text(Self.label(on: on, usable: usable)).font(.jost(13.5, 500)).lineLimit(1).truncationMode(.tail)
					Icon(name: "chevron-down", size: 14).foregroundStyle(Th.ink3)
				}
				.foregroundStyle(on.isEmpty ? Th.ink3 : Th.ink)
				.padding(.horizontal, 8).frame(height: 30)
				.background(hover || mcp.menuOpen ? Th.fill : .clear)
				.contentShape(Rectangle())
			}
			.buttonStyle(.plain)
			.onHover { hover = $0 }
			.disabled(session.sending)
			.anchorPreference(key: ConnectionsAnchor.self, value: .bounds) { $0 }
			.help(on.isEmpty ? "The agent can use no connections in this session" : "The agent can use \(on.map(\.shownTitle).joined(separator: ", ")) in this session")
			.onDisappear { mcp.menuOpen = false }
		} else if let source, mcp.byProject[source.id] != nil, usable.isEmpty, session.id == nil, !session.sending {
			Chip(title: "Add connection", icon: "plug", dim: true) { app.dialog = .connections(source.id) }
		}
	}

	static func label(on: [Server], usable: [Server]) -> String {
		if on.isEmpty { return "Connections off" }
		if on.count == usable.count { return usable.count == 1 ? usable[0].shownTitle : "\(usable.count) connections" }
		return "\(on.count) of \(usable.count) connections"
	}
}

// Where the menu opens: above the chip, over everything, with a click anywhere else closing it. MainView hosts it
// with `.overlayPreferenceValue(ConnectionsAnchor.self) { ConnectionsMenuLayer(anchor: $0) }`, as it hosts ModelMenu.
struct ConnectionsMenuLayer: View {
	@Environment(AppModel.self) private var app
	let anchor: Anchor<CGRect>?

	var body: some View {
		GeometryReader { proxy in
			if app.mcp.menuOpen, let anchor {
				let rect = proxy[anchor]
				ZStack(alignment: .bottomLeading) {
					Color.clear.contentShape(Rectangle()).onTapGesture { app.mcp.menuOpen = false }
					ConnectionsMenu(session: app.current) { app.mcp.menuOpen = false }
						.offset(x: rect.minX, y: rect.minY - 8 - proxy.size.height)
						.transition(.opacity.combined(with: .offset(y: 4)))
				}
			}
		}
		.animation(Th.ease(0.15), value: app.mcp.menuOpen)
		.onChange(of: ObjectIdentifier(app.current)) { app.mcp.menuOpen = false }
	}
}

// A switch for each usable server of the session's scope. A switch that is on is the person's blue.
struct ConnectionsMenu: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	let close: () -> Void

	var body: some View {
		let mcp = app.mcp!
		let on = Set(mcp.enabled(for: session).map(\.name))
		let source = app.projects.first { $0.id == mcp.scope(of: session) }
		VStack(alignment: .leading, spacing: 0) {
			MenuLabel(text: "\(source?.name ?? "Account") connections in this session")
			ScrollView {
				VStack(spacing: 0) {
					ForEach(mcp.usable(for: session)) { server in
						let enabled = on.contains(server.name)
						PaperRow(muted: !enabled) { mcp.toggle(server.name, for: session) } label: { hover in
							ServerMark(name: server.name, title: server.shownTitle, hover: hover)
							Text(server.shownTitle).font(.jost(14, enabled ? 600 : 400)).lineLimit(1).truncationMode(.tail)
							Spacer(minLength: 0)
							OnSwitch(on: enabled)
						}
						.accessibilityAddTraits(.isToggle)
						.accessibilityValue(enabled ? "On" : "Off")
					}
				}
			}
			.frame(maxHeight: 320)
			.fixedSize(horizontal: false, vertical: true)
			Text("Switch off connections when the agent reads content you don’t trust.")
				.font(.jost(12.5)).lineSpacing(2).foregroundStyle(Th.ink3)
				.fixedSize(horizontal: false, vertical: true)
				.padding(.horizontal, 10).padding(.top, 8).padding(.bottom, 6)
			Rectangle().fill(Th.ink).frame(height: 2).padding(.horizontal, -6).padding(.vertical, 6)
			PaperRow { close(); app.dialog = .connections(source?.id) } label: { _ in
				Icon(name: "plug")
				Text("Manage connections").font(.jost(14))
			}
		}
		.padding(6)
		.frame(width: 288)
		.foregroundStyle(Th.ink)
		.cutPaper()
		.onExitCommand(perform: close)
	}
}

// A menu's lowercase label, as the page's .menu-label.
private struct MenuLabel: View {
	let text: String
	var body: some View {
		Text(text.lowercased()).font(.jost(12.5, 600)).lineLimit(2)
			.fixedSize(horizontal: false, vertical: true)
			.padding(.horizontal, 10).padding(.vertical, 6)
	}
}

// A row of a menu cut from paper: ink under the pointer, with the words in paper. `muted` is a switch that is off.
private struct PaperRow<Label: View>: View {
	var muted = false
	let action: () -> Void
	let label: (Bool) -> Label
	@State private var hover = false

	init(muted: Bool = false, action: @escaping () -> Void, @ViewBuilder label: @escaping (Bool) -> Label) {
		self.muted = muted
		self.action = action
		self.label = label
	}

	var body: some View {
		Button(action: action) {
			HStack(spacing: 10) { label(hover) }
				.foregroundStyle(hover ? Th.bg : muted ? Th.ink2 : Th.ink)
				.padding(.horizontal, 10).padding(.vertical, 6).frame(minHeight: 34)
				.frame(maxWidth: .infinity, alignment: .leading)
				.background(hover ? Th.ink : .clear)
				.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
	}
}

// The page's .switch: a circle that slides along a square track, and the track turns blue when it is on.
private struct OnSwitch: View {
	let on: Bool
	var body: some View {
		Rectangle().fill(on ? Th.blueMark : Th.fillStrong)
			.frame(width: 30, height: 18)
			.overlay(alignment: .leading) {
				Circle().fill(Th.white).frame(width: 12, height: 12)
					.offset(x: on ? 15 : 3)
					.animation(Th.spring(0.25), value: on)
			}
			.animation(Th.ease(0.2), value: on)
			.accessibilityHidden(true)
	}
}

// ---- The connections dialog ----

struct RegionAnchor: PreferenceKey {
	static let defaultValue: Anchor<CGRect>? = nil
	static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = value ?? nextValue() }
}

// The account's connections (nil) or one project's: the built-in servers with one button each, the person's own
// servers, and a form to add one. As the page's #mcp dialog.
struct ConnectionsSheet: View {
	@Environment(AppModel.self) private var app
	let projectId: String?

	@State private var notice: String?
	@State private var error: String?
	@State private var loading = false
	// The server whose sign-in sheet is open, and the one signing out or being removed.
	@State private var opening: String?
	@State private var busy: String?
	// The server whose regions are on show.
	@State private var regionsFor: String?
	@State private var adding = false
	@State private var token = false
	@State private var url = ""
	@State private var name = ""
	// The name last filled in from the address. A name that differs from it was typed, and stays.
	@State private var filled = ""
	@State private var tools = ""
	@State private var header = "Authorization"
	@State private var value = ""
	@State private var saving = false
	@State private var missing: Set<String> = []
	// Counts the times the dialog opened, so an answer for an earlier opening changes nothing.
	@State private var generation = 0

	private var project: Project? { app.projects.first { $0.id == projectId } }
	private var servers: [Server] { app.mcp.servers(for: projectId) }

	var body: some View {
		DialogCard {
			ScrollViewReader { scroller in
				VStack(alignment: .leading, spacing: 0) {
					HStack(alignment: .top, spacing: 16) {
						VStack(alignment: .leading, spacing: 8) {
							// Unlike other headings, it keeps a project's name as written (#mcp-title on the page).
							Text(project.map { "\($0.name) · connections" } ?? "account connections")
								.font(.jost(22, 700)).tracking(-0.66).fixedSize(horizontal: false, vertical: true)
							Text(project == nil
								? "Sessions without a project use these services. Your GitHub account also lets you pick and clone repositories."
								: "New sessions in this project can use these services. Connect a different account in each project.")
								.font(.jost(14)).lineSpacing(3).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
						}
						.frame(maxWidth: .infinity, alignment: .leading)
						CloseButton { app.dialog = nil }.offset(x: 2, y: -4)
					}
					.padding(.leading, 24).padding(.trailing, 14).padding(.top, 20).padding(.bottom, 16)
					ScrollView {
						VStack(alignment: .leading, spacing: 14) {
							Color.clear.frame(height: 0).id("top")
							if let notice { McpBanner(text: notice, ok: true).transition(.opacity) }
							if let error { McpBanner(text: error, ok: false).transition(.opacity) }
							list
							addBox(scroller)
						}
						.padding(.horizontal, 24).padding(.top, 4).padding(.bottom, 24)
						.animation(Th.ease(0.2), value: notice)
						.animation(Th.ease(0.2), value: error)
					}
					.frame(maxHeight: 460)
					.fixedSize(horizontal: false, vertical: true)
				}
			}
			.overlayPreferenceValue(RegionAnchor.self) { regionLayer($0) }
		}
		.task(id: projectId) { await open() }
	}

	// ---- Opening ----

	private func open() async {
		generation += 1
		let ticket = generation
		resetForm()
		adding = false
		clearMessages()
		regionsFor = nil
		guard let projectId, app.mcp.byProject[projectId] == nil else { return }
		loading = true
		do { try await app.mcp.load(projectId) } catch is SignedOut {} catch {
			if ticket == generation && !Task.isCancelled { self.error = error.localizedDescription }
		}
		if ticket == generation { loading = false }
	}

	private func clearMessages() {
		notice = nil
		error = nil
	}

	// Shows how something ended in the dialog it started in, or as a toast once that dialog closed.
	private func report(_ text: String, failed: Bool, scope: String?, ticket: Int) {
		if app.dialog == .connections(scope) && ticket == generation {
			if failed { error = text } else { notice = text }
		} else {
			app.toast(text, failed: failed)
		}
	}

	// ---- The servers ----

	@ViewBuilder private var list: some View {
		let rows = servers
		if !rows.isEmpty || loading {
			VStack(spacing: 0) {
				ForEach(Array(rows.enumerated()), id: \.element.id) { index, server in
					if index > 0 { Rectangle().fill(Th.line).frame(height: 1) }
					row(server)
				}
				if rows.isEmpty {
					Text("Loading connections…").font(.jost(14)).foregroundStyle(Th.ink3)
						.padding(.vertical, 14).padding(.horizontal, 14)
						.frame(maxWidth: .infinity, alignment: .leading)
						.modifier(AppearsAfterAMoment())
				}
			}
			.edge()
		}
	}

	private func row(_ server: Server) -> some View {
		HStack(spacing: 14) {
			ServerMark(name: server.name, title: server.shownTitle, size: 34)
			VStack(alignment: .leading, spacing: 2) {
				HStack(alignment: .firstTextBaseline, spacing: 10) {
					Text(server.shownTitle).font(.jost(15, 600)).fixedSize(horizontal: false, vertical: true)
					if server.oauth.signedIn { ConnectedBadge() }
				}
				if server.builtin != nil { builtinDetails(server) } else { customDetails(server) }
			}
			.frame(maxWidth: .infinity, alignment: .leading)
			HStack(spacing: 4) { actions(server) }
		}
		.padding(.vertical, 12).padding(.leading, 14).padding(.trailing, 10)
	}

	// A built-in server has nothing to fill in: where it is connected, or that the deployment has not set it up.
	@ViewBuilder private func builtinDetails(_ server: Server) -> some View {
		if server.oauth.signedIn, let region = server.builtin?.regions?.first(where: { $0.url == server.url }) {
			Text(region.host).font(.jost(13)).foregroundStyle(Th.ink3).fixedSize(horizontal: false, vertical: true)
		}
		if !server.oauth.signedIn && server.builtin?.ready == false {
			let command = Text("npm run oauth-app \(server.name)").font(.mono(12)).foregroundColor(Th.ink2)
			(Text("Not set up on this deployment yet. Whoever runs it sets it up once with ") + command)
				.font(.jost(13)).foregroundStyle(Th.ink3)
				.fixedSize(horizontal: false, vertical: true)
				.textSelection(.enabled)
		}
	}

	// A server of the person's own: the address the agent calls it at and where it goes, then how it signs in and
	// which tools it allows. Long hosts and tool lists end in an ellipsis, with the whole line on hover.
	@ViewBuilder private func customDetails(_ server: Server) -> some View {
		let address = Text("mcp.internal/\(server.name)").font(.mono(12)).foregroundColor(Th.ink2)
		(address + Text(" · \(Self.host(server.url))"))
			.font(.jost(13)).foregroundStyle(Th.ink3).lineLimit(1).truncationMode(.tail)
			.help("mcp.internal/\(server.name) · \(server.url)")
		let facts = Self.facts(server)
		Text(facts).font(.jost(13)).foregroundStyle(Th.ink3).lineLimit(1).truncationMode(.tail).help(facts)
	}

	static func facts(_ server: Server) -> String {
		let signIn: String
		if server.oauth.signedIn { signIn = "Signed in through \(host(server.oauth.issuer))" }
		else if server.headerNames.isEmpty { signIn = "Not signed in" }
		else { signIn = "Token in \(server.headerNames.joined(separator: ", "))" }
		let tools = server.tools.map { "Tools: \($0.joined(separator: ", "))" } ?? "All tools"
		return "\(signIn) · \(tools)"
	}

	@ViewBuilder private func actions(_ server: Server) -> some View {
		if server.builtin != nil {
			signButton(server, in: "Connect", out: "Disconnect")
				.disabled(!server.oauth.signedIn && server.builtin?.ready == false)
		} else {
			signButton(server, in: "Sign in", out: "Sign out")
			RemoveServerButton(title: server.shownTitle) { remove(server) }.disabled(busy == server.name)
		}
	}

	// The address's host, as the page names a provider.
	static func host(_ address: String?) -> String {
		address.flatMap { URLComponents(string: $0)?.host }.flatMap { $0.isEmpty ? nil : $0 } ?? "the provider"
	}

	// Starts a sign-in at the server's provider, or forgets it. A provider with a server per region first asks where
	// the person uses it.
	private func signButton(_ server: Server, in signInTitle: String, out signOutTitle: String) -> some View {
		let signedIn = server.oauth.signedIn
		let opens = opening == server.name
		let regions = !signedIn && server.builtin?.regions != nil
		return PlainButton(title: opens ? "Opening" : signedIn ? signOutTitle : signInTitle, kind: signedIn ? .ghost : .secondary, busy: opens) {
			if regions {
				clearMessages()
				regionsFor = regionsFor == server.name ? nil : server.name
			} else {
				act(server, signIn: !signedIn, region: nil)
			}
		}
		// The browser sheet shows one sign-in at a time.
		.disabled(busy == server.name || (!signedIn && opening != nil))
		.anchorPreference(key: RegionAnchor.self, value: .bounds) { regionsFor == server.name ? $0 : nil }
	}

	private func act(_ server: Server, signIn: Bool, region: String?) {
		let scope = projectId
		let ticket = generation
		let title = server.shownTitle
		clearMessages()
		regionsFor = nil
		if signIn { opening = server.name } else { busy = server.name }
		Task {
			do {
				if signIn {
					let connected = try await app.mcp.connect(server.name, project: scope, region: region)
					report("\(connected) is connected.", failed: false, scope: scope, ticket: ticket)
				} else {
					try await app.mcp.signOut(server.name, project: scope)
					report("\(title) disconnected", failed: false, scope: scope, ticket: ticket)
				}
			} catch is ProviderSheet.Cancelled {
			} catch is SignedOut {
			} catch {
				report(error.localizedDescription, failed: true, scope: scope, ticket: ticket)
			}
			if signIn { opening = nil } else { busy = nil }
		}
	}

	private func remove(_ server: Server) {
		let title = server.shownTitle
		let alert = NSAlert()
		alert.messageText = "Remove \(title)?"
		alert.informativeText = "Its stored credential is deleted, and sessions can no longer use it."
		alert.addButton(withTitle: "Remove").hasDestructiveAction = true
		alert.addButton(withTitle: "Cancel")
		guard alert.runModal() == .alertFirstButtonReturn else { return }
		let scope = projectId
		let ticket = generation
		clearMessages()
		busy = server.name
		Task {
			do {
				try await app.mcp.remove(server.name, project: scope)
				report("\(title) removed", failed: false, scope: scope, ticket: ticket)
			} catch is SignedOut {
			} catch {
				report(error.localizedDescription, failed: true, scope: scope, ticket: ticket)
			}
			busy = nil
		}
	}

	// The menu of a provider's regions, under its Connect button, each shown by the address people open the provider
	// at. It opens above the button when there is no room below it in the dialog.
	@ViewBuilder private func regionLayer(_ anchor: Anchor<CGRect>?) -> some View {
		GeometryReader { proxy in
			if let name = regionsFor, let anchor, let server = servers.first(where: { $0.name == name }), let regions = server.builtin?.regions {
				let rect = proxy[anchor]
				let height = 12 + 30 + CGFloat(regions.count) * 34
				let below = rect.maxY + 6
				let above = rect.minY - 6 - height
				let y = below + height <= proxy.size.height || above < 10 ? below : above
				ZStack(alignment: .topLeading) {
					Color.clear.contentShape(Rectangle()).onTapGesture { regionsFor = nil }
					RegionMenu(server: server, regions: regions) { act(server, signIn: true, region: $0.id) }
						.offset(x: rect.maxX - 288, y: y)
						.transition(.opacity.combined(with: .offset(y: y == below ? -4 : 4)))
				}
			}
		}
		.animation(Th.ease(0.15), value: regionsFor)
	}

	// ---- Adding a server ----

	private func addBox(_ scroller: ScrollViewProxy) -> some View {
		VStack(alignment: .leading, spacing: 0) {
			AddServerSummary(open: adding) {
				let opens = !adding
				withAnimation(Th.ease(0.25)) { adding = opens }
				// The form opens below the list; bring it into view.
				if opens {
					Task {
						try? await Task.sleep(for: .milliseconds(60))
						withAnimation(Th.ease(0.3)) { scroller.scrollTo("form-end", anchor: .bottom) }
					}
				}
			}
			if adding {
				Rectangle().fill(Th.ink).frame(height: 2)
				form(scroller).transition(.opacity)
				Color.clear.frame(height: 0).id("form-end")
			}
		}
		.edge()
	}

	// The key the agent calls the server by, as toKey() in src/mcp.ts derives it: "GlideOS" becomes glideos.
	static func key(_ title: String) -> String {
		let letters: ClosedRange<Unicode.Scalar> = "a" ... "z"
		let digits: ClosedRange<Unicode.Scalar> = "0" ... "9"
		var out = ""
		for scalar in title.decomposedStringWithCompatibilityMapping.lowercased().unicodeScalars where !(0x300 ... 0x36F).contains(scalar.value) {
			if letters.contains(scalar) || digits.contains(scalar) { out.unicodeScalars.append(scalar) }
			else if !out.hasSuffix("-") { out.append("-") }
		}
		// It starts with a letter, and it is at most 32 characters long, with no hyphen at the end.
		while let first = out.unicodeScalars.first, !letters.contains(first) { out.removeFirst() }
		out = String(out.prefix(32))
		while out.hasSuffix("-") { out.removeLast() }
		return out
	}

	// A name from a server's address: its most specific part that is not a generic word, as "Glideapps" for
	// mcp.glideapps.dev.
	static func name(from address: String) -> String {
		guard let host = URLComponents(string: address.trimmingCharacters(in: .whitespaces))?.host?.lowercased() else { return "" }
		let label = host.split(separator: ".").dropLast().filter { !["mcp", "www", "api"].contains($0) }.last.map(String.init) ?? ""
		return label.prefix(1).uppercased() + label.dropFirst()
	}

	private func form(_ scroller: ScrollViewProxy) -> some View {
		let key = Self.key(name)
		return VStack(alignment: .leading, spacing: 14) {
			HStack(alignment: .top, spacing: 12) {
				VStack(alignment: .leading, spacing: 6) {
					FieldLabel(text: "URL")
					Field(placeholder: "https://example.com/mcp", text: $url, invalid: missing.contains("url"))
						.onSubmit { save(scroller) }
				}
				.frame(width: 312)
				VStack(alignment: .leading, spacing: 6) {
					FieldLabel(text: "Name")
					Field(placeholder: "Example", text: $name, invalid: missing.contains("name"))
						.onSubmit { save(scroller) }
				}
				.frame(maxWidth: .infinity)
			}
			.onChange(of: url) {
				missing.remove("url")
				guard name.isEmpty || name == filled else { return }
				filled = Self.name(from: url)
				name = filled
			}
			.onChange(of: name) {
				missing.remove("name")
				if name.count > 64 { name = String(name.prefix(64)) }
			}
			(Text("The agent reaches it at ") + Text("mcp.internal/\(key.isEmpty ? "example" : key)").font(.mono(12)).foregroundColor(Th.ink2))
				.font(.jost(12.5)).foregroundStyle(Th.ink3)
				.padding(.top, -4)
			VStack(alignment: .leading, spacing: 6) {
				FieldLabel(text: "Allowed tools", hint: "Optional")
				Field(placeholder: "All tools, or names separated by commas", text: $tools)
					.onSubmit { save(scroller) }
			}
			VStack(alignment: .leading, spacing: 12) {
				Button { withAnimation(Th.ease(0.2)) { token.toggle() } } label: {
					HStack(spacing: 6) {
						Icon(name: "chevron-right", size: 14).rotationEffect(.degrees(token ? 90 : 0))
						Text("Use a token in a header instead of OAuth").font(.jost(13))
					}
					.foregroundStyle(Th.ink2)
					.contentShape(Rectangle())
				}
				.buttonStyle(.plain)
				.accessibilityValue(token ? "Expanded" : "Collapsed")
				if token {
					HStack(alignment: .top, spacing: 12) {
						VStack(alignment: .leading, spacing: 6) {
							FieldLabel(text: "Header")
							Field(placeholder: "", text: $header)
						}
						VStack(alignment: .leading, spacing: 6) {
							FieldLabel(text: "Value")
							SecretField(placeholder: "Bearer …", text: $value)
								.onSubmit { save(scroller) }
						}
					}
					.transition(.opacity)
				}
			}
			HStack(spacing: 16) {
				Text("A server that uses OAuth needs nothing more. Save it, then sign in.")
					.font(.jost(12.5)).foregroundStyle(Th.ink3)
					.fixedSize(horizontal: false, vertical: true)
					.frame(maxWidth: .infinity, alignment: .leading)
				PrimaryButton(title: "Save server") { save(scroller) }
					.disabled(saving)
					.opacity(saving ? 0.6 : 1)
			}
		}
		.padding(.top, 16).padding(.horizontal, 14).padding(.bottom, 14)
	}

	private func resetForm() {
		url = ""
		name = ""
		filled = ""
		tools = ""
		header = "Authorization"
		value = ""
		token = false
		missing = []
	}

	private func save(_ scroller: ScrollViewProxy) {
		let address = url.trimmingCharacters(in: .whitespacesAndNewlines)
		let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
		missing = Set([address.isEmpty ? "url" : nil, title.isEmpty ? "name" : nil].compactMap { $0 })
		guard missing.isEmpty, !saving else { return }
		let allowed = tools.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
		let field = header.trimmingCharacters(in: .whitespacesAndNewlines)
		let headers: [String: String] = value.isEmpty ? [:] : [(field.isEmpty ? "Authorization" : field): value]
		let scope = projectId
		let ticket = generation
		saving = true
		Task {
			do {
				try await app.mcp.save(title: title, url: address, headers: headers, tools: allowed.isEmpty ? nil : allowed, project: scope)
				if ticket == generation && app.dialog == .connections(scope) {
					resetForm()
					withAnimation(Th.ease(0.25)) { adding = false }
					clearMessages()
				}
				report("\(title) saved", failed: false, scope: scope, ticket: ticket)
			} catch is SignedOut {
			} catch {
				report(error.localizedDescription, failed: true, scope: scope, ticket: ticket)
			}
			saving = false
			// The banner is above the list, where the form may have scrolled it out of view.
			withAnimation(Th.ease(0.3)) { scroller.scrollTo("top", anchor: .top) }
		}
	}
}

// A success or error banner at the top of the dialog, as the page's .banner-ok and .banner-error: a tint and a
// four-point bar down its left side, blue for what the person did and red for what failed.
private struct McpBanner: View {
	let text: String
	let ok: Bool

	var body: some View {
		let color = ok ? Th.blueMark : Th.danger
		HStack(alignment: .top, spacing: 10) {
			Icon(name: ok ? "check" : "alert").foregroundStyle(color).padding(.top, 1)
			Text(text).font(.jost(13.5)).foregroundStyle(Th.ink)
				.fixedSize(horizontal: false, vertical: true)
				.textSelection(.enabled)
				.frame(maxWidth: .infinity, alignment: .leading)
		}
		.padding(.vertical, 10).padding(.horizontal, 12).padding(.leading, 4)
		.background(ok ? Th.blueMark.opacity(0.1) : Th.dangerSoft)
		.overlay(alignment: .leading) { color.frame(width: 4) }
		.accessibilityElement(children: .combine)
	}
}

// "Connected", after the person's blue circle.
private struct ConnectedBadge: View {
	var body: some View {
		HStack(spacing: 6) {
			Circle().frame(width: 7, height: 7)
			Text("Connected").font(.jost(12.5, 500))
		}
		.foregroundStyle(Th.blueMark)
		.fixedSize()
	}
}

// The page's icon button with a trash can, for removing a server of the person's own.
private struct RemoveServerButton: View {
	let title: String
	let action: () -> Void
	@State private var hover = false
	@Environment(\.isEnabled) private var enabled

	var body: some View {
		Button(action: action) {
			Icon(name: "trash").foregroundStyle(hover && enabled ? Th.ink : Th.ink2)
				.frame(width: 34, height: 34)
				.background(hover && enabled ? Th.fill : .clear)
				.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.opacity(enabled ? 1 : 0.5)
		.onHover { hover = $0 }
		.help("Remove")
		.accessibilityLabel("Remove \(title)")
	}
}

// Where the person uses a provider that runs a server per region, each region shown by the address people open the
// provider at. The region already stored is marked by the person's blue circle.
private struct RegionMenu: View {
	let server: Server
	let regions: [Server.Region]
	let choose: (Server.Region) -> Void

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			MenuLabel(text: "Where do you use \(server.shownTitle)?")
			ForEach(regions) { region in
				let chosen = region.url == server.url
				PaperRow { choose(region) } label: { hover in
					Text(region.host).font(.jost(14, chosen ? 600 : 400)).lineLimit(1).truncationMode(.middle)
					Spacer(minLength: 8)
					Text(region.title).font(.jost(12.5)).foregroundStyle(hover ? Th.bg : Th.ink3)
					Circle().fill(hover ? Th.bg : Th.blueMark).frame(width: 10, height: 10).opacity(chosen ? 1 : 0)
				}
				.accessibilityAddTraits(chosen ? .isSelected : [])
			}
		}
		.padding(6)
		.frame(width: 288)
		.foregroundStyle(Th.ink)
		.cutPaper()
	}
}

// The page's password field: Field's look, with the value hidden.
private struct SecretField: View {
	let placeholder: String
	@Binding var text: String
	@FocusState private var focused: Bool

	var body: some View {
		SecureField("", text: $text, prompt: Text(placeholder).foregroundStyle(Th.ink3))
			.textFieldStyle(.plain)
			.font(.jost(15))
			.foregroundStyle(Th.ink)
			.focused($focused)
			.padding(.horizontal, 12).frame(height: 40)
			.background(Th.surface)
			.overlay(Rectangle().strokeBorder(focused ? Th.blueMark : Th.ink, lineWidth: 2))
			.overlay(alignment: .bottom) { if focused { Th.blueMark.frame(height: 3).offset(y: 3) } }
	}
}

// "Add a server", the summary of the form: its plus turns into a cross while the form is open.
private struct AddServerSummary: View {
	let open: Bool
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			HStack(spacing: 10) {
				Icon(name: "plus").rotationEffect(.degrees(open ? 45 : 0))
				Text("Add a server").font(.jost(15, 600))
				Spacer(minLength: 0)
			}
			.foregroundStyle(Th.ink)
			.padding(.horizontal, 14).frame(height: 46)
			.background(hover ? Th.fill : .clear)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.animation(Th.ease(0.25), value: open)
		.accessibilityValue(open ? "Expanded" : "Collapsed")
	}
}

// A loading line shows only once the wait is long enough to notice, as the page's .pending fades in after 0.2s.
private struct AppearsAfterAMoment: ViewModifier {
	@State private var shown = false

	func body(content: Content) -> some View {
		content
			.opacity(shown ? 1 : 0)
			.task {
				try? await Task.sleep(for: .milliseconds(200))
				withAnimation(Th.ease(0.2)) { shown = true }
			}
	}
}
