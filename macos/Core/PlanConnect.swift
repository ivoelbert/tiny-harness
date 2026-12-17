// Claude Code and Antigravity prepare their own sign-in links. The app opens the page and returns the code.
import Foundation
import Observation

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
	var command: String?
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
		guard !preparing else { return }
		preparing = true
		defer { preparing = false }
		link = nil
		opened = false
		do {
			let path = check ? "/codex/check" : "/\(plan.rawValue)"
			let step = try await app.api.object("POST", path, reset.map { ["reset": $0] })
			if let info = step[plan.rawValue] as? [String: Any] {
				// Another device already connected. Show the current plan, even if it has since expired.
				app.me?[plan] = try JSONDecoder().decode(PlanInfo.self, from: JSONSerialization.data(withJSONObject: info))
				error = nil
			} else if plan == .codex {
				guard step["step"] as? String == "terminal", let id = step["instance"] as? String,
					id.utf8.count == 64, id.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { return show("failed") }
				command = "npx wrangler@4.172.0 containers ssh \(id) -- sh /opt/codex-login.sh"
				error = check ? "Codex hasn’t confirmed your sign-in yet. Finish in Terminal and check again." : nil
			} else if step["step"] as? String == "open", let url = (step["url"] as? String).flatMap(URL.init(string:)),
				plan != .gemini || (url.scheme == "https" && url.host == "accounts.google.com" && (url.port ?? 443) == 443) {
				link = url
				if plan == .gemini { app.me?.gemini = nil }
			} else { show(step["reason"] as? String) }
		} catch {
			show("failed")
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
