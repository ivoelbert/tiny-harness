// Each provider uses the sign-in flow of its own CLI.
import Foundation
import Observation

@MainActor @Observable
final class PlanConnect {
	let plan: Plan
	var link: URL?
	private var claudeAttempt: String?
	private var deviceAttempt: String?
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
	func prepare(reset: Double? = nil) async {
		guard !preparing, plan != .codex, app.plans.contains(plan) else { return }
		preparing = true
		defer { preparing = false }
		link = nil
		opened = false
		if plan == .claude { error = nil }
		do {
			let path = plan == .claude ? "/claude/start" : "/gemini"
			let step = try await app.api.object("POST", path, reset.map { ["reset": $0] })
			try Task.checkCancellation()
			if let info = step[plan.rawValue] as? [String: Any] {
				// Another device already connected. Show the current plan, even if it has since expired.
				app.me?[plan] = try JSONDecoder().decode(PlanInfo.self, from: JSONSerialization.data(withJSONObject: info))
				error = nil
			} else if plan == .claude {
				guard step["step"] as? String == "open", let id = step["attempt"] as? String,
					UUID(uuidString: id) != nil, let address = step["url"] as? String,
					address.hasPrefix("https://claude.ai/oauth/authorize?"), let url = URL(string: address) else {
					return show(step["reason"] as? String)
				}
				claudeAttempt = id
				link = url
			} else if step["step"] as? String == "open", let attempt = step["attempt"] as? String,
				let url = (step["url"] as? String).flatMap(URL.init(string:)),
				url.scheme == "https", url.host == "accounts.google.com", (url.port ?? 443) == 443 {
				geminiAttempt = attempt
				link = url
				app.me?[plan] = nil
			} else { show(step["reason"] as? String) }
		} catch let refusal as APIError where refusal.status == 409 {
			error = refusal.message
		} catch {
			show("failed")
		}
	}

	func pasteClaude(_ text: String) async {
		guard plan == .claude, !sending, let id = claudeAttempt else { return }
		let line = text.trimmingCharacters(in: .whitespacesAndNewlines)
		guard line.utf8.count <= 2048, line.wholeMatch(of: /[!-~]+#[!-~]+/) != nil else {
			error = "Copy the full code from Claude, including the #, then paste again."
			return
		}
		sending = true
		error = nil
		defer { sending = false }
		do {
			try await app.api.pasteIntoClaude(line, attempt: id)
			while claudeAttempt == id {
				let step = try await app.api.object("POST", "/claude/status", ["attempt": id])
				guard claudeAttempt == id else { return }
				if step["step"] as? String == "pending" {
					try await Task.sleep(for: .seconds(1))
					continue
				}
				claudeAttempt = nil
				link = nil
				if step["step"] as? String == "connected", let info = step["claude"] as? [String: Any] {
					let data = try JSONSerialization.data(withJSONObject: info)
					app.connected(.claude, info: try JSONDecoder().decode(PlanInfo.self, from: data))
				} else { show(step["reason"] as? String) }
				return
			}
		} catch {
			if let refusal = error as? APIError, refusal.status == 409 { self.error = refusal.message }
			else { show("failed") }
			await cancelClaude()
		}
	}

	func cancelClaude() async {
		guard let id = claudeAttempt else { return }
		claudeAttempt = nil
		link = nil
		_ = try? await app.api.call("POST", "/claude/cancel", ["attempt": id])
	}

	// A check only polls this login. Dismissing a stale sheet cannot disconnect
	// a plan that another device has since connected.
	func prepareCodex() async {
		guard !preparing, app.plans.contains(.codex), plan == .codex else { return }
		preparing = true
		defer { preparing = false }
		error = nil
		do {
			let step = try await app.api.object("POST", deviceAttempt == nil ? "/codex" : "/codex/check",
				deviceAttempt.map { ["attempt": $0] })
			try Task.checkCancellation()
			if let info = step["codex"] as? [String: Any] {
				let data = try JSONSerialization.data(withJSONObject: info)
				app.connected(.codex, info: try JSONDecoder().decode(PlanInfo.self, from: data))
				deviceAttempt = nil
				code = ""
			} else if step["step"] as? String == "device", let id = step["attempt"] as? String,
				UUID(uuidString: id) != nil, let value = step["code"] as? String,
				value.wholeMatch(of: /[A-Z0-9]{3,6}-[A-Z0-9]{3,6}/) != nil {
				deviceAttempt = id
				code = value
			} else if step["step"] as? String != "pending" || deviceAttempt == nil {
				deviceAttempt = nil
				code = ""
				switch step["reason"] as? String {
				case "expired": error = "This sign-in ended. Try again for a new code."
				case "busy": error = "Wait for your Codex turns to finish, then try again."
				default: show("failed")
				}
			}
		} catch {
			guard !Task.isCancelled else { return }
			if let refusal = error as? APIError, refusal.status == 409 { self.error = refusal.message }
			else { show("failed") }
		}
	}

	func cancelCodex() async {
		guard let id = deviceAttempt else { return }
		deviceAttempt = nil
		code = ""
		_ = try? await app.api.call("POST", "/codex/cancel", ["attempt": id])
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
		} catch let refusal as APIError where refusal.status == 409 {
			link = nil
			error = refusal.message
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
			error = switch reason {
			case "expired": "This sign-in ended. Try again for a new link."
			case "code": "Claude Code couldn’t use that code. Sign in again for a new one."
			case "busy": "Wait for your Claude turns to finish, then try again."
			default: "Couldn’t reach Claude Code. Try again in a moment."
			}
		}
	}
}
