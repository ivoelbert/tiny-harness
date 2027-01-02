// Talking to the Worker: the same /api routes the page uses, signed in with a bearer token instead of the page's
// cookie. Sessions always run in the cloud; this app only shows them and sends messages. Like everything in Core, it
// uses no AppKit or SwiftUI, so an iPhone app can use it as it is.
import AuthenticationServices
import CoreGraphics
import CryptoKit
import Foundation
import ImageIO

let DEFAULT_SERVER = URL(string: "https://tiny-harness.ivo-elbert1.workers.dev")!

struct Profile: Decodable { var name: String; var email: String; var avatar: String? }
// Someone in a shared project (src/sharing.ts). Only a project's members come with an address, and with the invitation
// they joined by.
struct Person: Decodable, Identifiable, Hashable { let id: String; let name: String; var email: String?; var role: Role?; var invite: String? }
// What someone can do in a project (src/sharing.ts). Admins configure it and manage its people. The owner always can.
enum Role: String, Decodable, CaseIterable, Identifiable {
	case developer, admin
	var id: Self { self }
	var title: String { self == .admin ? "Admin" : "Developer" }
	var can: String { self == .admin ? "Also manages settings, secrets and people" : "Starts and shares their own sessions" }
}
// A service a project uses, which each person connects with an account of their own. `name` is the server's key.
struct Suggestion: Decodable, Identifiable, Hashable {
	let title: String
	let url: String
	let name: String
	var id: String { name }
	var json: [String: Any] { ["title": title, "url": url] }
}
// Someone's invitation to a project, as it waits for them, and one its owner is waiting on.
struct ProjectInvitation: Decodable, Identifiable, Hashable { let id: String; let project: String; let by: String }
struct ProjectInvite: Decodable, Identifiable, Hashable { let id: String; let email: String; var role: Role? }

// The sign-in flows this client knows. The Worker supplies the offers, in order, and everything about their models.
enum Plan: String, CodingKey, Identifiable {
	case claude, gemini, codex
	var id: Self { self }
}

struct ModelOption: Decodable {
	let value: String
	let label: String
	let hint: String
}

struct ModelProvider: Decodable, Identifiable {
	let id: String
	let name: String
	let models: [ModelOption]
	let efforts: [String]
	let usageWindows: [String: String]
	let showOtherUsageWindows: Bool?
	let images: Bool
	let forks: Bool
	var plan: Plan? { Plan(rawValue: id) }

	func offers(_ model: String) -> Bool { models.contains { $0.value == model } }
}

struct PlanInfo: Decodable { var state: String; var connectedAt: Double?; var expiresAt: Double? }
struct Me: Decodable {
	let id: String?
	var profile: Profile?
	let providers: [ModelProvider]
	private var connections: [Plan: PlanInfo] = [:]
	let admin: Bool?
	let billing: Bool?
	let mac: Bool?
	// Whether the Worker can send notifications to an iPhone.
	let push: Bool?
	// The projects this person was asked to join and has not answered yet.
	var invitations: [ProjectInvitation]

	private enum CodingKeys: CodingKey { case id, profile, providers, billing, mac, push, admin, invitations }
	init(from decoder: Decoder) throws {
		let c = try decoder.container(keyedBy: CodingKeys.self)
		id = try c.decodeIfPresent(String.self, forKey: .id)
		profile = try c.decodeIfPresent(Profile.self, forKey: .profile)
		admin = try c.decodeIfPresent(Bool.self, forKey: .admin)
		billing = try c.decodeIfPresent(Bool.self, forKey: .billing)
		mac = try c.decodeIfPresent(Bool.self, forKey: .mac)
		push = try c.decodeIfPresent(Bool.self, forKey: .push)
		invitations = try c.decodeIfPresent([ProjectInvitation].self, forKey: .invitations) ?? []
		let catalog = try c.decodeIfPresent([ModelProvider].self, forKey: .providers) ?? []
		// A null connection offers sign-in. A missing key or an unfamiliar sign-in flow does not.
		let plans = try decoder.container(keyedBy: Plan.self)
		providers = catalog.filter { $0.plan.map(plans.contains) == true }
		for plan in providers.compactMap(\.plan) {
			connections[plan] = try plans.decodeIfPresent(PlanInfo.self, forKey: plan)
		}
	}

