// Each person connects their own Slack member once per workspace. A project's channels belong to everyone in it, and
// its admins choose them.
import Foundation
import Observation

struct SlackChannel: Decodable, Identifiable {
	let id: String
	let name: String
	let isPrivate: Bool
	private enum CodingKeys: String, CodingKey { case id, name, isPrivate = "private" }
}

struct SlackWorkspace: Decodable, Identifiable {
	let id: String
	let name: String
	var channels: [SlackChannel]
}

// One sheet's view of the account. Opening another project reads its own choices, not the last project's.
@MainActor @Observable
final class ProjectChannels {
	private let app: AppModel
	private let project: String
	private(set) var ready: Bool?
	private(set) var workspaces: [SlackWorkspace] = []
	private(set) var saving: Set<String> = []

	init(app: AppModel, project: String) {
		self.app = app
		self.project = project
	}

	var name: String { app.projectName(project) ?? "Project" }
	var active: Bool { app.projects.contains { $0.id == project && !$0.archived } }

	var managed: Bool { app.projects.contains { $0.id == project && app.manages($0) } }

	func load() async throws {
		struct Status: Decodable { let ready: Bool; let workspaces: [SlackWorkspace] }
		let status = try await app.api.get("/slack\(MCP.query(project))", as: Status.self)
		ready = status.ready
		workspaces = status.workspaces
	}

	// Like Connections, finish with the app's own sign-in. Send Slack's answer untouched, even when it is a refusal.
	func install() async throws -> String {
		let start = try await app.api.object("POST", "/slack/install", ["project": project, "native": true])
		guard let address = start["url"] as? String, let page = URL(string: address), page.scheme == "https", page.host != nil else {
			throw APIError(message: "Slack did not return a secure sign-in page.")
		}
		let back = try await app.web(page)
		guard let parts = URLComponents(url: back, resolvingAgainstBaseURL: false), parts.scheme == "tinyharness", parts.host == "slack",
		      let query = parts.percentEncodedQuery, !query.isEmpty else {
			throw APIError(message: "Slack didn’t connect. Try again from Channels.")
		}
		let finish = try await app.api.object("POST", "/slack/finish", ["query": query])
		guard let team = finish["team"] as? String, !team.isEmpty else { throw APIError(message: "Slack didn’t return a workspace.") }
		return team
	}

	func page(team: String, cursor: String) async throws -> ChannelDirectory.Page {
		let id = team.addingPercentEncoding(withAllowedCharacters: MCP.component) ?? ""
		let after = cursor.addingPercentEncoding(withAllowedCharacters: MCP.component) ?? ""
		return try await app.api.get("/slack/channels?team=\(id)&cursor=\(after)")
	}

	func connected(_ channel: SlackChannel, team: String) -> Bool {
		workspaces.first { $0.id == team }?.channels.contains { $0.id == channel.id } == true
	}

	// Switch at once. Saves for different rows can overlap, so a refusal puts back only its own row.
	func set(_ channel: SlackChannel, team: String, on: Bool) async throws {
		guard connected(channel, team: team) != on, saving.insert(channel.id).inserted else { return }
		defer { saving.remove(channel.id) }
		func update(_ enabled: Bool) {
			guard let index = workspaces.firstIndex(where: { $0.id == team }) else { return }
			if enabled { workspaces[index].channels.append(channel) }
			else { workspaces[index].channels.removeAll { $0.id == channel.id } }
		}
		update(on)
		do {
			try await app.api.call(on ? "PUT" : "DELETE", "/slack/channels", ["project": project, "team": team, "channel": channel.id])
		} catch {
			update(!on)
			throw error
		}
	}

	func forget(_ workspace: SlackWorkspace) async throws -> Bool {
		guard saving.isEmpty, await Platform.confirm(Question(
			title: "Forget \(workspace.name)?", message: "This disconnects your DMs with Tiny and the channels of projects only you are in. Shared projects keep theirs.", confirm: "Forget Workspace"
		)) else { return false }
		try await app.api.call("DELETE", "/slack/install", ["team": workspace.id])
		workspaces.removeAll { $0.id == workspace.id }
		return true
	}
}

// Connected channels come first, even those Slack no longer lists. Keep each row in place when it is switched.
struct ChannelDirectory {
	struct Page: Decodable { let channels: [SlackChannel]; let next: String }
	var channels: [SlackChannel]
	private(set) var cursor = ""

	mutating func append(_ page: Page) {
		var seen = Set(channels.map(\.id))
		channels += page.channels.filter { seen.insert($0.id).inserted }
		cursor = page.next
	}

	func matching(_ query: String) -> [SlackChannel] {
		var needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
		if needle.hasPrefix("#") { needle.removeFirst() }
		return needle.isEmpty ? channels : channels.filter { $0.name.localizedCaseInsensitiveContains(needle) }
	}
}
