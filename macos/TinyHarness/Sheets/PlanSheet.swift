// The person's plan: sign in through the CLI, or inspect and disconnect a connected plan.
import SwiftUI

struct PlansSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	// The plan being connected, on the Mac.
	@State private var connecting: Plan?

	var body: some View {
		SheetPage(title: "AI Providers", lede: "Use your plans across all your devices.") {
			if app.plans.isEmpty { Section { Text("No AI providers are available for this account.").foregroundStyle(.secondary) } }
			// A phone goes on to a page for each plan. The Mac's window has room for all of them here.
			if Th.phone {
				Section {
					ForEach(app.plans, id: \.self) { plan in
						NavigationLink(value: Sheet.plan(plan)) {
							HStack {
								ProviderLabel(plan: plan)
								Spacer(minLength: 0)
								Text(app.me?[plan]?.state == "connected" ? "Manage" : connect(plan)).foregroundStyle(.secondary)
							}
						}
						.accessibilityIdentifier("plan-\(plan.rawValue)")
					}
				}
			} else {
				ForEach(app.plans, id: \.self) { plan in
					Section {
						HStack {
							ProviderLabel(plan: plan, dated: true)
							Spacer(minLength: 0)
							if app.me?[plan]?.state == "connected" {
								Button("Disconnect…") { Task { await app.disconnect(plan) } }
									.accessibilityLabel("Disconnect \(app.planName(plan))")
							} else {
								Button("\(connect(plan))…") { connecting = plan }
									.accessibilityLabel("\(connect(plan)) \(app.planName(plan))")
							}
						}
						.accessibilityElement(children: .contain)
						.accessibilityIdentifier("plan-\(plan.rawValue)")
						if app.me?[plan]?.state == "connected" { PlanUsage(plan: plan) }
					}
				}
			}
		}
		.sheetBar {
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
		.sheet(item: $connecting) { SheetView(sheet: .plan($0)) }
		// The page shows the plan once it is connected, so its sheet has nothing left to say.
		.onChange(of: connecting.flatMap { app.me?[$0]?.state }) { _, state in if state == "connected" { connecting = nil } }
	}

	private func connect(_ plan: Plan) -> String { app.me?[plan]?.state == "ended" ? "Reconnect" : "Connect" }
}

// A provider's mark and name, and whether its plan is connected, with the dates where nothing else says them.
private struct ProviderLabel: View {
	@Environment(AppModel.self) private var app
	let plan: Plan
	var dated = false

	private var connected: String {
		guard dated, let info = app.me?[plan], let since = info.connectedAt else { return "Connected" }
		return "Connected \(day(since))" + (info.expiresAt.map { ", good until \(day($0))" } ?? "")
	}

	var body: some View {
		HStack(spacing: 12) {
			Image(plan.rawValue).resizable().scaledToFit().frame(width: 24, height: 24).accessibilityHidden(true)
			VStack(alignment: .leading, spacing: 2) {
				Text(app.planName(plan)).fontWeight(.medium)
				Group {
					switch app.me?[plan]?.state {
					case "connected": Text("\(Image(systemName: "checkmark.circle.fill")) \(connected)").foregroundStyle(.tint)
					case "ended": Text("\(Image(systemName: "exclamationmark.square.fill")) Connection ended").foregroundStyle(.red)
					default: Text("Not connected").foregroundStyle(.secondary)
					}
				}
				.font(.subheadline)
			}
		}
		.padding(.vertical, 2)
	}
}

// How much of a plan's limits is used, a limit to a row.
private struct PlanUsage: View {
	@Environment(AppModel.self) private var app
	let plan: Plan

	var body: some View {
		ForEach(app.usage[plan] ?? [], id: \.name) { window in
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

private func day(_ ms: Double) -> String {
	Date(timeIntervalSince1970: ms / 1000).formatted(.dateTime.month(.wide).day().year())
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
			CodexSteps(connect: PlanConnect(app: app, plan: plan))
		} else if plan == .claude {
			ClaudeSteps(connect: PlanConnect(app: app, plan: plan))
		} else { ConnectSteps(connect: PlanConnect(app: app, plan: plan)) }
	}
}

private struct CodexSteps: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State var connect: PlanConnect
	@State private var copied = false
	@State private var retry = 0

