// The person's plan: sign in through the CLI, or inspect and disconnect a connected plan.
import SwiftUI

struct PlansSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var detail: Sheet?

	var body: some View {
		SheetPage(title: "AI Providers", lede: "Use your plans across all your devices.") {
			Section {
				if app.plans.isEmpty { Text("No AI providers are available for this account.").foregroundStyle(.secondary) }
				ForEach(app.plans, id: \.self) { plan in
					let state = app.me?[plan]?.state
					let name = app.planName(plan)
					let action = state == "connected" ? "Manage" : state == "ended" ? "Reconnect" : "Connect"
					HStack(spacing: 12) {
						Image(plan.rawValue).resizable().scaledToFit().frame(width: 24, height: 24).accessibilityHidden(true)
						VStack(alignment: .leading, spacing: 2) {
							Text(name).fontWeight(.medium)
							Group {
								switch state {
								case "connected": Text("\(Image(systemName: "checkmark.circle.fill")) Connected").foregroundStyle(.tint)
								case "ended": Text("\(Image(systemName: "exclamationmark.square.fill")) Connection ended").foregroundStyle(.red)
								default: Text("Not connected").foregroundStyle(.secondary)
								}
							}
							.font(.subheadline)
						}
						Spacer(minLength: 0)
						Button("\(action)…") { detail = .plan(plan) }
							.accessibilityLabel("\(action) \(name)")
					}
					.padding(.vertical, 2)
				}
			}
		}
		.toolbar {
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
		.sheet(item: $detail) { SheetView(sheet: $0) }
	}
}

// Close only this plan, whether it came from AI Providers or directly from the composer.
private struct DisconnectPlan: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let plan: Plan

	var body: some View {
		Button("Disconnect…", role: .destructive) {
			Task { if await app.disconnect(plan) { dismiss() } }
		}
	}
}

struct PlanSheet: View {
	@Environment(AppModel.self) private var app
	let plan: Plan

	var body: some View {
		if app.me?[plan]?.state == "connected" { ConnectedPlan(plan: plan) }
		else if plan == .codex {
			let connect = PlanConnect(app: app, plan: plan)
			if connect.browserSignIn { CodexBrowser(connect: connect) }
			else { CodexSteps(connect: connect) }
		} else if plan == .claude {
			ClaudeSteps(connect: PlanConnect(app: app, plan: plan))
		} else { ConnectSteps(connect: PlanConnect(app: app, plan: plan)) }
	}
}

private struct CodexBrowser: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State var connect: PlanConnect
	@State private var attempt = 0

	private var action: String {
		if connect.link != nil { return "Reopen Browser" }
		if connect.codexIssue == .cloudflare { return "Sign In to Cloudflare" }
		return connect.error == nil ? "Sign In with ChatGPT" : "Try Again"
	}

	private var status: String {
		if connect.link != nil { return "Finish signing in with OpenAI" }
		if connect.codexIssue == .cloudflare { return "Sign in to Cloudflare first" }
		if !connect.sending { return "Sign in on OpenAI’s website" }
		return connect.needsCheck ? "Saving your connection…" : "Preparing sign-in…"
	}

	var body: some View {
		let ended = app.me?[.codex]?.state == "ended"
		SheetPage(title: ended ? "Reconnect ChatGPT" : "Connect ChatGPT",
			lede: "Use your ChatGPT plan on Mac, iPhone, and the web. Your sessions keep running even when your Mac is asleep.") {
			Section {
				LabeledContent {
					if connect.sending { ProgressView().controlSize(.small) }
				} label: {
					Label(status, systemImage: "safari")
				}
				if connect.codexIssue == .cloudflare, let message = connect.error {
					Text(message).fixedSize(horizontal: false, vertical: true)
				} else {
					SheetError(text: connect.error)
				}
				if !connect.sending && connect.codexIssue == .node { Link("Get Node.js", destination: URL(string: "https://nodejs.org/en/download")!) }
			} footer: {
				SheetNote(text: "Codex keeps your login on your private Cloudflare machine, separate from your projects.", symbol: "lock")
			}
		}
		.toolbar {
			if ended {
				ToolbarItem(placement: .sheetAside) { DisconnectPlan(plan: .codex).disabled(connect.sending) }
			}
			ToolbarItem(placement: .cancellationAction) { Button(connect.sending ? "Cancel" : "Not Now") { dismiss() } }
			ToolbarItem(placement: .confirmationAction) {
				Button(action) {
					if connect.link != nil { connect.open() }
					else { attempt += 1 }
				}
				.disabled(connect.sending && connect.link == nil)
			}
		}
		.task(id: attempt) { if attempt > 0 { await connect.signInCodex() } }
	}
}

