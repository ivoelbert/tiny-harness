// Permission belongs to the project. Answering a request can resume work without starting a Mac itself.
import Foundation

struct MacRequest: Equatable {
	enum Action: String { case enable, dismiss }
	enum Status { case waiting, enabled, previouslyEnabled, dismissed, unavailable, needsAdmin, stale }
	let request: String
	let projectId: String
	let projectName: String
	var answer: Action?
	var busy = false
	var stale = false

	init?(_ event: [String: Any]) {
		guard let request = event["request"] as? String, !request.isEmpty,
			let project = event["projectId"] as? String, !project.isEmpty,
			let name = event["projectName"] as? String, !name.isEmpty else { return nil }
		self.request = request
		projectId = project
		projectName = name
	}
}

extension SessionModel {
	// A session can move, or its project can be renamed or archived while the card is on screen.
	func macStatus(for info: MacRequest) -> MacRequest.Status {
		if info.answer == .dismiss { return .dismissed }
		if info.stale { return .stale }
		// Only the owner of a shared session answers its agent.
		if host != nil { return info.answer == .enable ? .previouslyEnabled : .unavailable }
		guard let app, let id, ready, app.current === self, app.me?.mac == true, !planUnavailable,
			let row = app.sessions.first(where: { $0.id == id }), row.isActiveSession, row.scheduleId == nil, row.slackThread == nil,
			row.projectId == info.projectId, let project = app.project, project.id == info.projectId,
			project.name == info.projectName, !project.archived else { return .unavailable }
		if project.mac == true { return .enabled }
		if info.answer == .enable { return .previouslyEnabled }
		return app.manages(project) ? .waiting : .needsAdmin
	}

	func answer(_ info: MacRequest, action: MacRequest.Action) async {
		guard let app, let id, macStatus(for: info) == .waiting, !info.busy,
			let index = items.firstIndex(where: { $0.macRequest == info }) else { return }
		items[index].macRequest?.busy = true
		do {
			let reply = try await app.api.object("POST", "/sessions/\(id)/mac/access", ["request": info.request, "action": action.rawValue, "resume": action == .enable])
			guard reply["request"] as? String == info.request, reply["projectId"] as? String == info.projectId,
				reply["action"] as? String == action.rawValue else { throw APIError(message: "Couldn’t confirm the answer. Check the project’s Mac access.") }
			settleMac(reply, live: true)
		} catch {
			// A stream answer may have beaten a lost HTTP response.
			guard let index = items.firstIndex(where: { $0.macRequest?.request == info.request }), items[index].macRequest?.busy == true else { return }
			items[index].macRequest?.busy = false
			if let status = (error as? APIError)?.status, [403, 404, 409].contains(status) { items[index].macRequest?.stale = true }
			app.report(error)
		}
	}

	// History settles the card, not the project: access may have been turned off since this answer.
	func settleMac(_ event: [String: Any], live: Bool) {
		guard let request = event["request"] as? String, let project = event["projectId"] as? String,
			let action = (event["action"] as? String).flatMap(MacRequest.Action.init(rawValue:)),
			let index = items.firstIndex(where: { $0.macRequest?.request == request }),
			var info = items[index].macRequest, info.projectId == project, info.answer == nil else { return }
		info.busy = false
		info.stale = false
		info.answer = action
		items[index].macRequest = info
		if live, action == .enable, let app, let index = app.projects.firstIndex(where: { $0.id == project }) {
			app.projects[index].mac = true
		}
	}
}
