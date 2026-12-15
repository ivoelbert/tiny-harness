// Talking to the Worker: the same /api routes the page uses, signed in with a bearer token instead of the page's
// cookie. Sessions always run in the cloud; this app only shows them and sends messages.
import AppKit
import AuthenticationServices
import CryptoKit
import Foundation
import ImageIO

let DEFAULT_SERVER = URL(string: "https://tiny-harness.ivo-elbert1.workers.dev")!

struct Profile: Decodable { var name: String; var email: String; var avatar: String? }
// "connected", "ended" (Anthropic refused it, or it expired), or no connection at all.
struct ClaudeInfo: Decodable { var state: String; var connectedAt: Double?; var expiresAt: Double? }
struct Me: Decodable { var profile: Profile?; var claude: ClaudeInfo? }
struct SessionRow: Decodable, Identifiable, Equatable {
	let id: String
	var title: String
	var createdAt: Double
	var updatedAt: Double
	var projectId: String?
	var running: Bool
	var model: String?
	var effort: String?
	// The schedule that started the session, and whether it is still only a run of it. A run stays out of the lists of
	// sessions until the person writes in it (SessionInfo in src/registry.ts).
	var scheduleId: String?
	var run: Bool
	// The session whose agent started this one as a thread. A thread is filed under that session.
	var parentId: String?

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
	}

	private enum CodingKeys: String, CodingKey { case id, title, createdAt, updatedAt, projectId, running, model, effort, scheduleId, run, parentId }
}
// A schedule's recurrence, one of three shapes (src/schedules.ts): on weekdays, every few hours, or on a day of the
// month. `at` is a 24-hour HH:MM in the schedule's timezone.
struct Repeat: Decodable, Equatable {
	var days: [String]?
	var hours: Int?
	var monthDay: Int?
	var at: String

	var json: [String: Any] {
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

	var json: [String: Any] {
		["projectId": projectId.map { $0 as Any } ?? NSNull(), "name": name, "prompt": prompt, "repeat": `repeat`.json, "timezone": timezone, "on": on, "model": model, "effort": effort]
	}
}
// A schedule as GET /api/schedules lists it (ScheduleInfo in src/registry.ts). One the agent proposed has no settings
// until the person starts it, and a change the agent proposed waits in `proposal` beside the settings it would replace.
struct Schedule: Decodable, Identifiable, Equatable {
	struct Proposal: Decodable, Equatable { let id: String; let settings: ScheduleSettings }
	let id: String
	var settings: ScheduleSettings?
	var proposal: Proposal?
	var next: Double?
}
// One run: "running", "done", "failed", "stopped", or "skipped", which is a run the harness did not start. `session`
// is nil once the run's session is gone.
struct Run: Decodable, Identifiable, Equatable {
	let id: Int
	let schedule: String
	let at: Double
	let state: String
	let session: String?
	let reason: String?
	let startedAt: Double?
	let endedAt: Double?
}
// A span of the calendar: the runs that happened in it, and the times of the runs to come, by schedule.
struct CalendarData: Decodable, Equatable { var runs: [Run]; var planned: [String: [Double]] }
struct Project: Decodable, Identifiable, Hashable {
	let id: String
	var name: String
	var archived: Bool
	var repo: String
	var branch: String
	// New sessions clone the repository with the person's own GitHub sign-in (src/projects.ts). Archiving or restoring
	// sends the whole project back, so it must keep this as it was. A fixture written before it existed has none.
	var accountCheckout = false

	init(from decoder: Decoder) throws {
		let c = try decoder.container(keyedBy: CodingKeys.self)
		id = try c.decode(String.self, forKey: .id)
		name = try c.decode(String.self, forKey: .name)
		archived = try c.decodeIfPresent(Bool.self, forKey: .archived) ?? false
		repo = try c.decodeIfPresent(String.self, forKey: .repo) ?? ""
		branch = try c.decodeIfPresent(String.self, forKey: .branch) ?? "main"
		accountCheckout = try c.decodeIfPresent(Bool.self, forKey: .accountCheckout) ?? false
	}

	private enum CodingKeys: String, CodingKey { case id, name, archived, repo, branch, accountCheckout }
}
struct ProviderInfo: Decodable, Identifiable { let id: String; let title: String }
// An MCP server as GET /api/mcp lists it (McpServerInfo in src/mcp.ts). `name` is the key the agent calls it by.
// `builtin` is set for a server of the catalog: `ready` is false while the deployment lacks its provider's OAuth app,
// and `regions` lists the servers of a provider that runs one per region.
struct Server: Decodable, Identifiable, Equatable {
	struct Region: Decodable, Equatable, Identifiable { let id: String; let title: String; let host: String; let url: String }
	struct Builtin: Decodable, Equatable { let title: String; var ready = true; var regions: [Region]? }
	struct OAuth: Decodable, Equatable { var signedIn = false; var issuer: String? }
	let name: String
	let title: String?
	var url = ""
	var headerNames: [String] = []
	var tools: [String]?
	var oauth = OAuth()
	let builtin: Builtin?
	var id: String { name }
	var shownTitle: String { builtin?.title ?? title ?? name }
	// A catalog server works once signed in; a server of the person's own works once saved.
	var usable: Bool { builtin == nil || oauth.signedIn }

