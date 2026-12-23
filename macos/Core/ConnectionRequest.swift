import Foundation

struct ConnectionRequest: Equatable {
	enum Kind: String { case provider, github, mcp }
	enum Answer: String { case use, dismiss, expired }
	let request: String
	let kind: Kind
	let name: String
	let title: String
	let projectId: String?
	let projectName: String?
	var answer: Answer?

	init?(_ event: [String: Any]) {
		guard let key = event["request"] as? String, !key.isEmpty,
			let kind = (event["kind"] as? String).flatMap(Kind.init(rawValue:)),
			let name = event["name"] as? String, !name.isEmpty,
			let title = event["title"] as? String else { return nil }
		request = key
		self.kind = kind
		self.name = name
		self.title = title
		projectId = event["projectId"] as? String
		projectName = event["projectName"] as? String
	}
}

extension SessionModel {
	func canAnswer(_ card: ConnectionRequest) -> Bool {
		guard let app, let id, ready, app.current === self, host == nil, scope == card.projectId,
			let row = app.sessions.first(where: { $0.id == id }), row.isActiveSession, row.projectId == scope,
			card.answer == nil, items.contains(where: { $0.connection == card }) else { return false }
		if let scope, !app.projects.contains(where: { $0.id == scope && $0.name == card.projectName && !$0.archived }) { return false }
		return card.kind != .provider || app.plans.contains(where: { $0.rawValue == card.name })
	}

	func answerConnection(_ card: ConnectionRequest, use: Bool) async {
		guard let app, let id, canAnswer(card), await app.mcp.waitForSaves(self) else { return }
		do {
			let reply = try await app.api.object("POST", "/sessions/\(id)/connection", ["request": card.request, "action": use ? "use" : "dismiss"])
			settleConnection(reply, live: true)
		} catch {
			if canAnswer(card) { app.report(error) }
		}
	}

	func settleConnection(_ event: [String: Any], live: Bool) {
		guard let request = event["request"] as? String,
			let action = (event["action"] as? String).flatMap(ConnectionRequest.Answer.init(rawValue:)),
			let index = items.lastIndex(where: { $0.connection?.request == request }),
			let card = items[index].connection, card.answer == nil else { return }
		items[index].connection?.answer = action
		guard live, action == .use, host == nil, let app else { return }
		if card.kind == .provider { app.refreshMe() }
		else if let choices = event["connections"] {
			app.mcp.loaded(session: self, view: ["connections": choices])
			Task { try? await app.mcp.load(card.projectId) }
		}
	}
}