	subscript(plan: Plan) -> PlanInfo? {
		get { connections[plan] }
		set { connections[plan] = newValue }
	}
}
struct Invitations: Decodable {
	struct Account: Decodable {
		enum State: String, Decodable { case owner, active, invited, revoked }
		let email: String
		let state: State
		let pending: Bool
	}
	let accounts: [Account]
	let revision: Int
	var current: [Account] { accounts.filter { $0.state != .revoked || $0.pending } }
	var previous: [Account] { accounts.filter { $0.state == .revoked && !$0.pending } }
}

struct NamespaceUsage: Decodable {
	let start: String
	let end: String
	let checkedAt: Double
	let wallMinutes: Int
	let unitMinutes: Int

	var runtime: String {
		let hours = wallMinutes / 60
		let minutes = wallMinutes % 60
		if hours == 0 { return "\(minutes) min" }
		return minutes == 0 ? "\(hours) h" : "\(hours) h \(minutes) min"
	}
}

struct Bill: Decodable {
	let namespaceUsage: Bool?
	struct Spending: Decodable {
		let limitCents: Int?
		let resetAt: Double
		let checkedAt: Double
		let pause: String?
	}
	let spending: Spending

	static func cents(_ text: String) -> Int? {
		let amount = text.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
		guard amount.wholeMatch(of: /[0-9]{1,8}(\.[0-9]{1,2})?/) != nil, let value = Double(amount) else { return nil }
		return Int((value * 100).rounded())
	}

	struct Item: Decodable { let name: String; let cost: Double }
	let start: String
	let end: String
	let currency: String
	let latest: String?
	let items: [Item]
	let total: Double?
}
// The last message that named the person in a session, until they read it. `by` is the name of whoever wrote it.
struct Mention: Decodable, Equatable { let by: String; let at: Double }
// What is new in a session, for its notification (news() in src/session.ts).
struct News: Decodable {
	enum Kind: String, Decodable { case answer, question, failed, message }
	let kind: Kind
	let text: String?
}
// A notification. A subtitle says what kind of news it is when that is not simply the agent's answer.
struct Notice: Equatable {
	let session: String
	let title: String
	var subtitle = ""
	let body: String
}

struct Deadlines { var deleteAt: Double?; var ephemeralUntil: Double?; var run = false }

struct SessionRow: Decodable, Identifiable, Equatable {
	let id: String
	var title: String
	var createdAt: Double
	var updatedAt: Double
	var projectId: String?
	var running: Bool
	var model: String?
	var effort: String?
	// The schedule that started it. `run` is true until the person writes in it or keeps it, and until then newer runs
	// push it out (SessionInfo in src/registry.ts).
	var scheduleId: String?
	var run: Bool
	// The session whose agent started this one as a thread. A thread is filed under that session.
	var parentId: String?
	// An independently archived thread has its own deadline. Otherwise it shares its parent's.
	var deleteAt: Double?
	// A Slack question expires after seven idle days. Keeping it leaves the thread linked.
	var ephemeralUntil: Double?
	let slackThread: URL?
	// Whether the people in its project can open it. A thread is shared with its session.
	var shared: Bool
	// Whose it is, when a coworker shared it. The person's own sessions name nobody.
	let owner: Person?
	// What this person did with it, which nobody else sees: work they asked for ended and they have not read it, or they
	// keep it quiet. A muted session is unread only when a message names them (marked() in src/registry.ts).
	var unread: Bool
	var muted: Bool
	var mention: Mention?
	// What the one mark at the start of its row says. A new turn covers an answer nobody read until it ends, but not
	// someone who is waiting.
	enum Work { case working, unread }
	var work: Work? { mention != nil ? .unread : running ? .working : unread ? .unread : nil }
	// Whether its menu offers to mark it read or unread. A new turn or a mute would hide the dot at once.
	var marks: Bool { mention != nil || (!running && !muted) }
	// Every run is a session of its own, so muting one mutes its schedule, until the person writes in it.
	var mutesSchedule: Bool { run && scheduleId != nil && owner == nil }
	// What started a session when the person did not. Theirs, and an agent's threads, have no mark.
	enum Origin { case schedule, slack }
	var origin: Origin? { scheduleId != nil ? .schedule : slackThread != nil || ephemeralUntil != nil ? .slack : nil }
	// Whether it goes by itself unless the person keeps it.
	var expires: Bool { run || ephemeralUntil != nil }
	var isActiveSession: Bool { parentId == nil && !run && deleteAt == nil }
	// When it goes, which archiving, restoring and keeping change together.
	var deadlines: Deadlines {
		get { Deadlines(deleteAt: deleteAt, ephemeralUntil: ephemeralUntil, run: run) }
		set { (deleteAt, ephemeralUntil, run) = (newValue.deleteAt, newValue.ephemeralUntil, newValue.run) }
	}
	// Only sessions from before the model was recorded have an implicit model.
	static let legacyModel = "opus"

