// Claude Code opens in its own terminal. Only Antigravity accepts a code here.
import Foundation
import Observation

enum CodexSignInError: String, Error {
	case node, busy, cloudflare, timeout, failed

	var message: String {
		switch self {
		case .node: "Install Node.js 22.12 or later on this Mac, then try again."
		case .busy: "Another app is using the sign-in port. Finish any other Codex sign-in and try again."
		case .cloudflare: "Sign in to Cloudflare with the account that runs tiny-harness. Then OpenAI will open automatically."
		case .timeout: "This sign-in expired. Try again for a fresh link."
		case .failed: "Codex couldn’t finish signing in. Try again in a moment."
		}
	}
}

@MainActor @Observable
final class PlanConnect {
	let plan: Plan
	var link: URL?
	private var instance: String?
	var command: String? { instance.map { "npx wrangler@4.172.0 containers ssh \($0) -- sh /opt/codex-login.sh" } }
	var browserSignIn: Bool { Platform.signInCodex != nil && app.api.base == DEFAULT_SERVER }
	var codexIssue: CodexSignInError?
	private(set) var needsCheck = false
	var opened = false
	private var geminiAttempt: String?
	var code = ""
	var error: String?
	var sending = false
	var preparing = false
	var slow = false

	@ObservationIgnored private let app: AppModel

	init(app: AppModel, plan: Plan) {
		self.app = app
		self.plan = plan
	}

	// The address takes a few seconds to prepare, so it is asked for as soon as the person is about to need it.
	func prepare(reset: Double? = nil, check: Bool = false) async {
		guard !preparing, app.plans.contains(plan) else { return }
		preparing = true
		defer { preparing = false }
		link = nil
		opened = false
		do {
			let path = "/\(plan.rawValue)" + (check ? "/check" : "")
			let step = try await app.api.object("POST", path, reset.map { ["reset": $0] })
			try Task.checkCancellation()
			if let info = step[plan.rawValue] as? [String: Any] {
				// Another device already connected. Show the current plan, even if it has since expired.
				app.me?[plan] = try JSONDecoder().decode(PlanInfo.self, from: JSONSerialization.data(withJSONObject: info))
				error = nil
			} else if plan == .claude {
				guard step["step"] as? String == "terminal", let path = step["path"] as? String,
					path.hasPrefix("/api/claude/terminal/"), path.hasSuffix("/"),
					UUID(uuidString: String(path.dropFirst("/api/claude/terminal/".count).dropLast())) != nil else { return show("failed") }
				link = URL(string: path, relativeTo: app.api.base)?.absoluteURL
				error = check ? "Claude Code hasn’t confirmed your subscription yet. Finish in the terminal and check again." : nil
			} else if plan == .codex {
				guard step["step"] as? String == "terminal", let id = step["instance"] as? String,
					id.utf8.count == 64, id.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { return show("failed") }
				instance = id
				needsCheck = false
				error = check ? (browserSignIn ? "Codex didn’t confirm your sign-in. Try again." : "Codex hasn’t confirmed your sign-in yet. Finish in Terminal and check again.") : nil
			} else if step["step"] as? String == "open", let attempt = step["attempt"] as? String,
				let url = (step["url"] as? String).flatMap(URL.init(string:)),
				url.scheme == "https", url.host == "accounts.google.com", (url.port ?? 443) == 443 {
				geminiAttempt = attempt
				link = url
				app.me?[plan] = nil
			} else { show(step["reason"] as? String) }
		} catch {
			show("failed")
		}
	}

	func signInCodex() async {
		guard browserSignIn, let signIn = Platform.signInCodex, !sending else { return }
		sending = true
		defer { sending = false; link = nil }
		error = nil
		// If the save failed, retry just that step while the CLI is still signed in.
		if needsCheck { return await prepare(check: true) }
		instance = nil
		await prepare()
		guard let instance, !Task.isCancelled else { return }
		do {
			try await signIn(instance, codexIssue == .cloudflare) { self.link = $0 }
			try Task.checkCancellation()
			codexIssue = nil
			needsCheck = true
			await prepare(check: true)
		} catch {
			guard !Task.isCancelled else { return }
			codexIssue = error as? CodexSignInError ?? .failed
			self.error = codexIssue?.message
		}
	}

	func open() {
		guard let link else { return }
		Platform.open(link)
		opened = true
		error = nil
	}

	// The code changed. A pasted code is sent at once; there is nothing else to do with it.
	func edited(from old: String, to new: String) async {
		// A refused code is cleared for the next one, and what was wrong with it stays until something is typed.
		guard !new.isEmpty else { return }
		error = nil
		if new.count - old.count > 1, new.trimmingCharacters(in: .whitespacesAndNewlines).count >= 8 { await submit() }
	}

	func submit() async {
		let value = code.trimmingCharacters(in: .whitespacesAndNewlines)
		guard plan == .gemini, !sending, link != nil, let attempt = geminiAttempt, !value.isEmpty else { return }
		geminiAttempt = nil
		code = ""
		sending = true
		let timer = Task {
			try? await Task.sleep(for: .milliseconds(250))
			if !Task.isCancelled { slow = true }
		}
		defer {
			timer.cancel()
			slow = false
			sending = false
		}
		do {
			let step = try await app.api.object("POST", "/\(plan.rawValue)/code", ["code": value, "attempt": attempt])
			if step["step"] as? String == "connected", let info = step[plan.rawValue] as? [String: Any] {
				let data = try JSONSerialization.data(withJSONObject: info)
				app.connected(plan, info: try JSONDecoder().decode(PlanInfo.self, from: data))
			} else {
				link = nil
				let reason = step["reason"] as? String
				show(reason)
				if reason == "code" { await prepare() }
			}
		} catch is SignedOut {
		} catch {
			link = nil
			show("failed")
		}
	}

	private func show(_ reason: String?) {
		if plan == .codex {
			error = "Couldn’t reach your Codex machine. Try again in a moment."
		} else if plan == .gemini {
			error = switch reason {
			case "expired": "This sign-in expired or was replaced. Try again for a new link."
			case "code": "That code didn’t work. Open Google again for a new code."
			default: "Gemini couldn’t finish connecting. Try signing in again."
			}
		} else {
			error = "Couldn’t reach your Claude Code terminal. Try again in a moment."
		}
	}
}
