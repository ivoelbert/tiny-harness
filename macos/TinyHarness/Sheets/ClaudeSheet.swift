// The person's Claude plan: connecting it in two steps, or the connected plan with its usage, its dates, and
// Disconnect. Core/Claude.swift does the connecting; this draws it.
import SwiftUI

struct ClaudeSheet: View {
	@Environment(AppModel.self) private var app

	var body: some View {
		if app.connected { ConnectedPlan() } else { ConnectSteps(connect: ClaudeConnect(app: app)) }
	}
}

private struct ConnectSteps: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State var connect: ClaudeConnect
	@FocusState private var typing: Bool

	var body: some View {
		let ended = app.claudeState == "ended"
		SheetPage(
			title: ended ? "Reconnect Claude" : "Connect Your Claude Plan",
			lede: ended
				? "Your Claude connection ended, so sessions can’t run. Sign in again; your sessions and their files are untouched."
				: "Sign in to Claude once. Every session then runs on your plan, the way Claude Code does on your own computer."
		) {
			Section("1. Sign in on claude.ai") {
				LabeledContent(connect.opened ? "Opened in your browser" : connect.link == nil && connect.error == nil ? "Preparing sign-in…" : "Claude shows you a code") {
					Button("Open claude.ai") {
						connect.open()
						typing = true
					}
					.disabled(connect.link == nil)
				}
			}
			Section {
				TextField("Code", text: $connect.code, prompt: Text("Code from claude.ai"))
					.focused($typing)
					.typedExactly()
					.disabled(connect.sending)
					.onSubmit { Task { await connect.submit() } }
					.onChange(of: connect.code) { old, new in Task { await connect.edited(from: old, to: new) } }
					.accessibilityIdentifier("claude-code")
				SheetError(text: connect.error)
			} header: {
				Text("2. Paste the code Claude shows you")
			} footer: {
				SheetNote(text: "This is Claude Code’s own sign-in. tiny-harness never sees your password, and the connection is encrypted and never placed in a session’s machine.", symbol: "lock")
			}
		}
		.toolbar {
			ToolbarItem(placement: .cancellationAction) { Button("Not Now") { dismiss() } }
			ToolbarItem(placement: .confirmationAction) {
				Button { Task { await connect.submit() } } label: { BusyLabel(title: "Connect", busy: connect.slow) }
					.disabled(connect.sending || connect.code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
			}
		}
		.task { await connect.prepare() }
	}
}

// The connected plan: how much of its limits is used, when it was connected, and Disconnect.
private struct ConnectedPlan: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss

	private func day(_ ms: Double?) -> String {
		guard let ms else { return "" }
		return Date(timeIntervalSince1970: ms / 1000).formatted(.dateTime.month(.wide).day().year())
	}

	var body: some View {
		SheetPage(
			title: "Claude Is Connected",
			lede: "Every session runs on your plan. What the agent does counts toward your plan’s limits, as Claude Code on your computer would."
		) {
			if !app.usage.isEmpty {
				Section("Usage") {
					ForEach(app.usage, id: \.name) { window in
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
				LabeledContent("Plan", value: "Your Claude plan")
				LabeledContent("Connected", value: day(app.me?.claude?.connectedAt))
				LabeledContent("Good until", value: day(app.me?.claude?.expiresAt))
			}
		}
		.toolbar {
			ToolbarItem(placement: .sheetAside) { Button("Disconnect…", role: .destructive) { Task { await app.disconnectClaude() } } }
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
	}
}