	init(from decoder: Decoder) throws {
		let c = try decoder.container(keyedBy: CodingKeys.self)
		id = try c.decode(String.self, forKey: .id)
		title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
		createdAt = try c.decodeIfPresent(Double.self, forKey: .createdAt) ?? 0
		updatedAt = try c.decodeIfPresent(Double.self, forKey: .updatedAt) ?? createdAt
		projectId = try c.decodeIfPresent(String.self, forKey: .projectId)
		running = try c.decodeIfPresent(Bool.self, forKey: .running) ?? false
		model = try c.decodeIfPresent(String.self, forKey: .model)
		effort = try c.decodeIfPresent(String.self, forKey: .effort)
		scheduleId = try c.decodeIfPresent(String.self, forKey: .scheduleId)
		run = try c.decodeIfPresent(Bool.self, forKey: .run) ?? false
		parentId = try c.decodeIfPresent(String.self, forKey: .parentId)
		deleteAt = try c.decodeIfPresent(Double.self, forKey: .deleteAt)
		ephemeralUntil = try c.decodeIfPresent(Double.self, forKey: .ephemeralUntil)
		if let link = try c.decodeIfPresent(String.self, forKey: .slackThread), let url = URL(string: link),
			url.scheme == "https", let host = url.host, host == "slack.com" || host.hasSuffix(".slack.com") {
			slackThread = url
		} else { slackThread = nil }
		shared = try c.decodeIfPresent(Bool.self, forKey: .shared) ?? false
		owner = try c.decodeIfPresent(Person.self, forKey: .owner)
		unread = try c.decodeIfPresent(Bool.self, forKey: .unread) ?? false
		muted = try c.decodeIfPresent(Bool.self, forKey: .muted) ?? false
		mention = try c.decodeIfPresent(Mention.self, forKey: .mention)
	}

	private enum CodingKeys: String, CodingKey {
		case id, title, createdAt, updatedAt, projectId, running, model, effort, scheduleId, run, parentId, deleteAt, ephemeralUntil, slackThread, shared, owner, unread, muted, mention
	}
}
// A local date or a recurrence (src/schedules.ts). `at` is a 24-hour HH:MM in the schedule's timezone.
struct Repeat: Decodable, Equatable {
	var days: [String]?
	var hours: Int?
	var monthDay: Int?
	var date: String?
	var at: String?
	// What starts a workflow that keeps no time: something on GitHub or in a service, or only the person. The Worker
	// keeps the rest of what it knows about a service's events, whatever the app sends back.
	var event: String?
	var repo: String?
	var workflow: String?
	var branch: String?
	var label: String?
	// Who sends the events of a "webhook", and the project secret it signs with when it isn't the workflow's own.
	var from: String?
	var secret: String?
	var manual: Bool?

	var json: [String: Any] {
		if manual == true { return ["manual": true] }
		if let event { return [("event", event), ("repo", repo), ("workflow", workflow), ("branch", branch), ("label", label)].reduce(into: [:]) { $0[$1.0] = $1.1 } }
		let at = at ?? ""
		if let date { return ["date": date, "at": at] }
		if let hours { return ["hours": hours, "at": at] }
		if let monthDay { return ["monthDay": monthDay, "at": at] }
		return ["days": days ?? [], "at": at]
	}
}
// What a schedule holds. `when` is its recurrence in words, which the Worker writes and does not take back.
struct ScheduleSettings: Decodable, Equatable {
	var projectId: String?
	var name: String
	var prompt: String
	var `repeat`: Repeat
	var timezone: String
	var on: Bool
	var model: String
	var effort: String
	var when: String
	// Whether the project's people see it and can open its later runs.
	var shared: Bool?
	// A workflow has steps, and says what starts it (Workflows.swift). Only the agent's proposals change them.
	var steps: [FlowStep]?
	var starts: Starts?

