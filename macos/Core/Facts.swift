// What a project has set up, each in a line, so its page says it and nobody has to open a sheet to know. The page reads
// what only the Worker knows when it opens, and keeps it, so coming back shows it at once. public/projects.js is the
// page's.
import Foundation

struct ProjectFact: Identifiable, Equatable {
	enum Kind: String { case people, schedules, connections, channels, secrets, settings }
	let kind: Kind
	let value: String
	// There is nothing here yet, which the value says.
	var empty = false
	var id: Kind { kind }
	var title: String { kind.rawValue.prefix(1).uppercased() + kind.rawValue.dropFirst() }
}

// Nil until the Worker has answered.
struct ProjectSetup: Equatable {
	var secrets: Int?
	var channels: [String]?
}

extension AppModel {
	// A read that fails leaves its line as it was, and its sheet says what went wrong.
	func loadSetup(of project: String) async {
		struct Slack: Decodable { let workspaces: [SlackWorkspace] }
		async let secrets = try? secrets(in: project).count
		async let slack = try? api.get("/slack\(MCP.query(project))", as: Slack.self)
		if let secrets = await secrets { setups[project, default: ProjectSetup()].secrets = secrets }
		if let slack = await slack { setups[project, default: ProjectSetup()].channels = slack.workspaces.flatMap(\.channels).map { "#\($0.name)" } }
	}

	// Everyone in a project except the person reading.
	func others(in project: Project) -> [Person] { ([project.owner].compactMap { $0 } + project.members).filter { $0.id != me?.id } }

	func facts(of project: Project) -> [ProjectFact] {
		func fact(_ kind: ProjectFact.Kind, _ value: String, none: String) -> ProjectFact {
			ProjectFact(kind: kind, value: value.isEmpty ? none : value, empty: value.isEmpty)
		}
		let setup = setups[project.id]
		let names = others(in: project).map { String($0.name.split(separator: " ").first ?? "") }
		let invited = project.invites.isEmpty ? "" : " · \(project.invites.count) invited"
		let services = (project.repo.isEmpty ? [] : ["GitHub"]) + project.suggested.filter { $0.name != "github" }.map(\.title)
		var facts = [
			fact(.people, project.isTeam ? (["You"] + names).joined(separator: ", ") + invited : "", none: "Only you\(invited)"),
			fact(.schedules, schedules.nextRun(in: project.id) ?? "", none: "Nothing scheduled"),
			fact(.connections, services.joined(separator: ", "), none: "None yet"),
			fact(.channels, setup?.channels?.joined(separator: ", ") ?? "", none: setup?.channels == nil ? "" : "No Slack channels"),
			fact(.secrets, setup?.secrets.flatMap { $0 > 0 ? "\($0) saved" : nil } ?? "", none: setup?.secrets == nil ? "" : "None saved"),
		]
		if !project.archived {
			let model = newSessionModels.first { $0.value == project.defaultModel }?.label ?? "Last used model"
			let machine = (Project.machines.first { $0.value == project.machine }?.label ?? project.machine).replacingOccurrences(of: " (Default)", with: "")
			facts.append(ProjectFact(kind: .settings, value: "\(model) · \(machine)"))
		}
		return facts
	}
}