	var body: some View {
		let ended = app.me?[.codex]?.state == "ended"
		SheetPage(title: ended ? "Reconnect ChatGPT" : "Connect ChatGPT",
			lede: "Codex uses your ChatGPT plan on a private machine, separate from your projects.") {
			Section {
				if !connect.code.isEmpty && connect.error == nil {
					LabeledContent {
						Button(copied ? "Copied" : "Copy Code") {
							Clipboard.copy(connect.code)
							copied = true
						}
					} label: {
						Text(verbatim: connect.code).monospaced().textSelection(.enabled)
					}
					Text("Enter this code only at auth.openai.com. Never share it with anyone.")
					Link("Open OpenAI", destination: URL(string: "https://auth.openai.com/codex/device")!)
				} else if connect.error == nil {
					Text("Preparing sign-in…")
				} else {
					SheetError(text: connect.error)
					Button("Try Again") { retry += 1 }
				}
			} header: {
				Text("Sign in with ChatGPT")
			} footer: {
				SheetNote(text: "Return here within 10 minutes. We’ll check for approval automatically. If prompted, enable device code login in ChatGPT’s security settings.", symbol: "lock")
			}
			if ended { PageActions { DisconnectPlan(plan: .codex) } }
		}
		.sheetBar {
			if ended {
				ToolbarItem(placement: .sheetAside) { DisconnectPlan(plan: .codex) }
			}
			ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
		}
		.task(id: retry) {
			copied = false
			await connect.prepareCodex()
			while !Task.isCancelled && !connect.code.isEmpty && connect.error == nil {
				do { try await Task.sleep(for: .seconds(4)) } catch { return }
				await connect.prepareCodex()
			}
		}
		.onDisappear { Task { await connect.cancelCodex() } }
	}
}

private struct ClaudeSteps: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State var connect: PlanConnect

	var body: some View {
		let ended = app.me?[.claude]?.state == "ended"
		SheetPage(title: ended ? "Reconnect Claude" : "Connect Claude",
			lede: "Use your Pro or Max plan with Claude Code on your private machine.") {
			Section("1. Sign in with Claude") {
				if connect.link == nil && !connect.preparing && connect.error != nil {
					Button("Try Again") { Task { await connect.prepare() } }
				} else {
					Button(connect.link == nil ? "Preparing sign-in…" : "Open Claude") { connect.open() }
						.disabled(connect.link == nil || connect.sending)
				}
			}
			Section {
				if connect.sending {
					Text("Connecting…")
				} else {
					LabeledContent("Paste into Claude Code") {
						PasteButton(payloadType: String.self) { items in
							if let text = items.first { Task { await connect.pasteClaude(text) } }
						}
						.disabled(connect.link == nil)
					}
				}
				SheetError(text: connect.error)
			} header: {
				Text("2. Copy the code from Claude")
			} footer: {
				SheetNote(text: "Return here within 10 minutes. Paste only the one-time code from claude.ai.", symbol: "lock")
			}
			if ended { PageActions { DisconnectPlan(plan: .claude).disabled(connect.preparing || connect.sending) } }
		}
		.sheetBar {
			if ended {
				ToolbarItem(placement: .sheetAside) { DisconnectPlan(plan: .claude).disabled(connect.preparing || connect.sending) }
			}
			ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
		}
		.task { await connect.prepare() }
		.onDisappear { Task { await connect.cancelClaude() } }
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
			PageActions {
				if ended { DisconnectPlan(plan: connect.plan).disabled(connect.preparing || connect.sending) }
				submit
			}
		}
		.sheetBar {
			if ended {
				ToolbarItem(placement: .sheetAside) { DisconnectPlan(plan: connect.plan).disabled(connect.preparing || connect.sending) }
			}
			ToolbarItem(placement: .cancellationAction) { Button("Not Now") { dismiss() } }
			ToolbarItem(placement: .confirmationAction) { submit }
		}
		// Preparing a replacement Antigravity home discards its history. Wait for an explicit request.
		.task { if !ended { await connect.prepare() } }
	}

	private var submit: some View {
		Button { Task { await connect.submit() } } label: { BusyLabel(title: "Connect", busy: connect.slow) }
			.keyboardShortcut(.defaultAction)
			.disabled(connect.sending || connect.code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
	}
}

// The connected plan: how much of its limits is used, when it was connected, and Disconnect.
private struct ConnectedPlan: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@Environment(\.isPage) private var isPage
	let plan: Plan

	var body: some View {
		let name = app.planName(plan)
		let lede = switch plan {
		case .claude: "Claude sessions count toward your plan’s limits, just as they do in Claude Code on your computer."
		case .gemini: "Antigravity uses your plan’s allowance and won’t spend extra credits."
		case .codex: "Sessions and their threads share your ChatGPT allowance."
		}
		SheetPage(title: isPage ? name : "\(name) Is Connected", lede: lede) {
			if app.usage[plan]?.isEmpty == false { Section("Usage") { PlanUsage(plan: plan) } }
			Section {
				LabeledContent("Plan", value: plan == .gemini ? "Google AI Pro or Ultra" : "Your \(name) plan")
				if let since = app.me?[plan]?.connectedAt { LabeledContent("Connected", value: day(since)) }
				if let expiry = app.me?[plan]?.expiresAt { LabeledContent("Good until", value: day(expiry)) }
			}
			PageActions { DisconnectPlan(plan: plan) }
		}
		.sheetBar {
			ToolbarItem(placement: .sheetAside) { DisconnectPlan(plan: plan) }
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
	}
}
