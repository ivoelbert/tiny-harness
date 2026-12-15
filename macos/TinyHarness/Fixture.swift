// Debug builds only: TH_FIXTURE names a directory of saved API answers and session logs, so the app's states can be
// looked at without signing in. It holds me.json, sessions.json, projects.json, usage.json, and <session>.jsonl,
// one stored event per line as /ops/sessions/<id>/events returns them. TH_OPEN opens a session, TH_PHASE=signedOut
// shows signing in, TH_ERROR a refusal, TH_RUNNING leaves the open session's turn running, TH_CLAUDE opens the
// Claude sheet, TH_SESSIONS names another list of sessions, mcp.json lists MCP servers, TH_UPDATE offers an update, and TH_DIALOG opens
// find, new, move, settings, projects, project, editor, create, connections, project-connections, schedule, or
// new-schedule. schedules.json, calendar.json, and runs.json hold what GET /api/schedules, its /calendar, and a
// schedule's /runs answer, and TH_VIEW=schedules shows the calendar.
#if DEBUG
import Foundation

@MainActor
enum Fixture {
	private static let env = ProcessInfo.processInfo.environment
	static let dir = env["TH_FIXTURE"].map { URL(fileURLWithPath: $0) }
	static var active: Bool { dir != nil }

	private static func decode<T: Decodable>(_ name: String, as type: T.Type) -> T? {
		guard let dir, let data = try? Data(contentsOf: dir.appending(path: name)) else { return nil }
		return try? JSONDecoder().decode(T.self, from: data)
	}

	static func load(into app: AppModel) {
		if env["TH_PHASE"] == "signedOut" {
			app.providers = [ProviderInfo(id: "google", title: "Google"), ProviderInfo(id: "github", title: "GitHub")]
			app.signInError = env["TH_ERROR"].flatMap { AppModel.refusals[$0] }
			app.phase = .signedOut
			return
		}
		app.me = decode("me.json", as: Me.self)
		app.sessions = decode(env["TH_SESSIONS"] ?? "sessions.json", as: [SessionRow].self) ?? []
		app.projects = decode("projects.json", as: [Project].self) ?? []
		app.servers = servers
		app.schedules.set(decode("schedules.json", as: [Schedule].self) ?? [])
		if let dir, let data = try? Data(contentsOf: dir.appending(path: "usage.json")) { app.showUsage(try? JSONSerialization.jsonObject(with: data) as? [String: Any]) }
		app.phase = .signedIn
		if env["TH_CLAUDE"] != nil { app.dialog = .claude }
		switch env["TH_DIALOG"] {
		case "find": app.dialog = .finder(.all)
		case "new": app.dialog = .finder(.new)
		case "move": app.find(.move, moving: app.sessions.first?.id)
		case "settings": app.dialog = .settings
		case "projects": app.dialog = .projects
		case "project": app.dialog = .project(app.projects.first?.id ?? "")
		case "editor": app.dialog = .projectEditor(app.projects.first?.id)
		case "create": app.dialog = .projectEditor(nil)
		case "project-connections": app.dialog = .connections(app.projects.first?.id)
		case "connections": app.dialog = .connections(nil)
		case "schedule": app.dialog = .schedule(app.schedules.all.first { $0.settings != nil }?.id ?? "")
		case "new-schedule": app.dialog = .scheduleEditor
		default: break
		}
		let dialog = app.dialog
		app.open(env["TH_OPEN"], projectId: env["TH_PROJECT"])
		if env["TH_VIEW"] == "schedules" {
			app.showSchedules()
			app.dialog = dialog
		}
	}

	static var calendar: CalendarData { decode("calendar.json", as: CalendarData.self) ?? CalendarData(runs: [], planned: [:]) }
	static var runs: [Run] { decode("runs.json", as: [Run].self) ?? [] }

	static func events(_ id: String) -> [(seq: Int, at: Double, event: [String: Any])]? {
		guard let dir, let text = try? String(contentsOf: dir.appending(path: "\(id).jsonl"), encoding: .utf8) else { return nil }
		return text.split(separator: "\n").compactMap { line in
			guard let row = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any], let event = row["event"] as? [String: Any] else { return nil }
			return (row["seq"] as? Int ?? 0, row["at"] as? Double ?? 0, event)
		}
	}

	// mcp.json: the servers every scope lists.
	static var servers: [Server] { decode("mcp.json", as: [Server].self) ?? [] }
	static var running: Bool { env["TH_RUNNING"] != nil }
	static var menu: Bool { env["TH_MENU"] != nil }
	static var expand: Bool { env["TH_EXPAND"] != nil }
	static var update: Bool { env["TH_UPDATE"] != nil }
}
#else
enum Fixture {
	static let menu = false
	static let expand = false
}
#endif
