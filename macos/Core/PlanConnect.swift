// Claude Code opens in its own terminal. Only Antigravity accepts a code here.
import Foundation
import Observation

@MainActor @Observable
final class PlanConnect {
	let plan: Plan
	var link: URL?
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
	func prepare(reset: Double? = nil, check: Bool = false) async {
		guard !preparing, plan != .codex, app.plans.contains(plan) else { return }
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
			error = "Couldn’t reach your Claude Code terminal. Try again in a moment."
		}
	}
}