	var json: [String: Any] {
		["projectId": projectId.map { $0 as Any } ?? NSNull(), "name": name, "prompt": prompt, "repeat": `repeat`.json, "timezone": timezone, "on": on, "model": model, "effort": effort, "shared": shared == true]
	}
}
// A schedule as GET /api/schedules lists it (ScheduleInfo in src/registry.ts). One the agent proposed has no settings
// until the person starts it, and a change the agent proposed waits in `proposal` beside the settings it would replace. With
// `remove` the agent asks to delete the schedule.
struct Schedule: Decodable, Identifiable, Equatable {
	// `marks` names a workflow's steps that are new or different.
	struct Proposal: Decodable, Equatable { let id: String; var at: Double?; let settings: ScheduleSettings; var remove: Bool?; var marks: [String: String]? }
	let id: String
	var settings: ScheduleSettings?
	var proposal: Proposal?
	var next: Double?
	var elapsed: Bool?
	// Whose it is, when a coworker shared it. Only they change it.
	var owner: Person?
	// What GET /api/workflows adds: its newest runs, when its steps last changed, and in the last 30 days how many runs
	// it had and how many took each way of each step.
	var runs: [Run]?
	var since: Double?
	var total: Int?
	var counts: [String: [Int]]?
	// For one that waits for something in a service: what arrived lately, and why it can't hear of more.
	var arrived: [Arrival]?
	var trouble: String?
	var isWorkflow: Bool { (settings ?? proposal?.settings)?.steps != nil }
}
// Something a service sent a workflow. `run` is the run it started, and `reason` says why it started none.
struct Arrival: Decodable, Identifiable, Equatable {
	let id: Int
	let at: Double
	var title: String?
	var run: Int?
	var reason: String?
}
// One run: "running", "done", "failed", "stopped", or "skipped", which is a run the harness did not start. `session`
// is nil once the run's session is gone. A workflow's run also says what it was for, what came of it, the way it went,
// and in `waits` what it waits for while it is "running".
struct Run: Decodable, Identifiable, Equatable {
	let id: Int
	let schedule: String
	let at: Double
	let state: String
	let session: String?
	let reason: String?
	let startedAt: Double?
	let endedAt: Double?
	var title: String?
	var out: String?
	var waits: String?
	var trace: Trace?
}
// A span of the calendar: the runs that happened in it, and the times of the runs to come, by schedule.
struct CalendarData: Decodable, Equatable { var runs: [Run]; var planned: [String: [Double]] }
struct Project: Decodable, Identifiable, Hashable {
	let id: String
	var name: String
	var archived: Bool
	// The one an admin chose (Emblem.swift). Without one, its id gives it.
	var emblem: String?
	// The version of the picture an admin uploaded, which shows instead (ProjectIcon.swift).
	var icon: String?
	var repo: String
	var branch: String
	var defaultModel: String?
	var machine: String
	var mac: Bool?
	// What its admins tell the agent in every new session.
	var instructions = ""
	// New sessions read the repository with the person's own GitHub sign-in (src/projects.ts). Archiving or restoring
	// sends the whole project back, so it must keep this as it was. A fixture written before it existed has none.
	var accountCheckout = false
	// Whose project it is when it is someone else's, and the people its admins added.
	var owner: Person?
	var members: [Person] = []
	// Who is invited and has not answered yet. Only admins see them.
	var invites: [ProjectInvite] = []
	var suggested: [Suggestion] = []
	// What it uses, by name: GitHub for its repository, and the services it names.
	var services: [String] { (repo.isEmpty ? [] : ["GitHub"]) + suggested.filter { $0.name != "github" }.map(\.title) }
	// What its new sessions have installed (Tools.swift).
	var tools: [ToolName] = []
	// Whether anyone else is in it, which is when sharing something with it means anything.
	var isTeam: Bool { owner != nil || !members.isEmpty }
	// Whether a session can be shared with it. Someone invited reads it as soon as they join.
	var takesShares: Bool { isTeam || !invites.isEmpty }