// Codex signs in on the private machine. Only the command, never the sign-in code, passes through the app.
private struct CodexSteps: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State var connect: PlanConnect
	@State private var copied = false

	var body: some View {
		let ended = app.me?[.codex]?.state == "ended"
		SheetPage(title: ended ? "Reconnect ChatGPT" : "Connect ChatGPT",
			lede: "Sign in once on your private Cloudflare machine. You can then use your ChatGPT plan on all your devices.") {
			Section {
				if let command = connect.command {
					// The machine ID is not a word. Don't insert hyphens when it wraps on the phone.
					Text(verbatim: command).typesettingLanguage(.explicit(.init(identifier: "zxx")))
						.textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
					Button(copied ? "Copied" : "Copy Command") {
						Clipboard.copy(command)
						copied = true
					}
					.task(id: copied) {
						guard copied else { return }
						try? await Task.sleep(for: .seconds(1.6))
						copied = false
					}
				} else if connect.preparing {
					Text("Starting your Codex machine…")
				} else {
					Button("Try Again") { Task { await connect.prepare() } }
				}
			} header: {
				Text("1. Run this in Terminal on your Mac")
			} footer: {
				Text("Use Node.js and Wrangler signed in to your Cloudflare account.")
			}
			Section("2. Sign in with ChatGPT") {
				Text("Open the link in Terminal and enter the code only on OpenAI’s page. Come back here within 10 minutes to check the connection.")
				SheetError(text: connect.error)
			}
		}
		.toolbar {
			if ended {
				ToolbarItem(placement: .sheetAside) { DisconnectPlan(plan: .codex).disabled(connect.preparing) }
			}
			ToolbarItem(placement: .cancellationAction) { Button("Not Now") { dismiss() } }
			ToolbarItem(placement: .confirmationAction) {
				Button { Task { await connect.prepare(check: true) } } label: {
					BusyLabel(title: "Check Connection", busy: connect.preparing && connect.command != nil)
				}
				.disabled(connect.preparing || connect.command == nil)
			}
		}
		.task { await connect.prepare() }
	}
}

private struct ClaudeSteps: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State var connect: PlanConnect

	var body: some View {
		let ended = app.me?[.claude]?.state == "ended"
		SheetPage(title: ended ? "Reconnect Claude" : "Connect Claude", lede: "Use your own plan in Claude Code on a private machine, separate from your projects.") {
			Section {
				if connect.link == nil && !connect.preparing {
					Button("Try Again") { Task { await connect.prepare() } }
				} else {
					Button(connect.link == nil ? "Starting Terminal…" : "Open Terminal in Browser") { connect.open() }
						.disabled(connect.link == nil)
				}
				SheetError(text: connect.error)
			} footer: {
				SheetNote(text: "Use this same tiny-harness account in your browser. Press Return in the terminal and follow Claude Code’s instructions. Then come back here and check the connection.", symbol: "lock")
			}
		}
		.toolbar {
			if ended {
				ToolbarItem(placement: .sheetAside) { DisconnectPlan(plan: .claude).disabled(connect.preparing) }
			}
			ToolbarItem(placement: .cancellationAction) { Button("Not Now") { dismiss() } }
			ToolbarItem(placement: .confirmationAction) {
				Button("Check Connection") { Task { await connect.prepare(check: true) } }
					.disabled(connect.preparing || connect.link == nil)
			}
		}
		.task { await connect.prepare() }
	}
}