	init(from decoder: Decoder) throws {
		let c = try decoder.container(keyedBy: CodingKeys.self)
		name = try c.decode(String.self, forKey: .name)
		title = try c.decodeIfPresent(String.self, forKey: .title)
		url = try c.decodeIfPresent(String.self, forKey: .url) ?? ""
		headerNames = try c.decodeIfPresent([String].self, forKey: .headerNames) ?? []
		tools = try c.decodeIfPresent([String].self, forKey: .tools)
		oauth = try c.decodeIfPresent(OAuth.self, forKey: .oauth) ?? OAuth()
		builtin = try c.decodeIfPresent(Builtin.self, forKey: .builtin)
	}

	private enum CodingKeys: String, CodingKey { case name, title, url, headerNames, tools, oauth, builtin }
}

struct APIError: LocalizedError {
	var message: String
	var code: String?
	var errorDescription: String? { message }
}
// The Worker refused the sign-in. The app goes back to signing in.
struct SignedOut: Error {}

@MainActor
final class API {
	var base: URL
	var token: String?
	var onSignedOut: () -> Void = {}

	init(base: URL, token: String?) {
		self.base = base
		self.token = token
	}

	func request(_ method: String, _ path: String, _ body: Any? = nil) -> URLRequest {
		var request = URLRequest(url: URL(string: path, relativeTo: base)!)
		request.httpMethod = method
		if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
		if let body {
			request.setValue("application/json", forHTTPHeaderField: "content-type")
			request.httpBody = try? JSONSerialization.data(withJSONObject: body)
		}
		return request
	}

	@discardableResult
	func call(_ method: String, _ path: String, _ body: Any? = nil) async throws -> Data {
		let (data, response) = try await URLSession.shared.data(for: request(method, "/api" + path, body))
		let status = (response as? HTTPURLResponse)?.statusCode ?? 0
		if status == 401 {
			onSignedOut()
			throw SignedOut()
		}
		guard (200 ..< 300).contains(status) else {
			let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
			throw APIError(message: object?["error"] as? String ?? "The request failed (\(status)).", code: object?["code"] as? String)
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

	func providers() async -> [ProviderInfo] {
		struct List: Decodable { let providers: [ProviderInfo] }
		guard let (data, _) = try? await URLSession.shared.data(for: request("GET", "/auth/providers")) else { return [] }
		return (try? JSONDecoder().decode(List.self, from: data))?.providers ?? []
	}

	// Providers send a large photo. Drawn straight into a 30-point circle, fine detail such as an engraving turns to
	// noise, so the app shrinks it once with ImageIO's filtered thumbnail, to the circle's size on a Retina screen.
	func avatar() async -> NSImage? {
		guard let (data, response) = try? await URLSession.shared.data(for: request("GET", "/auth/avatar")),
		      (response as? HTTPURLResponse)?.statusCode == 200,
		      let source = CGImageSourceCreateWithData(data as CFData, nil),
		      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
		      	kCGImageSourceCreateThumbnailFromImageAlways: true,
		      	kCGImageSourceCreateThumbnailWithTransform: true,
		      	kCGImageSourceThumbnailMaxPixelSize: 90,
		      ] as CFDictionary) else { return nil }
		return NSImage(cgImage: image, size: NSSize(width: image.width, height: image.height))
	}

	func signOut() async {
		_ = try? await URLSession.shared.data(for: request("POST", "/auth/signout"))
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

// Signing in with Google or GitHub, through the system's browser sheet. The sheet signs in to the harness as the
// page does, then /auth/native sends it to tinyharness://signed-in with a grant. The grant opens only with the
// verifier this app keeps, which it trades at /auth/native/token for a sign-in of its own (src/signin.ts).
@MainActor
final class SignInFlow: NSObject, ASWebAuthenticationPresentationContextProviding {
	struct Cancelled: Error {}
	struct Refused: Error { let reason: String }

	private var session: ASWebAuthenticationSession?

	nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
		MainActor.assumeIsolated { NSApp.keyWindow ?? NSApp.windows.first ?? ASPresentationAnchor() }
	}

	func run(api: API, provider: String) async throws -> String {
		let verifier = Self.base64url(Data((0 ..< 32).map { _ in UInt8.random(in: 0 ... 255) }))
		let challenge = Self.base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
		let next = "/auth/native?challenge=\(challenge)".addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~/")))!
		let start = URL(string: "/auth/\(provider)?next=\(next)", relativeTo: api.base)!.absoluteURL

		let callback: URL = try await withCheckedThrowingContinuation { continuation in
			let session = ASWebAuthenticationSession(url: start, callback: .customScheme("tinyharness")) { url, error in
				if let url { continuation.resume(returning: url) }
				else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { continuation.resume(throwing: Cancelled()) }
				else { continuation.resume(throwing: Refused(reason: "failed")) }
			}
			session.presentationContextProvider = self
			self.session = session
			if !session.start() { continuation.resume(throwing: Refused(reason: "failed")) }
		}
		session = nil

		let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
		guard let grant = items.first(where: { $0.name == "grant" })?.value else {
			throw Refused(reason: items.first(where: { $0.name == "error" })?.value ?? "failed")
		}
		var request = api.request("POST", "/auth/native/token", ["grant": grant, "verifier": verifier])
		request.setValue(nil, forHTTPHeaderField: "authorization")
		let (data, _) = try await URLSession.shared.data(for: request)
		guard let token = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["token"] as? String else { throw Refused(reason: "expired") }
		return token
	}

	static func base64url(_ data: Data) -> String {
		data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
	}
}
