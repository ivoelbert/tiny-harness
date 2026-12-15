// Connecting the person's Claude plan, as the page does it (public/claude.js): open claude.ai, then paste the code
// it shows. This is Claude Code's own sign-in; the app only opens the claude.ai address the Worker prepared and
// passes the code back. The views that draw it are each platform's own (on the Mac, Sheets/ClaudeSheet.swift).
import Foundation
import Observation

@MainActor @Observable
final class ClaudeConnect {
	// What a refused connection means for the person. Claude Code's own wording is not shown: it speaks of a terminal.
	static let refusals = [
		"code": "That code didn't work. Each code works once, for a few minutes. Open claude.ai again for a new one.",
		"policy": "Your Claude organization doesn't allow connecting Claude outside Anthropic's own apps. Ask its admin, or use a personal plan.",
		"on-hold": "Anthropic has put this Claude account on hold. claude.ai has the details.",
		"failed": "Claude couldn't finish connecting. Open claude.ai again and try once more.",
	]

	// The claude.ai address to sign in at, once the Worker has prepared it.
	var link: URL?
	var opened = false
	var code = ""
	var error: String?
	var badCode = false
	var sending = false
	// The code has been with Claude Code long enough to say so.
	var slow = false

	@ObservationIgnored private let app: AppModel
	@ObservationIgnored private var preparing = 0

	init(app: AppModel) { self.app = app }

	// The address takes a few seconds to prepare, so it is asked for as soon as the person is about to need it.
	func prepare() async {
		preparing += 1
		let attempt = preparing
		link = nil
		opened = false
		do {
			let step = try await app.api.object("POST", "/claude")
			guard attempt == preparing else { return }
			if step["step"] as? String == "open", let url = (step["url"] as? String).flatMap(URL.init(string:)) { link = url }
			else { show(step["reason"] as? String) }
		} catch {
			if attempt == preparing { show("failed") }
		}
	}

	func open() {
		guard let link else { return }
		Platform.open(link)
		opened = true
		error = nil
		badCode = false
	}

	// The code changed. A pasted code is sent at once; there is nothing else to do with it.
	func edited(from old: String, to new: String) async {
		// A refused code is cleared for the next one, and what was wrong with it stays until something is typed.
		guard !new.isEmpty else { return }
		error = nil
		badCode = false
		if new.count - old.count > 1, new.trimmingCharacters(in: .whitespacesAndNewlines).count >= 8 { await submit() }
	}

	func submit() async {
		let value = code.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !sending, !value.isEmpty else { return }
		sending = true
		// Claude Code takes a few seconds to finish. The button says so only if it takes that long.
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
			let step = try await app.api.object("POST", "/claude/code", ["code": value])
			if step["step"] as? String == "connected", let info = step["claude"], let data = try? JSONSerialization.data(withJSONObject: info) {
				app.claudeConnected(try? JSONDecoder().decode(ClaudeInfo.self, from: data))
			} else {
				show(step["reason"] as? String)
				// A code works once, so a refused one comes with a fresh sign-in.
				if let again = (step["again"] as? String).flatMap(URL.init(string:)) {
					preparing += 1
					link = again
					opened = false
					code = ""
				}
			}
		} catch is SignedOut {
		} catch {
			show("failed")
		}
	}

	private func show(_ reason: String?) {
		error = Self.refusals[reason ?? "failed"] ?? Self.refusals["failed"]
		badCode = reason == "code"
	}
}
