// What a new session still needs: a plan, GitHub, and the services its project uses. The welcome lists them in one card
// until each is connected or put off. The rules are readySteps() in public/state.js.
import Foundation

struct ReadyStep: Identifiable, Equatable {
	enum Kind: Equatable { case plan, github, service(Suggestion) }
	let kind: Kind
	// Nil until the project's own connections are known.
	let done: Bool?
	// Nothing useful happens without it, so it can't be put off.
	let required: Bool

	var id: String {
		switch kind {
		case .plan: "plan"
		case .github: "github"
		case .service(let service): service.name
		}
	}
}

extension AppModel {
	func readySteps(for session: SessionModel) -> [ReadyStep] {
		let project = projects.first { $0.id == session.projectId }
		// An invitation comes first: what to connect depends on the project it opens.
		guard session.id == nil, !session.planUnavailable, project?.archived != true, project != nil || me?.invitations.isEmpty != false else { return [] }
		let known = project.flatMap { mcp.byProject[$0.id] }
		var steps = [ReadyStep(kind: .plan, done: session.connected, required: true)]
		if let github = servers.first(where: { $0.name == "github" }), github.oauth.signedIn || github.builtin?.ready == true, project?.repo.isEmpty != true {
			// A private repository can't be cloned without the person's own connection.
			let needed = project?.accountCheckout == true
			let separate = !needed && known?.first { $0.name == "github" }?.account == .separate
			steps.append(ReadyStep(kind: .github, done: github.oauth.signedIn || separate, required: needed))
		}
		for service in project?.suggested ?? [] {
			let server = known?.first { $0.name == service.name }
			if server?.builtin?.ready == false, server?.oauth.signedIn != true { continue }
			steps.append(ReadyStep(kind: .service(service), done: known == nil ? nil : server?.connected == true, required: false))
		}
		return steps
	}

	// What the card asks for, and what is left once the person put the card away.
	func waiting(for session: SessionModel) -> [ReadyStep] {
		let put = later[session.projectId ?? ""] ?? []
		return readySteps(for: session).filter { $0.done == false && !put.contains($0.id) }
	}

	func postponed(for session: SessionModel) -> [ReadyStep] {
		waiting(for: session).isEmpty ? readySteps(for: session).filter { $0.done == false } : []
	}

	// Kept on this device. A service the project adds later is asked for again.
	func putOff(_ steps: [ReadyStep], for session: SessionModel) {
		later[session.projectId ?? ""] = steps.map(\.id)
		defaults.set(later, forKey: laterKey)
	}

	func title(of step: ReadyStep) -> String {
		switch step.kind {
		case .plan: "a plan"
		case .github: "GitHub"
		case .service(let service): service.title
		}
	}

	// Opens the sign-in a step needs. A service that takes a token opens its form instead.
	func connect(_ step: ReadyStep, for session: SessionModel) async {
		do {
			switch (step.kind, session.projectId) {
			case (.github, let project): try await mcp.signIn("github", project: project)
			case (.service(let service), let project?): try await mcp.connect(service, project: project)
			default: break
			}
		} catch is WebSheet.Cancelled {} catch let needs as MCP.NeedsToken {
			sheet = .connections(session.projectId, token: needs.service)
		} catch { report(error) }
	}

	// Asked before the first message of a session whose private repository can't be cloned yet.
	func hasRepository(for session: SessionModel) async -> Bool {
		guard let step = readySteps(for: session).first(where: { $0.kind == .github && $0.required && $0.done == false }) else { return true }
		let repo = projects.first { $0.id == session.projectId }?.repo ?? ""
		let go = await Platform.confirm(Question(title: "Connect GitHub to start?", message: "The agent works in \(repo), which it clones with your GitHub account.", confirm: "Connect GitHub", destructive: false))
		guard go else { return false }
		await connect(step, for: session)
		return !readySteps(for: session).contains { $0.kind == .github && $0.done == false }
	}
}