	init(from decoder: Decoder) throws {
		let c = try decoder.container(keyedBy: CodingKeys.self)
		id = try c.decode(String.self, forKey: .id)
		name = try c.decode(String.self, forKey: .name)
		archived = try c.decodeIfPresent(Bool.self, forKey: .archived) ?? false
		emblem = try c.decodeIfPresent(String.self, forKey: .emblem)
		icon = try c.decodeIfPresent(String.self, forKey: .icon)
		repo = try c.decodeIfPresent(String.self, forKey: .repo) ?? ""
		branch = try c.decodeIfPresent(String.self, forKey: .branch) ?? "main"
		defaultModel = try c.decodeIfPresent(String.self, forKey: .defaultModel)
		machine = try c.decodeIfPresent(String.self, forKey: .machine) ?? Self.defaultMachine
		mac = try c.decodeIfPresent(Bool.self, forKey: .mac)
		instructions = try c.decodeIfPresent(String.self, forKey: .instructions) ?? ""
		accountCheckout = try c.decodeIfPresent(Bool.self, forKey: .accountCheckout) ?? false
		owner = try c.decodeIfPresent(Person.self, forKey: .owner)
		members = try c.decodeIfPresent([Person].self, forKey: .members) ?? []
		invites = try c.decodeIfPresent([ProjectInvite].self, forKey: .invites) ?? []
		suggested = try c.decodeIfPresent([Suggestion].self, forKey: .suggested) ?? []
		tools = try c.decodeIfPresent([ToolName].self, forKey: .tools) ?? []
	}

	private enum CodingKeys: String, CodingKey { case id, name, archived, emblem, icon, repo, branch, defaultModel, machine, mac, instructions, accountCheckout, owner, members, invites, suggested, tools }
}
struct ProviderInfo: Decodable, Identifiable { let id: String; let title: String }
// An MCP server as GET /api/mcp lists it (McpServerInfo in src/mcp.ts). `name` is the key the agent calls it by.
struct Server: Decodable, Identifiable, Equatable {
	struct Builtin: Decodable, Equatable {
		let title: String
		var ready = true
		// What connecting it lets the agent do.
		var about: String?
	}
	// `open` is set once the server has answered without any sign-in.
	struct OAuth: Decodable, Equatable { var signedIn = false; var issuer: String?; var open: Bool? }
	let name: String
	let title: String?
	var url = ""
	var headerNames: [String] = []
	var tools: [String]?
	var oauth = OAuth()
	let builtin: Builtin?
	let requiresOAuth: Bool
	var id: String { name }
	var shownTitle: String { builtin?.title ?? title ?? name }
	var usable: Bool { (builtin == nil && !requiresOAuth) || oauth.signedIn }
	// Whether this person has done what the server asks for: signed in, given a token, or nothing when it asks nothing.
	var connected: Bool { oauth.signedIn || !headerNames.isEmpty || oauth.open == true }

	init(from decoder: Decoder) throws {
		let c = try decoder.container(keyedBy: CodingKeys.self)
		name = try c.decode(String.self, forKey: .name)
		title = try c.decodeIfPresent(String.self, forKey: .title)
		url = try c.decodeIfPresent(String.self, forKey: .url) ?? ""
		headerNames = try c.decodeIfPresent([String].self, forKey: .headerNames) ?? []
		tools = try c.decodeIfPresent([String].self, forKey: .tools)
		oauth = try c.decodeIfPresent(OAuth.self, forKey: .oauth) ?? OAuth()
		requiresOAuth = try c.decodeIfPresent(Bool.self, forKey: .requiresOAuth) ?? false
		builtin = try c.decodeIfPresent(Builtin.self, forKey: .builtin)
	}

	private enum CodingKeys: String, CodingKey { case name, title, url, headerNames, tools, oauth, builtin, requiresOAuth }
}

