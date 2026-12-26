// MCP connections, as the page's public/connections.js: the account's and each project's servers, and which of them
// each session may use. Signing in to a server runs in the system's browser sheet and ends at the app, which finishes
// it with its own sign-in (README, "Mac app").
import AuthenticationServices
import Foundation
import Observation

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

	@ObservationIgnored private unowned let app: AppModel
	@ObservationIgnored private var sessions: [ObjectIdentifier: SessionConnections] = [:]
	// The latest list request of each scope ("" is the account). An older answer that arrives late is dropped.
	@ObservationIgnored private var requests: [String: UUID] = [:]
	@ObservationIgnored private var loadingScopes: Set<String> = []

	init(app: AppModel) {
		self.app = app
	}

	// Signing out forgets every project's servers and each session's choice, so another account starts clean.
	func reset() {
		byProject = [:]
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
			if !Task.isCancelled { app.report(error) }
		}
	}

	// Signs in to a server at its provider, in the system's browser sheet, then refreshes that scope's servers.
	func signIn(_ name: String, project: String?) async throws {
		_ = try await connect(name, project: project)
	}

	// The same, answering the server's title for the notice that says it is connected. `{"native": true}` marks the
	// sign-in's state as the app's, so the callback page hands the provider's answer to tinyharness://oauth instead of
	// finishing it with a cookie the sheet does not have. The app finishes it with its own sign-in, and the Worker
	// accepts it only for the account whose pending sign-in has that state.
	func connect(_ name: String, project: String?) async throws -> String {
		let body: [String: Any] = ["native": true]
		let started = try await app.api.object("POST", "/mcp/\(name)/signin\(Self.query(project))", body)
		guard let address = started["url"] as? String, let page = URL(string: address), page.scheme == "https" else {
			throw APIError(message: "The provider did not return a secure sign-in page.")
		}
		let back = try await app.web(page)
		guard let parts = URLComponents(url: back, resolvingAgainstBaseURL: false), parts.host == "oauth", let query = parts.percentEncodedQuery, !query.isEmpty else {
			throw APIError(message: "The sign-in could not be finished. Start it again from Connections.")
		}
		let finished = try await app.api.object("POST", "/oauth/finish\(Self.query(project))", ["query": query])
		try? await load(project)
		await githubChanged(name, project)
		return finished["title"] as? String ?? finished["server"] as? String ?? name
	}

	func signOut(_ name: String, project: String?) async throws {
		try await app.api.call("POST", "/mcp/\(name)/signout\(Self.query(project))")
		try await load(project)
		await githubChanged(name, project)
	}

	// GitHub is one connection for the person, which every project shows.
	private func githubChanged(_ name: String, _ project: String?) async {
		guard name == "github" else { return }
		let scopes: [String?] = [nil] + Array(byProject.keys)
		for scope in scopes where scope != project { try? await load(scope) }
	}

	// Whether sessions in a project may use the person's GitHub.
	func useGithub(_ use: Bool, in project: String) async throws {
		try await app.api.call("PUT", "/mcp/github\(Self.query(project))", ["use": use])
		try await load(project)
	}

	// A service without a sign-in to open, which needs this person's own token.
	struct NeedsToken: LocalizedError {
		let service: Suggestion
		var errorDescription: String? { "\(service.title) has no sign-in to open. If it uses a token, add yours." }
	}

	// Connects a service the project uses with this person's own account.
	func connect(_ service: Suggestion, project: String) async throws {
		let mine = { [self] in byProject[project]?.first { $0.name == service.name } }
		let builtin = mine()?.builtin != nil
		if !builtin && mine()?.url != service.url { try await save(title: service.title, url: service.url, headers: [:], tools: nil, project: project) }
		do { try await signIn(service.name, project: project) } catch is SignedOut { throw SignedOut() } catch is WebSheet.Cancelled { throw WebSheet.Cancelled() } catch {
			try? await load(project)
			if mine()?.connected == true { return }
			if builtin { throw error }
			throw NeedsToken(service: service)
		}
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
				app.report(error)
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

// ---- What a server's row says, and the form that adds one ----

extension MCP {
	// The address's host, as the page names a provider.
	nonisolated static func host(_ address: String?) -> String {
		address.flatMap { URLComponents(string: $0)?.host }.flatMap { $0.isEmpty ? nil : $0 } ?? "the provider"
	}

	// How a server of the person's own signs in, and which tools it allows.
	nonisolated static func facts(_ server: Server) -> String {
		let signIn: String
		if server.oauth.signedIn { signIn = "Signed in through \(host(server.oauth.issuer))" }
		else if server.headerNames.isEmpty { signIn = server.oauth.open == true ? "No sign-in needed" : "Not signed in" }
		else { signIn = "Token in \(server.headerNames.joined(separator: ", "))" }
		let tools = server.tools.map { "Tools: \($0.joined(separator: ", "))" } ?? "All tools"
		return "\(signIn) · \(tools)"
	}

	// The key the agent calls the server by, as toKey() in src/mcp.ts derives it: "GlideOS" becomes glideos.
	nonisolated static func key(_ title: String) -> String {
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
	nonisolated static func name(from address: String) -> String {
		guard let host = URLComponents(string: address.trimmingCharacters(in: .whitespaces))?.host?.lowercased() else { return "" }
		let label = host.split(separator: ".").dropLast().filter { !["mcp", "www", "api"].contains($0) }.last.map(String.init) ?? ""
		return label.prefix(1).uppercased() + label.dropFirst()
	}
}

// The form that adds a server of the person's own.
struct ServerForm {
	var url = "" { didSet { urlChanged() } }
	var name = "" { didSet { if name.count > 64 { name = String(name.prefix(64)) } } }
	var tools = ""
	// A token in a header, for a server that does not use OAuth.
	var token = false
	var header = "Authorization"
	var value = ""
	// The name last filled in from the address. A name that differs from it was typed, and stays.
	private var filled = ""

	private mutating func urlChanged() {
		guard name.isEmpty || name == filled else { return }
		filled = MCP.name(from: url)
		name = filled
	}

	// Where the agent will reach the server.
	var address: String { "tiny mcp list \(MCP.key(name).nonEmpty ?? "example")" }

	struct Entry { let title: String; let url: String; let headers: [String: String]; let tools: [String]? }

	// What to save, or nil while the address or the name is missing.
	var entry: Entry? {
		let address = url.trimmingCharacters(in: .whitespacesAndNewlines)
		let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !address.isEmpty, !title.isEmpty else { return nil }
		let allowed = tools.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
		let field = header.trimmingCharacters(in: .whitespacesAndNewlines)
		let headers: [String: String] = !token || value.isEmpty ? [:] : [(field.isEmpty ? "Authorization" : field): value]
		return Entry(title: title, url: address, headers: headers, tools: allowed.isEmpty ? nil : allowed)
	}
}
