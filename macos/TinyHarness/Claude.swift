// Connecting the person's Claude plan, as the page's Claude dialog does it (public/claude.js): two steps, open
// claude.ai and paste the code it shows, or the connected plan with its usage, its dates, and Disconnect. It runs
// Claude Code's own sign-in; the app only opens the claude.ai address and passes the code back.
import AppKit
import SwiftUI

struct ClaudeSheet: View {
	@Environment(AppModel.self) private var app

	var body: some View {
		DialogCard(small: true) {
			VStack(alignment: .leading, spacing: 0) {
				HStack(alignment: .top) {
					Icon(name: "spark").foregroundStyle(Th.white).frame(width: 36, height: 36).background(Th.red)
					Spacer()
					CloseButton { app.dialog = nil }.offset(x: 2, y: -4)
				}
				.padding(.bottom, 18)
				if app.connected { ConnectedPlan() } else { ConnectSteps() }
			}
			.padding(.horizontal, 22).padding(.top, 20).padding(.bottom, 18)
		}
	}
}

// What a refused connection means for the person. Claude Code's own wording is not shown: it speaks of a terminal.
private let refusals = [
	"code": "That code didn't work. Each code works once, for a few minutes. Open claude.ai again for a new one.",
	"policy": "Your Claude organization doesn't allow connecting Claude outside Anthropic's own apps. Ask its admin, or use a personal plan.",
	"on-hold": "Anthropic has put this Claude account on hold. claude.ai has the details.",
	"failed": "Claude couldn't finish connecting. Open claude.ai again and try once more.",
]

private struct ConnectSteps: View {
	@Environment(AppModel.self) private var app
	@State private var link: URL?
	@State private var opened = false
	@State private var code = ""
	@State private var error: String?
	@State private var badCode = false
	@State private var sending = false
	@State private var slow = false
	@State private var preparing = 0

	var body: some View {
		let ended = app.claudeState == "ended"
		VStack(alignment: .leading, spacing: 0) {
			DialogTitle(
				title: ended ? "reconnect claude" : "connect your claude plan",
				lede: ended
					? "Your Claude connection ended, so sessions can't run. Sign in again; your sessions and their files are untouched."
					: "Sign in to Claude once. Every session then runs on your plan, the way Claude Code does on your own computer."
			)
			VStack(alignment: .leading, spacing: 16) {
				HowStep(number: 1, done: opened, title: "Sign in on claude.ai") {
					OpenButton(link: link) {
						guard let link else { return }
						NSWorkspace.shared.open(link)
						opened = true
						error = nil
						badCode = false
					}
				}
				HowStep(number: 2, done: false, title: "Paste the code Claude shows you") {
					Field(placeholder: "Code from claude.ai", text: $code, invalid: badCode)
						.disabled(sending)
						.onSubmit { submit() }
						.onChange(of: code) { old, new in
							error = nil
							badCode = false
							// A pasted code is sent at once; there is nothing else to do with it.
							if new.count - old.count > 1, new.trimmingCharacters(in: .whitespacesAndNewlines).count >= 8 { submit() }
						}
				}
			}
			.padding(.top, 20)
			FieldError(text: error).padding(.top, 12)
			HStack(alignment: .top, spacing: 10) {
				Icon(name: "padlock", size: 14).padding(.top, 2)
				Text("This is Claude Code's own sign-in. tiny-harness never sees your password, and the connection is encrypted and never placed in a session's machine.")
					.font(.jost(12.5)).lineSpacing(2).fixedSize(horizontal: false, vertical: true)
			}
			.foregroundStyle(Th.ink3)
			.padding(.top, 18)
			HStack(spacing: 8) {
				Spacer()
				PlainButton(title: "Not now", kind: .ghost) { app.dialog = nil }
				Button { submit() } label: {
					HStack(spacing: 8) {
						Text("Connect").font(.jost(14, 600))
						if slow { Spinner(size: 8) }
					}
					.foregroundStyle(Th.white)
					.padding(.horizontal, 14).frame(height: 34)
					.background(Th.red)
					.contentShape(Rectangle())
				}
				.buttonStyle(.plain)
				.keyboardShortcut(.defaultAction)
				.disabled(sending)
			}
			.padding(.top, 22)
		}
		.task { await prepare() }
	}

