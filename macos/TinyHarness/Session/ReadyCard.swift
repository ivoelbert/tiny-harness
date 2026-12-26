// What the welcome asks of the person before they write: an invitation that waits, or what is left to connect here.
// Core/Ready.swift has the rules.
import SwiftUI

// One project the person is asked to join.
struct InvitationCard: View {
	@Environment(AppModel.self) private var app
	let invitation: ProjectInvitation
	let first: Bool

	var body: some View {
		HStack(spacing: 14) {
			PersonMark(person: Person(id: "", name: invitation.by), size: 36).accessibilityHidden(true)
			VStack(alignment: .leading, spacing: 2) {
				Text("Join \(invitation.project)").font(.ui(14, .semibold))
				Text("\(invitation.by) invited you to work on this project.").font(.ui(12.5)).foregroundStyle(Th.ink2)
			}
			.fixedSize(horizontal: false, vertical: true)
			Spacer(minLength: 0)
			Button("Join") { app.sheet = .join(invitation) }
				.buttonStyle(.paper(first ? .act : .plain))
				.accessibilityLabel("Join \(invitation.project)")
				.accessibilityIdentifier("join-\(invitation.id)")
		}
		.padding(16).card()
	}
}

// Everything a new session here needs, with a button for each part that is missing. The red one is what to do next.
struct ReadyCard: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	let steps: [ReadyStep]
	@State private var opening: String?

	var body: some View {
		let next = steps.first { $0.done == false }
		let skippable = !steps.contains { $0.required && $0.done != true }
		VStack(spacing: 0) {
			if steps.count > 1 || skippable {
				HStack(spacing: 8) {
					Text("Connect to get started").font(.ui(13, .semibold))
					if steps.count > 1 { Text("\(steps.count { $0.done == true }) of \(steps.count)").font(.ui(12.5)).foregroundStyle(Th.ink2) }
					Spacer(minLength: 0)
					if skippable {
						Button("Not now") { app.putOff(steps.filter { $0.done != true }, for: session) }
							.buttonStyle(.chip(tone: Th.ink2))
							.accessibilityIdentifier("not-now")
					}
				}
				.padding(.leading, 14).padding(.trailing, 6).frame(minHeight: max(40, Th.chip))
				Th.line.frame(height: 1)
			}
			ForEach(steps) { step in
				if step != steps.first { Th.line.frame(height: 1) }
				row(step, act: step == next)
			}
		}
		.card()
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("ready")
	}

	private func row(_ step: ReadyStep, act: Bool) -> some View {
		let (title, text, action) = words(step)
		return HStack(spacing: 12) {
			mark(step, title)
				.frame(width: 32, height: 32)
				.background(Th.fill, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
				.accessibilityHidden(true)
			VStack(alignment: .leading, spacing: 1) {
				Text(title).font(.ui(13.5, .semibold))
				Text(text).font(.ui(12.5)).foregroundStyle(Th.ink2)
			}
			.fixedSize(horizontal: false, vertical: true)
			Spacer(minLength: 0)
			if step.done == true {
				HStack(spacing: 6) {
					Circle().frame(width: 6, height: 6)
					Text("Connected").font(.ui(12.5, .medium))
				}
				.foregroundStyle(Th.blueMark).fixedSize()
			} else if step.done == false {
				Button(action) { connect(step) }
					.buttonStyle(.paper(act ? .act : .plain, height: Th.phone ? 38 : 32, busy: opening == step.id))
					.fixedSize()
					.disabled(opening != nil)
					.accessibilityLabel(title.hasPrefix(action) ? title : "\(action) \(title)")
					.accessibilityIdentifier("connect-\(step.id)")
			}
		}
		.padding(.horizontal, 14).padding(.vertical, 10)
	}

	@ViewBuilder private func mark(_ step: ReadyStep, _ title: String) -> some View {
		switch step.kind {
		case .plan: Icon(name: "spark")
		case .github: Image("github").renderingMode(.template).resizable().scaledToFit().frame(width: 17, height: 17)
		case .service(let service):
			if ServerMark.logos.contains(service.name) { Image(service.name).renderingMode(.template).resizable().scaledToFit().frame(width: 17, height: 17) }
			else { Text(title.prefix(1).uppercased()).font(.jost(15, 700)) }
		}
	}

	// Offer the whole list on first use, but take a deliberate model choice straight to its own plan.
	private var choosing: Bool {
		app.plans.count > 1 && app.connectedPlans.isEmpty && !session.hasDraft && !session.choseModel && app.projects.first { $0.id == session.projectId }?.defaultModel != session.model
	}

	private func words(_ step: ReadyStep) -> (title: String, text: String, action: String) {
		switch step.kind {
		case .plan:
			let welcome = "Use your own plan to run sessions on all your devices."
			guard let plan = session.plan, !choosing else { return ("Connect a plan", welcome, "Connect") }
			let name = app.planName(plan)
			if step.done == true { return (name, "Runs your sessions", "") }
			if app.me?[plan]?.state == "ended" { return ("Reconnect \(name)", "Your connection ended. Sign in again to keep working.", "Reconnect") }
			return ("Connect \(name)", welcome, "Connect")
		case .github:
			let repo = app.projects.first { $0.id == session.projectId }?.repo
			return ("GitHub", repo.map { "Clone \($0), push and open pull requests as you" } ?? "Find your repositories, push and open pull requests as you", "Connect")
		case .service(let service):
			return (service.title, service.name == "slack" ? "Read and write Slack as you" : MCP.host(service.url), "Connect")
		}
	}

	private func connect(_ step: ReadyStep) {
		if step.kind == .plan {
			if let plan = session.plan, !choosing { app.sheet = .plan(plan) } else { app.showSettings(.plans) }
			return
		}
		opening = step.id
		Task {
			await app.connect(step, for: session)
			opening = nil
		}
	}
}
