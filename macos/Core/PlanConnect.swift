// Claude Code and Antigravity prepare their own sign-in links. The app opens the page and returns the code.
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
	// What a refused connection means for the person. Claude Code's own wording is not shown: it speaks of a terminal.
	static let refusals = [
		"code": "That code didn't work. Each code works once, for a few minutes. Open claude.ai again for a new one.",
		"policy": "Your Claude organization doesn't allow connecting Claude outside Anthropic's own apps. Ask its admin, or use a personal plan.",
		"on-hold": "Anthropic has put this Claude account on hold. claude.ai has the details.",
		"failed": "Claude couldn't finish connecting. Open claude.ai again and try once more.",
	]

	var link: URL?
	private var instance: String?
	var command: String? { instance.map { "npx wrangler@4.172.0 containers ssh \($0) -- sh /opt/codex-login.sh" } }
	var browserSignIn: Bool { Platform.signInCodex != nil && app.api.base == DEFAULT_SERVER }
	var codexIssue: CodexSignInError?
	private(set) var needsCheck = false
	var opened = false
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
			let path = check ? "/codex/check" : "/\(plan.rawValue)"
			let step = try await app.api.object("POST", path, reset.map { ["reset": $0] })
			try Task.checkCancellation()
			if let info = step[plan.rawValue] as? [String: Any] {
				// Another device already connected. Show the current plan, even if it has since expired.
				app.me?[plan] = try JSONDecoder().decode(PlanInfo.self, from: JSONSerialization.data(withJSONObject: info))
				error = nil
			} else if plan == .codex {
				guard step["step"] as? String == "terminal", let id = step["instance"] as? String,
					id.utf8.count == 64, id.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { return show("failed") }
				instance = id
				needsCheck = false
				error = check ? (browserSignIn ? "Codex didn’t confirm your sign-in. Try again." : "Codex hasn’t confirmed your sign-in yet. Finish in Terminal and check again.") : nil
			} else if step["step"] as? String == "open", let url = (step["url"] as? String).flatMap(URL.init(string:)),
				plan != .gemini || (url.scheme == "https" && url.host == "accounts.google.com" && (url.port ?? 443) == 443) {
				link = url
				if plan == .gemini { app.me?[plan] = nil }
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
		guard !sending, link != nil, !value.isEmpty else { return }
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
			let step = try await app.api.object("POST", "/\(plan.rawValue)/code", ["code": value])
			if step["step"] as? String == "connected", let info = step[plan.rawValue] as? [String: Any] {
				let data = try JSONSerialization.data(withJSONObject: info)
				app.connected(plan, info: try JSONDecoder().decode(PlanInfo.self, from: data))
			} else {
				show(step["reason"] as? String)
				code = ""
				// Claude can return a fresh link. Antigravity needs a new sign-in attempt.
				if plan == .gemini { await prepare() }
				else if let again = (step["again"] as? String).flatMap(URL.init(string:)) {
					link = again
					opened = false
				}
			}
		} catch is SignedOut {
		} catch {
			show("failed")
		}
	}

	private func show(_ reason: String?) {
		if plan == .codex {
			error = "Couldn’t reach your Codex machine. Try again in a moment."
		} else if plan == .gemini {
			error = reason == "code" ? "That code didn’t work. Open Google again for a new code." : "Gemini couldn’t finish connecting. Try signing in again."
		} else {
			error = Self.refusals[reason ?? "failed"] ?? Self.refusals["failed"]
		}
	}
}