struct APIError: LocalizedError {
	var message: String
	var code: String?
	var status: Int?
	var errorDescription: String? { message }
}
// The Worker refused the sign-in. The app goes back to signing in.
struct SignedOut: Error {}

// How the app reaches the Worker: over the network, or in debug builds from the demo's saved answers (Demo.swift).
protocol Transport: Sendable {
	func paste(_ text: String, into request: URLRequest) async throws
	// The answer's body and HTTP status.
	func data(for request: URLRequest) async throws -> (Data, Int)
	// An answer read line by line as it arrives, for a session's event stream.
	func lines(for request: URLRequest) async throws -> (AsyncThrowingStream<String, Error>, Int)
}

struct NetworkTransport: Transport {
	// ttyd's first two messages are metadata. Wait for the terminal to
	// disable echo before sending the single line, then discard the socket.
	func paste(_ text: String, into request: URLRequest) async throws {
		let socket = URLSession.shared.webSocketTask(with: request)
		socket.resume()
		defer { socket.cancel() }
		try await socket.send(.string(#"{"columns":80,"rows":24}"#))
		while case .data(let data) = try await socket.receive() {
			guard data.starts(with: "0ready".utf8) else { continue }
			try await socket.send(.data(Data("0\(text)\r".utf8)))
			// ttyd exits after forwarding one line.
			_ = try? await socket.receive()
			return
		}
		throw URLError(.badServerResponse)
	}

	func data(for request: URLRequest) async throws -> (Data, Int) {
		let (data, response) = try await URLSession.shared.data(for: request)
		return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
	}

	func lines(for request: URLRequest) async throws -> (AsyncThrowingStream<String, Error>, Int) {
		let (bytes, response) = try await URLSession.shared.bytes(for: request)
		let stream = AsyncThrowingStream<String, Error> { continuation in
			let reader = Task {
				do {
					for try await line in bytes.lines { continuation.yield(line) }
					continuation.finish()
				} catch {
					continuation.finish(throwing: error)
				}
			}
			continuation.onTermination = { _ in reader.cancel() }
		}
		return (stream, (response as? HTTPURLResponse)?.statusCode ?? 0)
	}
}

@MainActor
final class API {
	var base: URL
	var token: String?
	var onSignedOut: () -> Void = {}
	let transport: Transport

	init(base: URL, token: String?, transport: Transport = NetworkTransport()) {
		self.base = base
		self.token = token
		self.transport = transport
	}

	func request(_ method: String, _ path: String, _ body: Any? = nil) -> URLRequest {
		var request = URLRequest(url: URL(string: path, relativeTo: base)!)
		request.httpMethod = method
		if path.hasSuffix("/secrets") {
			request.cachePolicy = .reloadIgnoringLocalCacheData
			request.setValue("no-store", forHTTPHeaderField: "cache-control")
		}
		// The first message may need to start both the workspace and the private runner.
		if method == "POST", path.hasSuffix("/messages"), (body as? [String: Any])?["followupId"] == nil {
			request.timeoutInterval = 5 * 60
		}
		// Starting a private machine and saving its first snapshot can take a few minutes.
		if method == "POST", ["/api/claude/start", "/api/claude/status", "/api/gemini", "/api/gemini/code", "/api/codex", "/api/codex/check"].contains(path) { request.timeoutInterval = 5 * 60 }
		if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
		if let pcm = body as? Data {
			request.setValue("audio/pcm", forHTTPHeaderField: "content-type")
			request.httpBody = pcm
		} else if let body {
			request.setValue("application/json", forHTTPHeaderField: "content-type")
			request.httpBody = try? JSONSerialization.data(withJSONObject: body)
		}
		return request
	}

	func pasteIntoClaude(_ text: String, attempt: String) async throws {
		var request = request("GET", "/api/claude/terminal/\(attempt)/ws")
		guard var parts = URLComponents(url: request.url!, resolvingAgainstBaseURL: true), parts.scheme == "https" else {
			throw URLError(.badURL)
		}
		parts.scheme = "wss"
		request.url = parts.url
		request.setValue("tty", forHTTPHeaderField: "Sec-WebSocket-Protocol")
		request.setValue(base.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")), forHTTPHeaderField: "Origin")
		request.timeoutInterval = 15
		try await transport.paste(text, into: request)
	}

	@discardableResult
	func call(_ method: String, _ path: String, _ body: Any? = nil) async throws -> Data {
		let (data, status) = try await transport.data(for: request(method, "/api" + path, body))
		if status == 401 {
			onSignedOut()
			throw SignedOut()
		}
		guard (200 ..< 300).contains(status) else {
			let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
			throw APIError(message: object?["error"] as? String ?? "The request failed (\(status)).", code: object?["code"] as? String, status: status)
		}
		return data
	}

	func get<T: Decodable>(_ path: String, as type: T.Type = T.self) async throws -> T {
		try JSONDecoder().decode(T.self, from: try await call("GET", path))
	}

	func object(_ method: String, _ path: String, _ body: Any? = nil) async throws -> [String: Any] {
		let data = try await call(method, path, body)
		return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
	}

	func changeInvitation(_ action: String, email: String, revision: Int) async throws -> Invitations {
		let body: [String: Any] = ["action": action, "email": email, "revision": revision]
		return try JSONDecoder().decode(Invitations.self, from: await call("POST", "/invitations", body))
	}

	func setSpendingLimit(_ cents: Int?) async throws -> Bill {
		let body: [String: Any] = ["limitCents": cents as Any? ?? NSNull()]
		return try JSONDecoder().decode(Bill.self, from: await call("PUT", "/billing/cloudflare", body))
	}

	func providers() async -> [ProviderInfo] {
		struct List: Decodable { let providers: [ProviderInfo] }
		guard let (data, _) = try? await transport.data(for: request("GET", "/auth/providers")) else { return [] }
		return (try? JSONDecoder().decode(List.self, from: data))?.providers ?? []
	}

	// Providers send a large photo. Drawn straight into a 30-point circle, fine detail such as an engraving turns to
	// noise, so the app shrinks it once with ImageIO's filtered thumbnail, to the circle's size on a Retina screen.
	func avatar() async -> CGImage? {
		guard let (data, status) = try? await transport.data(for: request("GET", "/auth/avatar")), status == 200,
		      let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
		return CGImageSourceCreateThumbnailAtIndex(source, 0, [
			kCGImageSourceCreateThumbnailFromImageAlways: true,
			kCGImageSourceCreateThumbnailWithTransform: true,
			kCGImageSourceThumbnailMaxPixelSize: 90,
		] as CFDictionary)
	}

	func signOut() async {
		_ = try? await transport.data(for: request("POST", "/auth/signout"))
	}
}

// The shared desktop viewer authenticates like the page. Parse a host-only session cookie, never a URL with a token.
struct MacViewer {
	let url: URL
	let cookie: HTTPCookie
	// The page shows a web app at another origin, in a frame. What the frame may do is the page's to say (public/web.js).
	// On some systems, such as iOS 26.4, WebKit keeps no cookies for such a frame, and the page lets the app take its place.
	let framesApp: Bool

	@MainActor init?(api: API, session: String, page: String = "mac.html", framesApp: Bool = false) {
		self.framesApp = framesApp
		#if DEBUG
		// The demo has no Worker. A preview from somewhere else can stand in for its own.
		if page != "mac.html", let demo = ProcessInfo.processInfo.environment["TH_DEMO_PREVIEW"].flatMap(URL.init(string:)), let nothing = HTTPCookie(properties: [.name: "demo", .value: "", .domain: demo.host ?? "", .path: "/"]) {
			url = demo
			cookie = nothing
			return
		}
		#endif
		guard let token = api.token, api.base.scheme == "https", api.base.host != nil,
			let url = URL(string: "/\(page)#\(session)", relativeTo: api.base)?.absoluteURL else { return nil }
		let headers = ["Set-Cookie": "__Host-th-session=\(token); Path=/; Secure; HttpOnly; SameSite=Lax"]
		guard let cookie = HTTPCookie.cookies(withResponseHeaderFields: headers, for: url).first,
			cookie.isHTTPOnly, cookie.isSecure, cookie.value == token else { return nil }
		self.url = url
		self.cookie = cookie
	}

	func allows(_ destination: URL?, inFrame: Bool = false) -> Bool {
		guard let destination else { return false }
		if framesApp && (inFrame || destination.scheme == "https") { return true }
		return destination.scheme == url.scheme && destination.host?.lowercased() == url.host?.lowercased()
			&& (destination.port ?? 443) == (url.port ?? 443)
	}
}

// The sign-in tokens, one per harness address, in a file only this Mac account can read. Not the keychain: the app is
// signed ad hoc, so the keychain takes every update for another app, asks for the Mac's password before the update
// may read the sign-in, and never lets it replace it.
enum SavedSignIn {
	private static let file = URL.applicationSupportDirectory.appending(path: "tiny-harness/sign-in.json")

	private static func all() -> [String: String] {
		(try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
	}

	private static func save(_ tokens: [String: String]) {
		let manager = FileManager.default
		try? manager.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
		guard let data = try? JSONEncoder().encode(tokens) else { return }
		manager.createFile(atPath: file.path, contents: data, attributes: [.posixPermissions: 0o600])
	}

	static func read(_ server: String) -> String? { all()[server] }

	static func write(_ server: String, _ token: String) {
		var tokens = all()
		tokens[server] = token
		save(tokens)
	}

	static func delete(_ server: String) {
		var tokens = all()
		guard tokens.removeValue(forKey: server) != nil else { return }
		save(tokens)
	}
}

// A sign-in page in the system's browser sheet, which ends when the page sends the sheet to a tinyharness:// address.
// Both signing in to the harness and signing in to an MCP server's provider go through it. AppModel takes it as a
// value (`web`), so the demo answers without a browser.
typealias WebOpen = @MainActor (URL) async throws -> URL

@MainActor
final class WebSheet: NSObject, ASWebAuthenticationPresentationContextProviding {
	struct Cancelled: Error {}
	static let shared = WebSheet()

	private var session: ASWebAuthenticationSession?

	nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
		MainActor.assumeIsolated { Platform.anchor() }
	}

	func open(_ page: URL) async throws -> URL {
		// A second sheet would replace the first, which then never ends.
		if session != nil { throw APIError(message: "Finish the sign-in that is already open first.") }
		let failed = APIError(message: "The sign-in page could not open. Try again.")
		defer { session = nil }
		return try await withCheckedThrowingContinuation { continuation in
			let session = ASWebAuthenticationSession(url: page, callback: .customScheme("tinyharness")) { url, error in
				if let url { continuation.resume(returning: url) }
				else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { continuation.resume(throwing: Cancelled()) }
				else { continuation.resume(throwing: failed) }
			}
			session.presentationContextProvider = self
			self.session = session
			if !session.start() { continuation.resume(throwing: failed) }
		}
	}
}

// Signing in with Google or GitHub. The sheet signs in to the harness as the page does, then /auth/native sends it to
// tinyharness://signed-in with a grant. The grant opens only with the verifier this app keeps, which it trades at
// /auth/native/token for a sign-in of its own (src/signin.ts).
@MainActor
enum SignInFlow {
	struct Refused: Error { let reason: String }

	static func run(api: API, provider: String, web: WebOpen) async throws -> String {
		let verifier = base64url(Data((0 ..< 32).map { _ in UInt8.random(in: 0 ... 255) }))
		let challenge = base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
		let next = "/auth/native?challenge=\(challenge)".addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~/")))!
		let start = URL(string: "/auth/\(provider)?next=\(next)", relativeTo: api.base)!.absoluteURL
		let callback: URL
		do { callback = try await web(start) } catch is WebSheet.Cancelled { throw WebSheet.Cancelled() } catch { throw Refused(reason: "failed") }
		let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
		guard let grant = items.first(where: { $0.name == "grant" })?.value else {
			throw Refused(reason: items.first(where: { $0.name == "error" })?.value ?? "failed")
		}
		var request = api.request("POST", "/auth/native/token", ["grant": grant, "verifier": verifier])
		request.setValue(nil, forHTTPHeaderField: "authorization")
		let (data, _) = try await api.transport.data(for: request)
		guard let token = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["token"] as? String else { throw Refused(reason: "expired") }
		return token
	}

	static func base64url(_ data: Data) -> String {
		data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
	}
}