private struct ConnectSteps: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State var connect: PlanConnect
	@FocusState private var typing: Bool

	private var ended: Bool { app.me?[connect.plan]?.state == "ended" }
	private var lede: String {
		ended ? "Your connection ended. Starting a new sign-in clears Gemini’s conversation memory. Your messages and project files stay."
			: "Gemini runs through Antigravity on your Google AI Pro or Ultra plan. It won’t spend extra credits."
	}

	var body: some View {
		let title = ended ? "Reconnect \(app.planName(connect.plan))" : "Connect Gemini"
		let site = "Google"
		SheetPage(title: title, lede: lede) {
			Section("1. Sign in with Google") {
				if connect.link == nil && !connect.preparing && (connect.error != nil || (ended)) {
					let reset = ended ? app.me?[.gemini]?.connectedAt : nil
					Button(connect.error == nil ? "Start Sign-In" : "Try Again") {
						connect.error = nil
						Task { await connect.prepare(reset: reset) }
					}
				} else {
					LabeledContent(connect.opened ? "Opened in your browser" : connect.link == nil ? "Preparing sign-in…" : "Google shows you a code") {
						Button("Open \(site)") {
							connect.open()
							typing = true
						}
						.disabled(connect.link == nil || connect.sending)
					}
				}
			}
			Section {
				SecureField("Code", text: $connect.code, prompt: Text("Code from \(site)"))
					.focused($typing)
					.typedExactly()
					.disabled(connect.sending || connect.link == nil)
					.onSubmit { Task { await connect.submit() } }
					.onChange(of: connect.code) { old, new in Task { await connect.edited(from: old, to: new) } }
					.accessibilityIdentifier("\(connect.plan.rawValue)-code")
				SheetError(text: connect.error)
			} header: {
				Text("2. Paste the code from Google")
			} footer: {
				SheetNote(text: "Paste the code here within 10 minutes. We pass it to Antigravity on your private machine. Your password stays with Google.", symbol: "lock")
			}
		}
		.toolbar {
			if ended {
				ToolbarItem(placement: .sheetAside) { DisconnectPlan(plan: connect.plan).disabled(connect.preparing || connect.sending) }
			}
			ToolbarItem(placement: .cancellationAction) { Button("Not Now") { dismiss() } }
			ToolbarItem(placement: .confirmationAction) {
				Button { Task { await connect.submit() } } label: { BusyLabel(title: "Connect", busy: connect.slow) }
					.disabled(connect.sending || connect.code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
			}
		}
		// Preparing a replacement Antigravity home discards its history. Wait for an explicit request.
		.task { if !ended { await connect.prepare() } }
	}
}

// The connected plan: how much of its limits is used, when it was connected, and Disconnect.
private struct ConnectedPlan: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let plan: Plan

	private func day(_ ms: Double?) -> String {
		guard let ms else { return "" }
		return Date(timeIntervalSince1970: ms / 1000).formatted(.dateTime.month(.wide).day().year())
	}

	var body: some View {
		let name = app.planName(plan)
		let lede = switch plan {
		case .claude: "Claude sessions count toward your plan’s limits, just as they do in Claude Code on your computer."
		case .gemini: "Antigravity uses your plan’s allowance and won’t spend extra credits."
		case .codex: "Sessions and their threads share your ChatGPT allowance."
		}
		SheetPage(title: "\(name) Is Connected", lede: lede) {
			if let usage = app.usage[plan], !usage.isEmpty {
				Section("Usage") {
					ForEach(usage, id: \.name) { window in
						ProgressView(value: Double(min(100, window.percent)), total: 100) {
							Text(window.name)
						} currentValueLabel: {
							Text("\(window.percent)% used").foregroundStyle(window.percent >= 95 ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
						}
						// A limit nearly reached is red, because it is about to stop the work.
						.tint(window.percent >= 75 ? .red : .accentColor)
						.accessibilityLabel("\(window.name), \(window.percent)% used")
					}
				}
			}
			Section {
				LabeledContent("Plan", value: plan == .gemini ? "Google AI Pro or Ultra" : "Your \(name) plan")
				LabeledContent("Connected", value: day(app.me?[plan]?.connectedAt))
				if let expiry = app.me?[plan]?.expiresAt { LabeledContent("Good until", value: day(expiry)) }
			}
		}
		.toolbar {
			ToolbarItem(placement: .sheetAside) { DisconnectPlan(plan: plan) }
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
	}
}
