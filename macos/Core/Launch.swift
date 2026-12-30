// How the app starts, on the Mac and on the iPhone: on the network as the person, or in debug builds on the demo. Each
// app adds `Launch.platform()` beside its @main, which sets what Core asks of its platform (Platform.swift).
import Foundation

@MainActor
enum Launch {
	static func model() -> AppModel {
		#if DEBUG
		// TH_DEMO names macos/Fixtures. The demo answers in place of the Worker and of the browser, keeps what it
		// remembers apart from the person's, and starts the same way every time (Demo.swift).
		let env = ProcessInfo.processInfo.environment
		if let directory = env["TH_DEMO"] {
			let state = Set((env["TH_DEMO_STATE"] ?? "").split(separator: ",").map(String.init))
			let suite = "tiny-harness-demo"
			let defaults = UserDefaults(suiteName: suite)!
			defaults.removePersistentDomain(forName: suite)
			if let open = env["TH_DEMO_OPEN"] { defaults.set(open, forKey: "open") }
			if let appearance = env["TH_DEMO_APPEARANCE"] { defaults.set(appearance, forKey: "appearance") }
			let demo = Demo(directory: URL(fileURLWithPath: directory), state: state)
			return AppModel(transport: demo, web: Demo.web, defaults: defaults, token: .some(state.contains("signed-out") ? nil : "demo"))
		}
		#endif
		return AppModel()
	}

	// Where the demo starts, so any state can be looked at without clicking to it: TH_DEMO_PLACE is schedules, workflows,
	// workflow (TH_DEMO_WORKFLOW is its number in Fixtures/workflows.json, and TH_DEMO_RUN=1 lights its last run), projects, project, joined, artifacts, or artifact (TH_DEMO_ARTIFACT names which), and TH_DEMO_SHEET is plans, claude, gemini, codex, preferences, settings, connections, billing, invitations, project-connections,
	// channels, picker, people, join, shared-schedule, secrets, new-secret, tools, project, new-project, schedule, or new-schedule.
	static func arrange(_ app: AppModel) {
		#if DEBUG
		let env = ProcessInfo.processInfo.environment
		guard env["TH_DEMO"] != nil, app.phase == .signedIn else { return }
		let project = app.projects.first?.id
		switch env["TH_DEMO_PLACE"] {
		case "schedules": app.showSchedules()
		case "workflows": app.show(.workflows)
		case "workflow":
			let id = "00000000-0000-4000-9000-00000000000\(env["TH_DEMO_WORKFLOW"] ?? "1")"
			app.showWorkflow(id, run: env["TH_DEMO_RUN"] == nil ? nil : app.workflows.byId(id)?.runs?.first?.id)
		case "projects": app.show(.projects)
		case "project": if let project { app.showProject(project) }
		// A new session in the project "joined" adds, as someone sees it who has just joined.
		case "joined": app.fresh("p-atlas", carry: false)
		case "artifacts": app.show(.artifacts)
		case "artifact": app.showArtifact(env["TH_DEMO_ARTIFACT"] ?? "a-landing")
		default: break
		}
		switch env["TH_DEMO_SHEET"] {
		case "plans": app.showSettings(.plans)
		case "preferences": app.showSettings()
		case "settings": app.sheet = .settings
		case "mac": if app.me?.mac == true, app.shown == "s-flaky" { app.sheet = .mac }
		case "preview": app.sheet = .preview
		case "connections": app.sheet = .connections(nil)
		case "invitations": if app.me?.admin == true { app.showSettings(.invitations) }
		case "billing": if app.me?.billing == true { app.showSettings(.billing) }
		case "project-connections": app.sheet = .connections(project)
		case "joined-connections": app.sheet = .connections("p-atlas")
		case "channels": if let project { app.sheet = .channels(project) }
		case "picker": if let project { app.sheet = .channels(project, team: "T1") }
		case "secrets": if let project { app.sheet = .secrets(project) }
		case "tools": if let project { app.sheet = .tools(project) }
		case "people": if let project { app.sheet = .people(project) }
		case "join": app.sheet = app.me?.invitations.first.map(Sheet.join)
		case "shared-schedule": app.sheet = .schedule("sch-max")
		case "new-secret": if let project { app.sheet = .secrets(project, adding: true) }
		case "project": app.sheet = .projectEditor(project)
		case "new-project": app.sheet = .projectEditor(nil)
		case "schedule": if let id = (app.schedules.all.first { $0.settings != nil && $0.proposal != nil } ?? app.schedules.all.first { $0.settings != nil })?.id { app.sheet = .schedule(id) }
		case "new-schedule": app.sheet = .scheduleEditor
		case let id?: if let plan = app.plans.first(where: { $0.rawValue == id }) { app.sheet = .plan(plan) }
		default: break
		}
		// TH_DEMO_UNFOLD=1 opens each run of steps and its first step, and TH_DEMO_SAY sends a message.
		guard env["TH_DEMO_UNFOLD"] != nil || env["TH_DEMO_SAY"] != nil else { return }
		Task {
			while !app.current.ready { try? await Task.sleep(for: .milliseconds(50)) }
			if env["TH_DEMO_UNFOLD"] != nil { app.current.unfolded = Set(app.current.items.flatMap { item in [item.id] + item.steps.prefix(1).map(\.id) }) }
			if let text = env["TH_DEMO_SAY"] {
				app.current.draft = text
				await app.current.send()
			}
		}
		#endif
	}
}
