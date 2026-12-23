// A project lists names and opaque versions only. A value goes straight from a secure field to one POST.
import Foundation

struct ProjectSecret: Identifiable, Decodable, Equatable {
	let name: String
	let version: String? // nil means create, never overwrite.
	var id: String { name }

	static let nameHint = "Use up to 64 uppercase letters, digits or underscores. Start with a letter or underscore."

	static func validName(_ name: String) -> Bool {
		name.range(of: #"\A[A-Z_][A-Z0-9_]{0,63}\z"#, options: .regularExpression) != nil
	}

	static func validValue(_ value: String) -> Bool {
		value.utf8.count <= 4096 && !value.utf8.contains(0) && value.rangeOfCharacter(from: .newlines) == nil
			&& value.rangeOfCharacter(from: CharacterSet.whitespacesAndNewlines.inverted) != nil
	}
}

enum SecretAction: String { case save, ephemeral, delete, dismiss }

struct SecretRequest: Equatable {
	let request: String
	let projectId: String
	let projectName: String
	let secret: ProjectSecret
	let remove: Bool
	let ephemeral: Bool
	let reason: String
	var answer: SecretAction?

	init?(_ event: [String: Any]) {
		guard let request = event["request"] as? String, !request.isEmpty,
			let project = event["projectId"] as? String, let projectName = event["projectName"] as? String,
			let name = event["name"] as? String, ProjectSecret.validName(name),
			let remove = event["remove"] as? Bool, let reason = event["reason"] as? String,
			event["version"] is String || (!remove && event["version"] is NSNull) else { return nil }
		self.request = request
		projectId = project
		self.projectName = projectName
		secret = ProjectSecret(name: name, version: event["version"] as? String)
		self.remove = remove
		ephemeral = event["ephemeral"] as? Bool ?? false
		self.reason = reason
	}
}

extension AppModel {
	func secrets(in project: String) async throws -> [ProjectSecret] {
		struct List: Decodable { let secrets: [ProjectSecret] }
		return try await api.get("/projects/\(project)/secrets", as: List.self).secrets
	}

	// A change always names the version the person saw, even if a newer one has since been saved elsewhere.
	@discardableResult
	func changeSecret(_ secret: ProjectSecret, in project: String, action: SecretAction, value: String? = nil,
		answering: (request: String, session: String)? = nil) async throws -> Bool {
		guard let target = projects.first(where: { $0.id == project }) else { throw APIError(message: "This project is no longer available.") }
		if target.archived && action != .dismiss { throw APIError(message: "Restore the project to change secrets.") }
		guard ProjectSecret.validName(secret.name) else { throw APIError(message: ProjectSecret.nameHint) }
		var body: [String: Any] = ["name": secret.name, "version": secret.version.map { $0 as Any } ?? NSNull(), "action": action.rawValue]
		if let answering {
			body["request"] = answering.request
			body["session"] = answering.session
			body["resume"] = action == .save || action == .ephemeral
		}
		if action == .save || action == .ephemeral {
			guard let value, ProjectSecret.validValue(value) else { throw APIError(message: "Enter a single line of up to 4,096 bytes.") }
			body["value"] = value
		} else if action == .delete {
			guard await Platform.confirm(Question(title: "Delete \(secret.name) from \(target.name)?",
				message: "This can’t be undone. The change applies next turn. Running processes may keep the old value.", confirm: "Delete")) else { return false }
		}
		let result = try await api.object("POST", "/projects/\(project)/secrets", body)
		guard result["ok"] as? Bool == true else { throw APIError(message: "The change couldn’t be confirmed. Check the project’s secrets.") }
		return true
	}
}

extension SessionModel {
	func answer(_ info: SecretRequest, action: SecretAction, value: String? = nil) async throws {
		guard let app, let id, app.current === self, host == nil, info.answer == nil, items.contains(where: { $0.secret == info }) else {
			throw APIError(message: "This request is no longer waiting.")
		}
		guard action == .dismiss || (info.remove ? action == .delete : action == .ephemeral || (action == .save && !info.ephemeral)) else {
			throw APIError(message: "Check the requested action.")
		}
		if try await app.changeSecret(info.secret, in: info.projectId, action: action, value: value, answering: (info.request, id)) {
			settleSecret(info.request, action: action)
		}
	}

	// The POST and the stream can arrive in either order. Replaying the stream updates the same row in place.
	func settleSecret(_ request: String, action: SecretAction) {
		if let index = items.lastIndex(where: { $0.secret?.request == request }), items[index].secret?.answer == nil {
			items[index].secret?.answer = action
		}
	}
}
