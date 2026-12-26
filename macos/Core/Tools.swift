// What every machine of a project has installed (src/tools.ts). The agent proposes a tool in the conversation, where the
// person reads its script and adds it. The project's settings list what was added and take it out again.
import Foundation

// A project names its tools. Only the list in its settings has their scripts.
struct ToolName: Decodable, Hashable {
	let name: String
	let version: String
	var label: String { "\(name) \(version)" }
}

struct ProjectTool: Decodable, Identifiable, Equatable {
	enum State: String { case ready, preparing, failed }
	let id: String
	let name: String
	let version: String
	let script: String
	let check: String
	let state: String
	let error: String?
	var label: String { "\(name) \(version)" }
	// Nil for a state this app does not know yet.
	var status: State? { State(rawValue: state) }
}

struct ToolProposal: Equatable {
	enum Answer: String { case add, dismiss, replaced }
	enum Status: Equatable { case waiting, added, dismissed, replaced, theirs(String), needsAdmin, unavailable(String) }
	let request: String
	let projectId: String
	let projectName: String
	let name: String
	let version: String
	let script: String
	let check: String
	// The version the project has now, when this one takes its place.
	let replaces: String?
	var answer: Answer?
	var busy = false
	// Why the Worker no longer takes an answer.
	var stale: String?
	var label: String { "\(name) \(version)" }

	init?(_ event: [String: Any]) {
		func text(_ key: String) -> String? { (event[key] as? String).flatMap { $0.isEmpty ? nil : $0 } }
		guard let request = text("request"), let project = text("projectId"), let projectName = text("projectName"),
			let name = text("name"), let version = text("version"), let script = text("script"), let check = text("check") else { return nil }
		self.request = request
		projectId = project
		self.projectName = projectName
		self.name = name
		self.version = version
		self.script = script
		self.check = check
		replaces = text("replaces")
	}
}

extension AppModel {
	func tools(in project: String) async throws -> [ProjectTool] {
		try await keep(tools: api.call("GET", "/projects/\(project)/tools"), in: project)
	}

	// Answers what is left, or nil when the person thought better of it.
	func removeTool(_ tool: ProjectTool, from project: Project) async throws -> [ProjectTool]? {
		guard await Platform.confirm(Question(title: "Remove \(tool.name)?",
			message: "New sessions in \(project.name) will start without \(tool.label). Existing sessions keep it.", confirm: "Remove")) else { return nil }
		return try await keep(tools: api.call("DELETE", "/projects/\(project.id)/tools/\(tool.id)"), in: project.id)
	}

	private func keep(tools answer: Data, in project: String) throws -> [ProjectTool] {
		struct List: Decodable { let tools: [ProjectTool] }
		let tools = try JSONDecoder().decode(List.self, from: answer).tools
		// A list read before a removal must not put the tool back.
		try Task.checkCancellation()
		if let index = projects.firstIndex(where: { $0.id == project }) {
			projects[index].tools = tools.map { ToolName(name: $0.name, version: $0.version) }
		}
		return tools
	}
}

extension SessionModel {
	// A session can move, and its project can be renamed or archived, while the card is on screen.
	func toolStatus(for info: ToolProposal) -> ToolProposal.Status {
		switch info.answer {
		case .add: return .added
		case .dismiss: return .dismissed
		case .replaced: return .replaced
		case nil: break
		}
		// Only the owner of a shared session answers its agent.
		if let host { return .theirs(host.name) }
		if let stale = info.stale { return .unavailable(stale) }
		guard let app, let id, let row = app.sessions.first(where: { $0.id == id }), row.deleteAt == nil, row.projectId == info.projectId,
			let project = app.projects.first(where: { $0.id == info.projectId }), project.name == info.projectName, !project.archived else {
			return .unavailable("No longer available")
		}
		return app.manages(project) ? .waiting : .needsAdmin
	}

	func answer(_ info: ToolProposal, _ answer: ToolProposal.Answer) async {
		guard let app, let id, toolStatus(for: info) == .waiting, !info.busy,
			let index = items.firstIndex(where: { $0.tool == info }) else { return }
		items[index].tool?.busy = true
		do {
			settleTool(try await app.api.object("POST", "/sessions/\(id)/tool", ["request": info.request, "action": answer.rawValue]), live: true)
		} catch {
			// The stream may have brought the answer before a failed response.
			guard let index = items.firstIndex(where: { $0.tool?.request == info.request }), items[index].tool?.answer == nil else { return }
			items[index].tool?.busy = false
			if (error as? APIError)?.status == 409 { items[index].tool?.stale = error.localizedDescription } else { app.report(error) }
		}
	}

	// Replaying an old answer settles the card but never brings a removed tool back to the project.
	func settleTool(_ event: [String: Any], live: Bool) {
		guard let request = event["request"] as? String, let answer = (event["action"] as? String).flatMap(ToolProposal.Answer.init(rawValue:)),
			let index = items.firstIndex(where: { $0.tool?.request == request }), let info = items[index].tool, info.answer == nil else { return }
		items[index].tool?.busy = false
		items[index].tool?.answer = answer
		guard live, answer == .add, let app, let project = app.projects.firstIndex(where: { $0.id == info.projectId }) else { return }
		let added = ToolName(name: info.name, version: info.version)
		if let known = app.projects[project].tools.firstIndex(where: { $0.name.lowercased() == info.name.lowercased() }) {
			app.projects[project].tools[known] = added
		} else { app.projects[project].tools.append(added) }
	}
}