	// The claude.ai address takes a few seconds to prepare, so the dialog asks for it as soon as it opens.
	private func prepare() async {
		#if DEBUG
		if Fixture.active { return link = URL(string: "https://claude.ai") }
		#endif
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

	private func show(_ reason: String?) {
		error = refusals[reason ?? "failed"] ?? refusals["failed"]
		badCode = reason == "code"
	}

	private func submit() {
		let value = code.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !sending, !value.isEmpty else { return }
		sending = true
		Task {
			// Claude Code takes a few seconds to finish; the button says so only if it takes that long.
			let timer = Task { try? await Task.sleep(for: .milliseconds(250)); if !Task.isCancelled { slow = true } }
			defer { timer.cancel(); slow = false; sending = false }
			do {
				let step = try await app.api.object("POST", "/claude/code", ["code": value])
				if step["step"] as? String == "connected", let info = step["claude"],
				   let data = try? JSONSerialization.data(withJSONObject: info) {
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
	}
}

// A numbered step the person follows: a blue circle with its number, yellow with a check once done.
private struct HowStep<Content: View>: View {
	let number: Int
	let done: Bool
	let title: String
	@ViewBuilder let content: () -> Content

	var body: some View {
		Grid(alignment: .leading, horizontalSpacing: 12, verticalSpacing: 8) {
			GridRow {
				ZStack {
					Circle().fill(done ? Th.yellow : Th.blueMark)
					if done { Icon(name: "check", size: 13, weight: 2.6).foregroundStyle(Th.black) }
					else { Text("\(number)").font(.jost(12.5, 700)).foregroundStyle(Th.white) }
				}
				.frame(width: 24, height: 24)
				.animation(Th.ease(0.3), value: done)
				Text(title).font(.jost(14.5, 600))
			}
			GridRow {
				Color.clear.frame(width: 24, height: 1)
				content()
			}
		}
	}
}

// Open claude.ai. Until the address is ready it says so, at the same size.
private struct OpenButton: View {
	let link: URL?
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			HStack(spacing: 8) {
				Text(link == nil ? "Preparing sign-in" : "Open claude.ai").font(.jost(14, 600))
				if link == nil { Spinner(size: 8) } else { Icon(name: "external", size: 14) }
			}
			.foregroundStyle(link == nil ? Th.ink3 : Th.ink)
			.frame(maxWidth: .infinity).frame(height: 38)
			.background(hover && link != nil ? Th.fill : Th.surface)
			.edge()
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.disabled(link == nil)
		.onHover { hover = $0 }
	}
}

// The connected plan: how much of its limits is used, when it was connected, and Disconnect.
private struct ConnectedPlan: View {
	@Environment(AppModel.self) private var app

	private func day(_ ms: Double?) -> String {
		guard let ms else { return "" }
		return Date(timeIntervalSince1970: ms / 1000).formatted(.dateTime.month(.wide).day().year())
	}

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			DialogTitle(title: "claude is connected", lede: "Every session runs on your plan. What the agent does counts toward your plan's limits, as Claude Code on your computer would.")
			if !app.usage.isEmpty {
				VStack(spacing: 14) { ForEach(app.usage, id: \.name) { Meter(name: $0.name, percent: $0.percent) } }
					.padding(.top, 20).padding(.bottom, 2)
			}
			Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
				row("Plan", "Your Claude plan")
				Rectangle().fill(Th.line).frame(height: 1).gridCellUnsizedAxes(.horizontal)
				row("Connected", day(app.me?.claude?.connectedAt))
				Rectangle().fill(Th.line).frame(height: 1).gridCellUnsizedAxes(.horizontal)
				row("Good until", day(app.me?.claude?.expiresAt))
			}
			.edge()
			.padding(.top, 18)
			HStack(spacing: 8) {
				PlainButton(title: "Disconnect", kind: .danger) { Task { await app.disconnectClaude() } }
				Spacer()
				PrimaryButton(title: "Done") { app.dialog = nil }
					.keyboardShortcut(.defaultAction)
			}
			.padding(.top, 22)
		}
	}

	private func row(_ name: String, _ value: String) -> some View {
		GridRow {
			Text(name).font(.jost(14)).foregroundStyle(Th.ink3).padding(.horizontal, 14).padding(.vertical, 9)
			Text(value).font(.jost(14, 500)).padding(.horizontal, 14).padding(.vertical, 9)
				.frame(maxWidth: .infinity, alignment: .leading)
		}
	}
}
