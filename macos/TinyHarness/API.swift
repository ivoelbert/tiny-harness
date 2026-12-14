// Talking to the Worker: the same /api routes the page uses, signed in with a bearer token instead of the page's
// cookie. Sessions always run in the cloud; this app only shows them and sends messages.
import AppKit
import AuthenticationServices
import CryptoKit
import Foundation
import Security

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
	}

	private enum CodingKeys: String, CodingKey { case id, title, createdAt, updatedAt, projectId, running, model, effort }
}
struct Project: Decodable, Identifiable, Hashable { let id: String; var name: String; var archived: Bool; var repo: String; var branch: String }
struct ProviderInfo: Decodable, Identifiable { let id: String; let title: String }
struct Server: Decodable {
	struct Builtin: Decodable { let title: String }
	let name: String
	let title: String?
	let builtin: Builtin?
	var shownTitle: String { builtin?.title ?? title ?? name }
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

	func avatar() async -> NSImage? {
		guard let (data, response) = try? await URLSession.shared.data(for: request("GET", "/auth/avatar")),
		      (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
		return NSImage(data: data)
	}

	func signOut() async {
		_ = try? await URLSession.shared.data(for: request("POST", "/auth/signout"))
	}
}

// The sign-in token lives in the login keychain, one per harness address.
enum Keychain {
	private static let service = "dev.tinyharness.mac"

	private static func query(_ account: String) -> [String: Any] {
		[kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account]
	}

	static func read(_ account: String) -> String? {
		var query = query(account)
		query[kSecReturnData as String] = true
		var result: AnyObject?
		guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
		return String(data: data, encoding: .utf8)
	}

	static func write(_ account: String, _ value: String) {
		delete(account)
		var query = query(account)
		query[kSecValueData as String] = Data(value.utf8)
		SecItemAdd(query as CFDictionary, nil)
	}

	static func delete(_ account: String) {
		SecItemDelete(query(account) as CFDictionary)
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
