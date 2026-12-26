import SwiftUI

struct ConnectionCard: View {
	@Environment(AppModel.self) private var app
	let card: ConnectionRequest
	let session: SessionModel
	@State private var showing = false
	@State private var busy = false

	private var heading: String {
		switch card.kind {
		case .provider: "AI provider · Account"
		case .github: "GitHub access · \(card.projectName ?? "Account")"
		case .mcp: "MCP server · \(card.projectName ?? "Account")"
		}
	}

	private var detail: String {
		switch card.kind {
		case .provider: "Use this plan across devices. This session keeps its current model."
		case .github: "Give this session access to gh and git push as you."
		case .mcp: "Allow this session to call this server’s tools."
		}
	}

	var body: some View {
		VStack(alignment: .leading, spacing: 12) {
			VStack(alignment: .leading, spacing: 4) {
				Text(verbatim: heading).font(.ui(12.5, .semibold)).foregroundStyle(Th.ink2)
				Text(verbatim: card.title).font(.ui(15, .semibold))
				Text(detail).font(.text(Th.text)).lineSpacing(4).foregroundStyle(Th.ink2)
			}
			.fixedSize(horizontal: false, vertical: true)
			.frame(maxWidth: .infinity, alignment: .leading)
			foot.font(.ui(12.5)).foregroundStyle(Th.ink3).frame(minHeight: Th.row)
		}
		.padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 12)
		.card()
		.sheet(isPresented: $showing) {
			SheetStack {
				if card.kind == .provider, let plan = Plan(rawValue: card.name) {
					PlanSheet(plan: plan).onChange(of: app.me?[plan]?.state) {
						if app.me?[plan]?.state == "connected" { complete() }
					}
				} else {
					ConnectionsSheet(projectId: card.projectId, target: card.name, completed: complete)
				}
			}
		}
		.onChange(of: card.answer) { showing = false }
	}

	@ViewBuilder private var foot: some View {
		switch card.answer {
		case .use: Text(card.kind == .provider ? "Connected" : "Enabled").foregroundStyle(Th.blueMark)
		case .dismiss: Text("Dismissed")
		case .expired: Text("No longer waiting")
		case nil:
			if let host = session.host {
				Text("\(host.name) can answer this")
			} else if session.canAnswer(card) {
				HStack(spacing: 8) {
					Button("Connect and continue") { respond(use: true) }.buttonStyle(.paper(.act, height: Th.row))
					Button("Dismiss") { respond(use: false) }.buttonStyle(.paper(.quiet, height: Th.row))
				}.disabled(busy)
			} else { Text("Connection unavailable") }
		}
	}

	private func complete() {
		showing = false
		respond(use: true, confirmed: true)
	}

	private func respond(use: Bool, confirmed: Bool = false) {
		guard !busy else { return }
		busy = true
		Task {
			defer { busy = false }
			do {
				if use && !confirmed {
					if card.kind == .provider {
						guard let plan = Plan(rawValue: card.name), app.me?[plan]?.state == "connected" else { showing = true; return }
					} else {
						try await app.mcp.load(card.projectId)
						guard session.canAnswer(card) else { return }
						let server = app.mcp.servers(for: card.projectId).first { $0.name == card.name }
						if let project = card.projectId, server?.account == .connected, server?.oauth.signedIn != true {
							try await app.mcp.useGithub(true, in: project)
						} else if server?.oauth.signedIn != true && server?.headerNames.isEmpty != false {
							guard server?.builtin != nil else { showing = true; return }
							try await app.mcp.signIn(card.name, project: card.projectId)
						}
					}
				}
				await session.answerConnection(card, use: use)
			} catch is WebSheet.Cancelled {} catch { app.report(error) }
		}
	}
}
