// The demo: a stand-in for the Worker that lives inside debug builds, so the app can be run, looked at, and tested
// without signing in. It answers the same /api routes from the saved answers in macos/Fixtures and keeps what the
// person changes in memory: sessions can be renamed, moved, archived, and deleted, a message gets a scripted turn back,
// and schedules, projects, and connections save. Nothing reaches the network. Run the app with TH_DEMO=<the Fixtures
// directory>; macos/AGENTS.md lists what TH_DEMO_STATE can set up.
#if DEBUG
import Foundation

actor Demo: Transport {
	private static let week = 7 * 86_400_000.0
	// A failed billing request succeeds the next time, so Try Again works in the demo.
	private var state: Set<String>
	private var me: [String: Any]
	private var claudeAttempt: String?
	private var geminiAttempt: String?
	private let catalog: [ModelProvider]
	private var codexAttempt: String?
	private var invitations: [[String: Any]] = [
		["email": "ada@example.com", "state": "owner", "pending": false],
		["email": "max@example.com", "state": "active", "pending": false],
		["email": "an-invitation-for-a-very-long-address@example.com", "state": "invited", "pending": false],
		["email": "jin@example.com", "state": "revoked", "pending": true],
		["email": "ali@example.com", "state": "revoked", "pending": false],
	]
	private var revision = 0
	private var bill: [String: Any]
	private var sessions: [[String: Any]]
	private var projects: [[String: Any]]
	private var servers: [[String: Any]]
	private var projectServers: [String: [[String: Any]]] = [:]
	private var secretVersions: [String: [String: String]] = [:]
	// Each project's tools as its settings list them.
	private var tools: [String: [[String: Any]]] = [:]
	private var icons: [String: Data] = [:]
	private let channels: [[String: Any]]
	// The demo's one Slack workspace, with its channel IDs by project. Nil until Tiny is installed.
	private var slack: [String: Set<String>]?
	private var schedules: [[String: Any]]
	// The runs of each workflow, the newest first.
	private var flowRuns: [String: [[String: Any]]] = [:]
	// What services sent the workflows that wait for one, with what each said.
	private var flowArrived: [String: [[String: Any]]] = [:]
	// Each artifact with its number of versions. Its page and picture are files (Fixtures/artifacts).
	private var artifacts: [[String: Any]]
	private var gathered: Bool
	// The person's ID, and the coworker "team" puts in a project of theirs.
	private static let me = "u-ada"
	private static let weber: [String: Any] = ["id": "u-max", "name": "Max Weber", "email": "max@example.com", "role": "developer", "invite": "i-max"]
	private static let jin: [String: Any] = ["id": "u-jin", "name": "Jin Park", "email": "jin.park@example.com"]
	private static let ada: [String: Any] = ["id": me, "name": "Ada Morgan", "email": "ada@example.com", "role": "developer"]
	// A project of Jin's that "invited" asks the person to join, and that "joined" has them in.
	private static func atlas(_ name: String) -> [String: Any] {
		["id": "p-atlas", "name": name, "archived": false, "repo": "acme/atlas", "branch": "main", "accountCheckout": true,
		 "owner": jin, "members": [["id": me, "name": "Ada Morgan", "email": "ada@example.com", "role": "admin"]],
		 "suggested": [["title": "Slack", "url": "https://mcp.slack.com/mcp", "name": "slack"], ["title": "Linear", "url": "https://mcp.linear.app/mcp", "name": "linear"]]]
	}
	private let repos: [[String: Any]]
	private let dir: URL
	private var logs: [String: [(seq: Int, event: [String: Any])]] = [:]
	private var listeners: [String: [UUID: AsyncThrowingStream<String, Error>.Continuation]] = [:]
	private var turns: [String: Task<Void, Never>] = [:]
	private var waiting: Set<String> = []
	private var choices: [String: [String: Any]] = [:]
	private var counter = 0
	private let paced: Bool

	init(directory: URL, state: Set<String> = [], paced: Bool = true) {
		func read(_ name: String) -> Any? { (try? Data(contentsOf: directory.appending(path: name))).flatMap { try? JSONSerialization.jsonObject(with: $0) } }
		dir = directory
		self.paced = paced
		self.state = state
		let empty = state.contains("empty")
		var me = read("me.json") as? [String: Any] ?? [:]
		let definitions = read("providers.json") as? [[String: Any]] ?? []
		for plan in definitions.compactMap({ $0["id"] as? String }) {
			if state.contains("no-\(plan)") { me[plan] = NSNull() }
			if state.contains(plan) || state.contains("\(plan)-ended") {
				var info = me[plan] as? [String: Any] ?? ["connectedAt": Date().timeIntervalSince1970 * 1000]
				info["state"] = state.contains("\(plan)-ended") ? "ended" : "connected"
				me[plan] = info
			}
			if state.contains("hide-\(plan)") { me[plan] = nil }
		}
		me["id"] = Self.me
		let offered = definitions.filter { me[$0["id"] as? String ?? ""] != nil }
		me["providers"] = offered
		catalog = (try? JSONDecoder().decode([ModelProvider].self, from: JSONSerialization.data(withJSONObject: offered))) ?? []
		me["admin"] = !state.contains("guest")
		if state.contains("invited") {
			me["invitations"] = [["id": "i-atlas", "project": "Atlas", "by": "Jin Park"], ["id": "i-long", "project": "Website redesign and marketing", "by": "Max Weber"]]
		}
		if state.contains("guest") || state.contains("no-billing") { me["billing"] = false }
		let macRequest = !state.isDisjoint(with: ["mac-request", "mac-enabled", "mac-dismissed"])
		if state.contains("mac") || macRequest { me["mac"] = true }
		self.me = me
		var bill = read("billing.json") as? [String: Any] ?? [:]
		if state.contains("no-namespace") { bill["namespaceUsage"] = false }
		if state.contains("billing-pending") {
			bill["latest"] = NSNull()
			bill["total"] = NSNull()
			bill["items"] = (bill["items"] as? [[String: Any]])?.filter { $0["name"] as? String == "Workers plan" }
		}
		self.bill = bill
		var sessions = empty ? [] : read("sessions.json") as? [[String: Any]] ?? []
		// The saved sessions end ten minutes ago, whatever day the demo starts, so none of them has gone quiet.
		let now = Date().timeIntervalSince1970 * 1000
		let age = now - 600_000 - (sessions.compactMap { $0["updatedAt"] as? Double }.max() ?? 0)
		for index in sessions.indices {
			for key in ["createdAt", "updatedAt"] { if let at = sessions[index][key] as? Double { sessions[index][key] = at + age } }
		}
		// Every mark a row can have, with sessions that nobody touched for weeks.
		if !empty && state.contains("marks") {
			let marks = ["t-audit": "unread", "s-pricing": "unread", "s-warehouse": "unread", "s-changelog": "muted"]
			for index in sessions.indices { if let mark = marks[sessions[index]["id"] as? String ?? ""] { sessions[index][mark] = true } }
			for (id, title) in [("s-old", "Tidy the sign-in copy"), ("s-older", "Measure cold starts")] {
				let at = now - 3 * Self.week
				sessions.append(["id": id, "title": title, "projectId": "p-harness", "createdAt": at, "updatedAt": at, "model": "opus", "effort": "high"])
			}
		}
		if !empty && !state.contains("secrets-empty") {
			secretVersions["p-harness"] = ["LEGACY_API_TOKEN": "v1", "RELEASE_SIGNING_KEY": "v2"]
		}
		if !empty && state.contains("secret-request") {
			sessions.insert(["id": "s-secrets", "title": "Switch to the operator API", "projectId": "p-harness", "updatedAt": Date().timeIntervalSince1970 * 1000], at: 0)
		}
		if !empty && state.contains("connect") {
			sessions.insert(["id": "s-connect", "title": "Review the latest PR", "projectId": "p-harness", "updatedAt": Date().timeIntervalSince1970 * 1000], at: 0)
			choices["s-connect"] = ["on": [String]()]
		}
		if !empty && state.contains("approval") {
			sessions.insert(["id": "s-approval", "title": "Send Bo and Kim the signups", "projectId": "p-harness", "updatedAt": Date().timeIntervalSince1970 * 1000], at: 0)
		}
		if !empty && macRequest {
			sessions.insert(["id": "s-mac", "title": "Test the iPhone app", "projectId": "p-harness", "updatedAt": Date().timeIntervalSince1970 * 1000], at: 0)
		}
		if state.contains("archived"), let index = sessions.firstIndex(where: { $0["id"] as? String == "s-hello" }) {
			sessions[index]["deleteAt"] = Date().timeIntervalSince1970 * 1000 + Self.week
		}
		if state.contains("ephemeral") {
			for (id, thread) in [("s-flaky", "1797333600.000000"), ("s-changelog", "1797160800.000000")] {
				guard let index = sessions.firstIndex(where: { $0["id"] as? String == id }) else { continue }
				sessions[index]["ephemeralUntil"] = Date().timeIntervalSince1970 * 1000 + Self.week
				sessions[index]["slackThread"] = "https://app.slack.com/client/T1/C2/thread/C2-\(thread)"
			}
		}
		projects = empty ? [] : read("projects.json") as? [[String: Any]] ?? []
		if state.contains("mac") || state.contains("mac-enabled"), let index = projects.firstIndex(where: { $0["id"] as? String == "p-harness" }) {
			projects[index]["mac"] = true
		}
		if state.contains("icon"), let index = projects.firstIndex(where: { $0["id"] as? String == "p-harness" }) {
			icons["p-harness"] = try? Data(contentsOf: dir.appending(path: "icon.png"))
			projects[index]["icon"] = "1"
		}
		if !empty && state.contains("tools") {
			sessions.insert(["id": "s-tools", "title": "Move the build to Bun", "projectId": "p-harness", "updatedAt": Date().timeIntervalSince1970 * 1000], at: 0)
			tools["p-harness"] = [
				["id": "tool-postgres", "name": "Postgres", "version": "17", "script": "apt-get update\napt-get install -y postgresql-17", "check": "psql --version", "state": "ready"],
				["id": "tool-protoc", "name": "Protobuf compiler", "version": "31.1", "script": "curl -fsSL https://example.com/protoc-31.1.zip -o protoc.zip\nunzip -q protoc.zip -d /usr/local",
				 "check": "protoc --version", "state": "failed", "error": "The install script exited with 22.\ncurl: (22) The requested URL returned error: 404"],
			]
			if let index = projects.firstIndex(where: { $0["id"] as? String == "p-harness" }) { projects[index]["tools"] = tools["p-harness"].map(Self.names) }
		}
		self.sessions = sessions
		servers = read("mcp.json") as? [[String: Any]] ?? []
		if state.contains("no-github"), let index = servers.firstIndex(where: { $0["name"] as? String == "github" }) { servers[index]["oauth"] = ["signedIn": false] }
		if state.contains("joined") { projects.append(Self.atlas("Atlas")) }
		channels = read("channels.json") as? [[String: Any]] ?? []
		if !empty && !state.contains("slack-empty") && !state.contains("slack-disabled") { slack = ["p-harness": ["C2", "C4"]] }
		// A schedule keeps its times where the person is, so the calendar reads the same on any machine.
		let flows = empty ? [] : read("workflows.json") as? [[String: Any]] ?? []
		for (index, flow) in flows.enumerated() {
			flowRuns[flow["id"] as! String] = (flow["runs"] as? [[String: Any]] ?? []).enumerated().map { number, run in
				let at = now - (run["ago"] as? Double ?? 0) * 60_000
				var trace: [String: Any] = ["done": Dictionary((run["done"] as? [String] ?? []).map { ($0, 1) }) { $1 }, "ways": run["ways"] ?? [String: Any]()]
				trace["now"] = run["at"]
				trace["part"] = run["part"]
				var row: [String: Any] = ["id": -100 * (index + 1) - number, "schedule": flow["id"]!, "at": at, "state": run["state"] ?? "done", "startedAt": at, "endedAt": at + 240_000, "trace": trace]
				for key in ["title", "out", "reason"] { row[key] = run[key] }
				return row
			}
		}
		for (index, flow) in flows.enumerated() {
			guard let arrived = flow["arrived"] as? [[String: Any]] else { continue }
			flowArrived[flow["id"] as! String] = arrived.enumerated().map { number, item in
				var item = item
				item["id"] = number + 1
				item["at"] = now - (item["ago"] as? Double ?? 0) * 60_000
				if let run = item["run"] as? Int { item["run"] = -100 * (index + 1) - run }
				return item
			}
		}
		let saved = empty ? [] : read("schedules.json") as? [[String: Any]] ?? []
		schedules = (saved + flows).map { schedule in
			var schedule = schedule
			schedule["runs"] = nil
			schedule["arrived"] = nil
			for key in ["settings", "proposal"] {
				guard var holder = schedule[key] as? [String: Any] else { continue }
				if key == "settings" { holder["timezone"] = TimeZone.current.identifier } else if var settings = holder["settings"] as? [String: Any] {
					settings["timezone"] = TimeZone.current.identifier
					holder["settings"] = settings
				}
				schedule[key] = holder
			}
			return schedule
		}
		if !empty && state.contains("schedule-deletion"), let index = schedules.firstIndex(where: { $0["id"] as? String == "sch-digest" }),
		   let settings = schedules[index]["settings"] as? [String: Any] {
			schedules[index]["proposal"] = ["id": "prop-delete", "settings": settings, "remove": true] as [String: Any]
			self.sessions.insert(["id": "s-delete", "title": "Stop the issue digest", "projectId": "p-harness", "updatedAt": Date().timeIntervalSince1970 * 1000], at: 0)
			var card: [String: Any] = ["type": "harness.schedule", "schedule": "sch-digest", "proposal": "prop-delete", "change": true, "remove": true]
			for key in ["name", "when", "prompt", "model", "effort", "projectId"] { card[key] = settings[key] }
			logs["s-delete"] = [
				["type": "harness.user", "turn": 1, "text": "Nobody reads the issue digest any more. Get rid of it.", "model": "opus", "effort": "high"],
				["type": "harness.title", "title": "Stop the issue digest"],
				card,
				["type": "assistant", "message": ["content": [["type": "text", "text": "It keeps running until you delete it on the card above."]]]],
				["type": "result", "duration_ms": 8_000.0, "num_turns": 2],
				["type": "harness.turn_end", "turn": 1, "exitCode": 0],
			].enumerated().map { ($0.offset + 1, $0.element) }
		}
		artifacts = empty ? [] : read("artifacts.json") as? [[String: Any]] ?? []
		repos = read("repositories.json") as? [[String: Any]] ?? []
		gathered = empty || !state.contains("team")
	}

	// Sessions that workflows made: a run that waits for an answer, one with agents side by side, one that stopped
	// halfway, and a conversation that proposes a workflow.
	private func flowSessions(_ now: Double) {
		let id = { (number: Int) in "00000000-0000-4000-9000-00000000000\(number)" }
		func add(_ session: String, _ title: String, _ flow: Int?) {
			var row: [String: Any] = ["id": session, "title": title, "projectId": "p-harness", "createdAt": now - 60_000, "updatedAt": now - 60_000, "model": "opus", "effort": "high"]
			if let flow { row["scheduleId"] = id(flow); row["run"] = true; row["unread"] = true }
			sessions.insert(row, at: 0)
		}
		func run(_ flow: Int, _ session: String, _ change: [String: Any]) {
			let row: [String: Any] = ["id": -flow, "schedule": id(flow), "at": now - 60_000, "startedAt": now - 60_000, "session": session]
			flowRuns[id(flow), default: []].insert(row.merging(change) { $1 }, at: 0)
		}
		add("s-propose", "Make a workflow that answers bug reports", nil)
		add("s-checks", "Fix the blank login page", 2)
		run(2, "s-checks", ["state": "done", "title": "Fix the blank login page", "out": "1 problem on iPhone", "endedAt": now, "trace": ["done": ["s1": 1, "s2": 1, "s6": 1, "s7": 1], "ways": [String: Any]()]])
		add("s-stuck", "Update dependencies", 3)
		run(3, "s-stuck", ["state": "failed", "reason": "The command failed with exit code 1.", "endedAt": now, "trace": ["done": [String: Any](), "ways": [String: Any](), "now": "s1"]])
		logs["s-stuck"] = [
			["type": "harness.user", "turn": 1, "text": "Lists what is out of date", "scheduled": true, "step": ["id": "s1", "kind": "run", "text": "Lists what is out of date", "who": "command", "label": "Command"]],
			["type": "assistant", "message": ["content": [["type": "tool_use", "id": "list", "name": "Bash", "input": ["command": "npm outdated --parseable"]]]]],
			["type": "user", "message": ["content": [["type": "tool_result", "tool_use_id": "list", "content": "npm error code ENOTFOUND", "is_error": true]]]],
			["type": "harness.turn_end", "turn": 1, "exitCode": 1, "error": "The command failed with exit code 1."],
			["type": "harness.flow", "state": "failed", "reason": "The command failed with exit code 1.", "step": "s1"],
		].enumerated().map { ($0.offset + 1, $0.element) }
		add("s-flow", "Changelog", 4)
		run(4, "s-flow", ["state": "running", "waits": "Should this go out?", "trace": ["done": ["s1": 1, "write": 1], "ways": [String: Any](), "now": "s3"]])
		if let card = log("s-propose").first(where: { $0.event["type"] as? String == "harness.schedule" })?.event {
			var settings = card.filter { ["name", "when", "prompt", "model", "effort", "projectId", "steps", "starts"].contains($0.key) }
			settings.merge(["repeat": ["event": "issue_labeled", "label": "bug", "repo": "acme/harness"], "timezone": "UTC", "on": true]) { $1 }
			schedules.append(["id": card["schedule"]!, "settings": NSNull(), "proposal": ["id": card["proposal"]!, "at": now - 60_000, "settings": settings]])
		}
	}

	private static func isWorkflow(_ schedule: [String: Any]) -> Bool { settings(schedule)?["steps"] != nil }
	private static func isTimed(_ schedule: [String: Any]) -> Bool { !isWorkflow(schedule) || (settings(schedule)?["repeat"] as? [String: Any])?["at"] != nil }
	private static func settings(_ schedule: [String: Any]) -> [String: Any]? { schedule["settings"] as? [String: Any] ?? (schedule["proposal"] as? [String: Any])?["settings"] as? [String: Any] }

	private func workflow(_ schedule: [String: Any]) -> [String: Any] {
		let runs = flowRuns[schedule["id"] as! String] ?? []
		var counts: [String: [Int]] = [:]
		for run in runs {
			for (step, ways) in (run["trace"] as? [String: Any])?["ways"] as? [String: [Int]] ?? [:] { counts[step] = zip(counts[step] ?? ways.map { _ in 0 }, ways).map(+) }
		}
		var shown = listed(schedule).merging(["runs": runs, "since": 0, "total": runs.count, "counts": counts]) { $1 }
		shown["arrived"] = flowArrived[schedule["id"] as! String]
		return shown
	}

	// The person's answer to a run's question, or Try This Step Again. The rest of the run takes no time.
	private func goOn(_ id: String, _ body: [String: Any]) throws -> [String: Any] {
		guard let flow = sessions[try session(id)]["scheduleId"] as? String, let index = flowRuns[flow]?.firstIndex(where: { $0["session"] as? String == id }), var run = flowRuns[flow]?[index],
			let trace = run["trace"] as? [String: Any], var done = trace["done"] as? [String: Int], var ways = trace["ways"] as? [String: [Int]] else { throw Refusal(message: "This question is no longer waiting.", status: 409) }
		func step(_ step: [String: Any], _ output: String) {
			emit(id, ["type": "harness.user", "text": step["text"] ?? "", "scheduled": true, "step": step])
			emit(id, ["type": "assistant", "message": ["content": [["type": "tool_use", "id": self.id("step"), "name": "Bash", "input": ["command": output]]]]])
			emit(id, ["type": "harness.turn_end", "exitCode": 0, "continuing": true])
			done[step["id"] as! String, default: 0] += 1
		}
		if body["resume"] as? Bool == true {
			emit(id, ["type": "harness.flow", "state": "running"])
			step(["id": "s1", "kind": "run", "text": "Lists what is out of date", "who": "command", "label": "Command"], "npm outdated --parseable")
		} else {
			guard run["waits"] != nil, let ask = log(id).last(where: { $0.event["type"] as? String == "harness.ask" })?.event, ask["request"] as? String == body["request"] as? String,
				let paths = ask["paths"] as? [[String: Any]], let way = paths.firstIndex(where: { $0["label"] as? String == body["pick"] as? String }) else { throw Refusal(message: "This question is no longer waiting.", status: 409) }
			emit(id, body.merging(["type": "harness.ask_answer", "by": ["id": Self.me, "name": "Ada Morgan"]]) { $1 })
			emit(id, ["type": "harness.path", "step": "s3", "label": paths[way]["label"]!])
			done["s3", default: 0] += 1
			ways["s3"] = paths.indices.map { ways["s3"]?[$0] ?? 0 }
			ways["s3"]?[way] += 1
			if paths[way]["note"] as? Bool == true {
				step(["id": "write", "kind": "agent", "text": "Writes a short changelog", "who": "agent", "label": "Agent"], "cat notes.md")
				emit(id, ask.merging(["request": self.id("ask")]) { $1 })
				run["trace"] = ["done": done, "ways": ways, "now": "s3"] as [String: Any]
				flowRuns[flow]?[index] = run
				return ["answered": true]
			}
			if way == 0 { step(["id": "s4", "kind": "run", "text": "Posts it in the team channel", "who": "slack", "label": "Slack"], "tiny mcp call slack send_message") }
			run["out"] = paths[way]["label"]
		}
		run["waits"] = nil
		run["reason"] = nil
		run["state"] = "done"
		run["endedAt"] = now()
		run["trace"] = ["done": done, "ways": ways] as [String: Any]
		flowRuns[flow]?[index] = run
		var end: [String: Any] = ["type": "harness.flow", "state": "done"]
		end["out"] = run["out"]
		emit(id, end)
		return ["answered": true]
	}

	// Run Now makes a session that waits for an answer when the workflow asks for one, and is done at once otherwise.
	private func start(_ schedule: [String: Any]) {
		let id = self.id("run"), flow = schedule["id"] as! String, asks = flow.hasSuffix("4")
		sessions.insert(["id": id, "title": Self.settings(schedule)?["name"] ?? "", "projectId": "p-harness", "createdAt": now(), "updatedAt": now(), "model": "opus", "effort": "high", "scheduleId": flow, "run": true], at: 0)
		logs[id] = asks ? log("s-flow") : [(1, ["type": "harness.flow", "state": "done"])]
		var run: [String: Any] = ["id": counter, "schedule": flow, "at": now(), "startedAt": now(), "session": id, "state": asks ? "running" : "done"]
		if asks { run["waits"] = "Should this go out?" }
		run["trace"] = ["done": asks ? ["s1": 1, "write": 1] : [String: Int](), "ways": [String: [Int]](), "now": asks ? "s3" : NSNull()] as [String: Any]
		flowRuns[flow, default: []].insert(run, at: 0)
	}

	// Max is in the person's harness project, and Jin's Website has the person in it. Both share something.
	private func gather() {
		gathered = true
		for index in projects.indices {
			switch projects[index]["id"] as? String {
			case "p-harness":
				projects[index]["members"] = [Self.weber]
				projects[index]["invites"] = [["id": "i-jin", "email": "jin@example.com", "role": "developer"]]
				projects[index]["suggested"] = [["title": "PostHog", "url": "https://mcp.posthog.com/mcp", "name": "posthog"], ["title": "Linear", "url": "https://mcp.linear.app/mcp", "name": "linear"]]
				// "developer" makes it Jin's instead, with the person as a developer in it.
				if state.contains("developer") {
					projects[index]["owner"] = Self.jin
					projects[index]["members"] = [Self.ada, Self.weber.merging(["role": "admin"]) { $1 }]
					projects[index]["invites"] = nil
				}
			case "p-site":
				projects[index]["owner"] = Self.jin
				projects[index]["members"] = [Self.ada]
			default: break
			}
		}
		if let index = sessions.firstIndex(where: { $0["id"] as? String == "s-changelog" }) { sessions[index]["shared"] = true }
		let owner: [String: Any] = ["id": "u-max", "name": "Max Weber"]
		sessions.append(["id": "s-max", "title": "Speed up the test suite", "projectId": "p-harness",
			"createdAt": Date().timeIntervalSince1970 * 1000 - 11 * 3_600_000, "updatedAt": Date().timeIntervalSince1970 * 1000 - 3_600_000,
			"model": "opus", "effort": "high", "shared": true, "owner": owner])
		logs["s-max"] = [
			["type": "harness.user", "turn": 1, "text": "Find out why the suite takes nine minutes.", "model": "opus", "effort": "high"],
			["type": "harness.title", "title": "Speed up the test suite"],
			["type": "assistant", "message": ["content": [["type": "text", "text": "Every test starts its own database. Sharing one for each worker takes the suite to **two minutes**."]]]],
			["type": "result", "duration_ms": 42_000.0, "num_turns": 6],
			["type": "harness.turn_end", "turn": 1, "exitCode": 0],
			["type": "harness.user", "turn": 2, "text": "Do the tests still pass in any order?", "model": "opus", "effort": "high", "by": ["id": Self.me, "name": "Ada Morgan"]],
			["type": "assistant", "message": ["content": [["type": "text", "text": "Yes. I ran them shuffled five times. Shall I run the new suite every night?"]]]],
			["type": "result", "duration_ms": 95_000.0, "num_turns": 4],
			["type": "harness.schedule", "schedule": "sch-shuffle", "proposal": "pr-shuffle", "name": "Shuffle the tests", "when": "Every day at 02:00",
				"prompt": "Run the suite shuffled five times and report any test that fails.", "model": "opus", "effort": "high", "projectId": "p-harness"],
			["type": "harness.turn_end", "turn": 2, "exitCode": 0],
			saved(2),
		].enumerated().map { ($0.offset + 1, $0.element) }
		if state.contains("mention") { mention() }
		// The person wrote to Max before he joined.
		if state.contains("answered") {
			emit("s-changelog", ["type": "harness.chat", "followupId": UUID().uuidString, "to": [["id": "i-max", "name": "m.weber@example.com"]], "text": "Hello @m.weber! Does this **read well, @m.weber@example.com**?"])
		}
		artifacts.append(["id": "a-suite", "title": "Where the test suite spends nine minutes", "versions": 1, "createdAt": 1_797_334_900_000.0, "updatedAt": 1_797_334_900_000.0,
			"projectId": "p-harness", "session": "s-max", "owner": owner])
		if var schedule = schedules.first(where: { $0["id"] as? String == "sch-links" }), var settings = schedule["settings"] as? [String: Any] {
			schedule["id"] = "sch-max"
			settings["projectId"] = "p-harness"
			settings["name"] = "Weekly release notes"
			settings["shared"] = true
			schedule["settings"] = settings
			schedule["owner"] = owner
			schedules.append(schedule)
		}
	}

	private static func names(_ tools: [[String: Any]]) -> [[String: Any]] { tools.map { $0.filter { ["name", "version"].contains($0.key) } } }
	private static func mine(_ row: [String: Any]) -> Bool { row["owner"] == nil }

	// The browser sheet's part: every sign-in ends at once, the way it does when the person finishes it.
	@MainActor static func web(_ page: URL) async throws -> URL {
		try? await Task.sleep(for: .milliseconds(150))
		let parts = URLComponents(url: page, resolvingAgainstBaseURL: true)
		if parts?.path.hasPrefix("/auth/") == true { return URL(string: "tinyharness://signed-in?grant=demo")! }
		if parts?.path == "/slack" { return URL(string: "tinyharness://slack?code=demo%26slack&state=app.demo")! }
		let server = parts?.queryItems?.first { $0.name == "server" }?.value ?? ""
		return URL(string: "tinyharness://oauth?code=demo&state=\(server).app.demo")!
	}

	// ---- Answers ----

	private struct Refusal: Error { let message: String; var code: String?; var status = 400 }

	func paste(_ text: String, into request: URLRequest) async throws {
		guard let claudeAttempt, request.url?.path == "/api/claude/terminal/\(claudeAttempt)/ws",
		      request.url?.scheme == "wss", request.value(forHTTPHeaderField: "Sec-WebSocket-Protocol") == "tty" else {
			throw URLError(.badURL)
		}
	}

	func data(for request: URLRequest) async throws -> (Data, Int) {
		// Give views time to show a flash in the interactive demo. Model tests need no fake latency.
		if paced { try? await Task.sleep(for: .milliseconds(30)) }
		if !gathered { gather() }
		if state.remove("flows") != nil { flowSessions(now()) }
		do {
			if let file = try artifactFile(request) ?? iconFile(request) { return (file, 200) }
			let value = try answer(request)
			return (try JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]), 200)
		} catch let refusal as Refusal {
			var body: [String: Any] = ["error": refusal.message]
			if let code = refusal.code { body["code"] = code }
			return (try JSONSerialization.data(withJSONObject: body), refusal.status)
		}
	}

	private func answer(_ request: URLRequest) throws -> Any {
		let parts = URLComponents(url: request.url!.absoluteURL, resolvingAgainstBaseURL: true)!
		let query = Dictionary((parts.queryItems ?? []).map { ($0.name, $0.value ?? "") }) { $1 }
		let body = (request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) }) as? [String: Any] ?? [:]
		let method = request.httpMethod ?? "GET"
		var path = parts.path.split(separator: "/").map { $0.removingPercentEncoding ?? String($0) }
		let none = Refusal(message: "Not found.", code: "404", status: 404)

		if path.first == "auth" {
			switch path.dropFirst().joined(separator: "/") {
			case "providers": return ["providers": [["id": "google", "title": "Google"], ["id": "github", "title": "GitHub"]]]
			case "native/token": return ["token": "demo"]
			case "signout": return [:] as [String: Any]
			default: throw none
			}
		}
		guard path.first == "api" else { throw none }
		path.removeFirst()
		let project = query["project"]
		let at = { (index: Int) in index < path.count ? path[index] : nil }

		switch (method, at(0), path.count) {
		case ("GET", "me", 1): return me
		case ("POST", "dictation", 1): return ["text": "This is a sample transcript from the demo."]
		case ("GET", "invitations", 1), ("POST", "invitations", 1):
			guard me["admin"] as? Bool == true else { throw none }
			if method == "POST", let email = body["email"] as? String, let action = body["action"] as? String {
				guard email.contains("@") else { throw Refusal(message: "Enter one email address.", status: 400) }
				let old = invitations.first { $0["email"] as? String == email }
				invitations.removeAll { $0["email"] as? String == email }
				if action == "invite" || old?["state"] as? String != "invited" {
					invitations.append(["email": email, "state": action == "invite" ? "invited" : "revoked", "pending": false])
				}
				revision += 1
			}
			return ["accounts": invitations, "revision": revision]
		case ("GET", "billing", 2) where at(1) == "namespace":
			guard me["billing"] as? Bool == true, bill["namespaceUsage"] as? Bool == true else { throw none }
			if state.remove("namespace-failed") != nil {
				throw Refusal(message: "Couldn’t load Mac usage from Namespace.", status: 502)
			}
			return try JSONSerialization.jsonObject(with: Data(contentsOf: dir.appending(path: "namespace.json")))
		case ("PUT", "billing", 2) where at(1) == "cloudflare":
			guard me["billing"] as? Bool == true, var spend = bill["spending"] as? [String: Any] else { throw none }
			spend["limitCents"] = body["limitCents"]
			bill["spending"] = spend
			return bill
		case ("GET", "billing", 2) where at(1) == "cloudflare":
			guard me["billing"] as? Bool == true else { throw none }
			if state.remove("billing-failed") != nil {
				throw Refusal(message: "Couldn’t load spending. Try again in a moment.", status: 502)
			}
			return bill
		case ("GET", "projects", 1): return projects
		case ("POST", "projects", 1): return try save(project: nil, body)
		case ("PUT", "projects", 2): return try save(project: at(1), body)
		case ("PATCH", "projects", 2):
			guard let index = projects.firstIndex(where: { $0["id"] as? String == at(1) }) else { throw none }
			projects[index]["defaultModel"] = body["defaultModel"]
			return projects[index]
		case ("PUT", "projects", 4) where at(2) == "members":
			let index = try managed(at(1))
			guard let role = body["role"] as? String, Role(rawValue: role) != nil, var members = projects[index]["members"] as? [[String: Any]],
				let member = members.firstIndex(where: { $0["id"] as? String == at(3) }) else { throw none }
			members[member]["role"] = role
			projects[index]["members"] = members
			return ["role": role]
		case ("POST", "projects", 3) where at(2) == "members":
			let index = try managed(at(1))
			let email = (body["email"] as? String ?? "").lowercased()
			guard email.contains("@") else { throw Refusal(message: "Enter one email address.") }
			if (projects[index]["members"] as? [[String: Any]] ?? []).contains(where: { $0["email"] as? String == email }) {
				throw Refusal(message: "This person is already in the project.")
			}
			let invites = projects[index]["invites"] as? [[String: Any]] ?? []
			if let known = invites.firstIndex(where: { $0["email"] as? String == email }) {
				if let role = body["role"] { projects[index]["invites"] = invites.enumerated().map { $0 == known ? $1.merging(["role": role]) { $1 } : $1 } }
			} else { projects[index]["invites"] = invites + [["id": id("invite"), "email": email, "role": body["role"] ?? "developer"]] }
			return projects[index]
		case ("DELETE", "projects", 4) where at(2) == "invites":
			let index = try managed(at(1))
			projects[index]["invites"] = (projects[index]["invites"] as? [[String: Any]] ?? []).filter { $0["id"] as? String != at(3) }
			return ["withdrawn": true]
		case ("POST", "invitation", 2), ("DELETE", "invitation", 2):
			let waiting = me["invitations"] as? [[String: Any]] ?? []
			guard let invitation = waiting.first(where: { $0["id"] as? String == at(1) }) else { throw Refusal(message: "This invitation has ended. Ask for a new one.") }
			me["invitations"] = waiting.filter { $0["id"] as? String != at(1) }
			if method == "DELETE" { return ["dismissed": true] }
			projects.append(Self.atlas(invitation["project"] as? String ?? ""))
			return ["project": "p-atlas"]
		case ("DELETE", "projects", 4) where at(2) == "members":
			guard let index = projects.firstIndex(where: { $0["id"] as? String == at(1) }) else { throw none }
			if at(3) == Self.me {
				projects.remove(at: index)
				sessions.removeAll { $0["projectId"] as? String == at(1) && !Self.mine($0) }
				for i in sessions.indices where sessions[i]["projectId"] as? String == at(1) {
					sessions[i]["projectId"] = nil
					sessions[i]["shared"] = nil
				}
			} else {
				_ = try managed(at(1))
				projects[index]["members"] = (projects[index]["members"] as? [[String: Any]] ?? []).filter { $0["id"] as? String != at(3) }
				for row in sessions where row["projectId"] as? String == at(1) && (row["owner"] as? [String: Any])?["id"] as? String == at(3) { erase(row["id"] as! String) }
			}
			return [:] as [String: Any]
		case ("GET", "projects", 3) where at(2) == "secrets":
			let versions = secretVersions[at(1)!] ?? [:]
			return ["secrets": versions.keys.sorted().map { ["name": $0, "version": versions[$0]!] }]
		case ("POST", "projects", 3) where at(2) == "secrets": return try changeSecret(at(1)!, body)
		case ("GET", "projects", 3) where at(2) == "tools":
			let listed = tools[at(1)!] ?? []
			// A machine that was being prepared is ready the next time someone looks.
			tools[at(1)!] = listed.map { $0["state"] as? String == "preparing" ? $0.merging(["state": "ready"]) { $1 } : $0 }
			return ["tools": listed]
		case ("DELETE", "projects", 4) where at(2) == "tools":
			let index = try managed(at(1))
			let left = (tools[at(1)!] ?? []).filter { $0["id"] as? String != at(3) }
			tools[at(1)!] = left
			projects[index]["tools"] = Self.names(left)
			return ["tools": left]
		case ("GET", "repositories", 1): return try repositories(page: Int(query["page"] ?? "") ?? 1, search: query["q"] ?? "")

		case ("GET", "sessions", 1):
			for row in sessions {
				if let deadline = (row["deleteAt"] ?? row["ephemeralUntil"]) as? Double, deadline <= now(), let id = row["id"] as? String { erase(id) }
			}
			if query["shared"] == "1" { return sessions.filter { !Self.mine($0) } }
			return sessions.filter { Self.mine($0) && (query["runs"] == "1" || $0["run"] as? Bool != true) }
		case ("POST", "sessions", 1): return try create(body)
		case ("GET", "sessions", 2): return try view(of: at(1)!)
		case ("PATCH", "sessions", 2):
			let index = try session(at(1)!)
			guard Self.mine(sessions[index]) else { throw Refusal(message: "Only the owner of this session can do that.", status: 403) }
			if let shared = body["shared"] as? Bool {
				sessions[index]["shared"] = shared
				return ["shared": shared]
			}
			if body["keep"] as? Bool == true {
				sessions[index]["ephemeralUntil"] = nil
				sessions[index]["run"] = false
				return ["kept": true]
			}
			if let archived = body["archived"] as? Bool {
				let row = sessions[index]
				if let parent = row["parentId"] as? String, try sessions[session(parent)]["deleteAt"] != nil {
					throw Refusal(message: "Restore the session first.", status: 409)
				}
				if archived, row["running"] as? Bool == true || sessions.contains(where: { $0["parentId"] as? String == at(1) && $0["running"] as? Bool == true }) {
					throw Refusal(message: "Wait for the session and its threads to finish, or stop them before archiving.", status: 409)
				}
				if archived {
					sessions[index]["ephemeralUntil"] = nil
					sessions[index]["run"] = false
				}
				sessions[index]["deleteAt"] = archived ? (row["deleteAt"] ?? now() + Self.week) : nil
				return ["deleteAt": sessions[index]["deleteAt"] ?? NSNull()]
			}
			for key in ["title", "projectId", "model", "effort"] where body[key] != nil { sessions[index][key] = body[key] }
			if body["projectId"] != nil { sessions[index]["shared"] = nil }
			if body["projectId"] != nil { for i in sessions.indices where sessions[i]["parentId"] as? String == at(1) { sessions[i]["projectId"] = body["projectId"] } }
			return sessions[index]
		case ("GET", "sessions", 3) where at(2) == "news": return news(at(1)!, named: query["named"] != nil)
		case ("PUT", "sessions", 3) where at(2) == "mark":
			let index = try session(at(1)!)
			sessions[index]["mention"] = nil
			if let unread = body["unread"] as? Bool { sessions[index]["unread"] = unread }
			if let muted = body["muted"] as? Bool {
				let row = sessions[index]
				for i in sessions.indices where i == index || (row["run"] as? Bool == true && sessions[i]["run"] as? Bool == true && sessions[i]["scheduleId"] as? String == row["scheduleId"] as? String) {
					sessions[i]["muted"] = muted
					sessions[i]["unread"] = false
				}
			}
			return ["marked": true]
		case ("DELETE", "sessions", 2):
			_ = try session(at(1)!)
			erase(at(1)!)
			return [:] as [String: Any]
		case ("POST", "sessions", 3) where at(2) == "messages": return try message(at(1)!, body)
		case ("POST", "sessions", 3) where at(2) == "fork": return try fork(at(1)!, body)
		case ("POST", "sessions", 3) where at(2) == "connection":
			guard let id = at(1), let action = body["action"] as? String, let key = body["request"] as? String,
				let event = log(id).last(where: { $0.event["request"] as? String == key })?.event,
				let card = ConnectionRequest(event) else { throw none }
			var answer: [String: Any] = ["request": key, "action": action]
			if action == "use" {
				choices[id] = ["on": [card.name]]
				answer["connections"] = choices[id]
			}
			emit(id, answer.merging(["type": "harness.connection_answer"]) { $1 })
			return answer
		case ("POST", "sessions", 3) where at(2) == "approval":
			guard let id = at(1), let key = body["request"] as? String, let event = log(id).last(where: { $0.event["request"] as? String == key })?.event,
				let choice = ApprovalRequest(event)?.choices.first(where: { $0.value == body["choice"] as? String }) else { throw none }
			let answer: [String: Any] = ["request": key, "label": choice.label, "allowed": choice.allows]
			emit(id, answer.merging(["type": "harness.approval_answer"]) { $1 })
			return answer
		case ("POST", "sessions", 4) where at(2) == "mac" && at(3) == "access":
			let id = at(1)!
			let row = sessions[try session(id)]
			guard let request = body["request"] as? String, let action = body["action"] as? String, MacRequest.Action(rawValue: action) != nil,
				let event = log(id).last(where: { $0.event["request"] as? String == request })?.event, let info = MacRequest(event),
				row["projectId"] as? String == info.projectId, row["deleteAt"] == nil,
				let index = projects.firstIndex(where: { $0["id"] as? String == info.projectId && $0["archived"] as? Bool != true }) else {
				throw Refusal(message: "This request is no longer waiting.", status: 409)
			}
			if action == "enable" { projects[index]["mac"] = true }
			let answer = ["request": request, "projectId": info.projectId, "action": action]
			emit(id, answer.merging(["type": "harness.mac_answer"]) { $1 })
			return answer
		case ("POST", "sessions", 3) where at(2) == "tool":
			let id = at(1)!
			guard let request = body["request"] as? String, let action = body["action"] as? String, action == "add" || action == "dismiss",
				let event = log(id).last(where: { $0.event["request"] as? String == request })?.event, let info = ToolProposal(event),
				!log(id).contains(where: { $0.event["type"] as? String == "harness.tool_answer" && $0.event["request"] as? String == request }) else {
				throw Refusal(message: "This proposal is no longer waiting.", status: 409)
			}
			let index = try managed(info.projectId)
			if action == "add" {
				let others = (tools[info.projectId] ?? []).filter { $0["name"] as? String != info.name }
				tools[info.projectId] = others + [["id": request, "name": info.name, "version": info.version, "script": info.script, "check": info.check, "state": "preparing"]]
				projects[index]["tools"] = Self.names(tools[info.projectId]!)
			}
			let answer = ["request": request, "projectId": info.projectId, "action": action]
			emit(id, answer.merging(["type": "harness.tool_answer"]) { $1 })
			return answer
		case ("DELETE", "sessions", 3) where at(2) == "mac":
			guard at(1) == "s-flaky", state.remove("mac") != nil else { throw none }
			emit("s-flaky", ["type": "harness.mac", "state": "stopped"])
			return ["stopped": true]
		case ("POST", "sessions", 3) where at(2) == "stop":
			let id = at(1)!
			if let task = turns[id] { task.cancel() }
			else if sessions[try session(id)]["running"] as? Bool == true {
				// A parent waiting on threads or a running turn in a fixture has no task behind it.
				finish(id, stopped: true)
			}
			return [:] as [String: Any]
		case ("PUT", "sessions", 3) where at(2) == "mcp":
			choices[at(1)!] = body
			return body

		case (_, "slack", _): return try slackAnswer(method, at(1), query, body)
		case ("GET", "mcp", 1): return list(project)
		case ("POST", "mcp", 3) where at(2) == "signin":
			// Tokens takes a token, so it has no sign-in to open.
			if at(1) == "tokens" { throw Refusal(message: "The sign-in could not start: the server does not use OAuth.") }
			_ = try server(at(1)!, project)
			return ["url": "https://demo.invalid/oauth?server=\(at(1)!)"]
		case ("POST", "oauth", 2) where at(1) == "finish":
			let state = URLComponents(string: "?\(body["query"] as? String ?? "")")?.queryItems?.first { $0.name == "state" }?.value ?? ""
			let name = String(state.split(separator: ".").first ?? "")
			let found = try server(name, project)
			change(name, name == "github" ? nil : project) { $0["oauth"] = ["signedIn": true, "issuer": "https://\(name).example"] }
			return ["server": name, "title": (found["builtin"] as? [String: Any])?["title"] ?? found["title"] ?? name]
		case ("POST", "mcp", 3) where at(2) == "signout":
			_ = try server(at(1)!, project)
			change(at(1)!, project) { $0["oauth"] = ["signedIn": false] }
			return [:] as [String: Any]
		case ("DELETE", "mcp", 2):
			_ = try server(at(1)!, project)
			if let project { projectServers[project] = list(project).filter { $0["name"] as? String != at(1) } } else { servers.removeAll { $0["name"] as? String == at(1) } }
			return [:] as [String: Any]
		case ("PUT", "mcp", 2):
			guard let url = body["url"] as? String, url.hasPrefix("https://") else { throw Refusal(message: "Enter the server’s address, starting with https://.") }
			let title = at(1)!
			let name = title.lowercased().filter { $0.isLetter || $0.isNumber }
			let saved: [String: Any] = ["name": name, "title": title, "url": url, "headerNames": Array((body["headers"] as? [String: Any] ?? [:]).keys), "tools": body["tools"] ?? NSNull(), "oauth": ["signedIn": false]]
			var all = list(project).filter { $0["name"] as? String != name }
			all.append(saved)
			if let project { projectServers[project] = all } else { servers = all }
			return saved

		case ("POST", "codex", _) where me["codex"] != nil:
			if let info = me["codex"] as? [String: Any], info["state"] as? String == "connected" {
				return ["step": "connected", "codex": info]
			}
			if at(1) == nil {
				let id = codexAttempt ?? UUID().uuidString
				codexAttempt = id
				return ["step": "device", "attempt": id, "code": "DEMO-1234"]
			}
			guard let id = codexAttempt, id == body["attempt"] as? String else { return ["step": "refused", "reason": "expired"] }
			if at(1) == "cancel" {
				codexAttempt = nil
				return ["step": "cancelled"]
			}
			if state.contains("codex-pending") { return ["step": "pending"] }
			let info: [String: Any] = ["state": "connected", "connectedAt": now()]
			me["codex"] = info
			codexAttempt = nil
			return ["step": "connected", "codex": info]
		case ("POST", "gemini", 1) where me["gemini"] != nil:
			if let info = me["gemini"] as? [String: Any], let state = info["state"] as? String,
				state == "connected" || body["reset"] as? Double != info["connectedAt"] as? Double {
				return ["step": state, "gemini": info]
			}
			me["gemini"] = NSNull()
			let attempt = UUID().uuidString.lowercased()
			geminiAttempt = attempt
			return ["step": "open", "url": "https://accounts.google.com/demo", "attempt": attempt]
		case ("POST", "gemini", 2) where at(1) == "code" && me["gemini"] != nil:
			guard let attempt = body["attempt"] as? String, attempt == geminiAttempt else { return ["step": "refused", "reason": "expired"] }
			geminiAttempt = nil
			guard let code = body["code"] as? String, code.count >= 8 else { return ["step": "refused", "reason": "code"] }
			let gemini: [String: Any] = ["state": "connected", "connectedAt": now()]
			me["gemini"] = gemini
			return ["step": "connected", "gemini": gemini]
		case ("DELETE", let plan?, 1) where (plan == "claude" || plan == "gemini" || plan == "codex") && me[plan] != nil:
			if plan == "gemini" { geminiAttempt = nil }
			me[plan] = NSNull()
			for row in sessions where provider(of: row)?.id == plan {
				if let id = row["id"] as? String { turns[id]?.cancel() }
			}
			return [:] as [String: Any]
		case ("POST", "claude", 2) where me["claude"] != nil:
			if at(1) == "start" {
				let id = UUID().uuidString.lowercased()
				claudeAttempt = id
				return ["step": "open", "attempt": id, "url": "https://claude.ai/oauth/authorize?demo"]
			}
			guard let id = body["attempt"] as? String, id == claudeAttempt else { return ["step": "refused", "reason": "expired"] }
			claudeAttempt = nil
			if at(1) == "cancel" { return ["step": "cancelled"] }
			if state.contains("claude-refused") { return ["step": "refused", "reason": "code"] }
			let info: [String: Any] = ["state": "connected", "connectedAt": now()]
			me["claude"] = info
			return ["step": "connected", "claude": info]

		case ("GET", "artifacts", 1):
			if state.remove("artifacts-failed") != nil { throw Refusal(message: "Couldn’t load artifacts. Try again in a moment.", status: 502) }
			return artifacts.filter { Self.mine($0) == (query["shared"] != "1") }.map(shownArtifact)
		case (_, "artifacts", 2):
			let index = try artifact(at(1)!)
			if method == "GET" {
				var row = shownArtifact(artifacts[index])
				let count = row["version"] as? Int ?? 1, latest = row["updatedAt"] as? Double ?? 0
				row["versions"] = (0 ..< count).map { back -> [String: Any] in
					["version": count - back, "at": latest - Double(back) * 90_000_000, "title": row["title"] ?? ""]
				}
				return row
			}
			guard Self.mine(artifacts[index]) else { throw Refusal(message: "Only its owner can change this artifact.", status: 403) }
			if method == "DELETE" {
				artifacts.remove(at: index)
				return ["deleted": true]
			}
			for key in ["title", "shared", "public"] where body[key] != nil { artifacts[index][key] = body[key] }
			return shownArtifact(artifacts[index])
		case ("GET", "schedules", 1): return schedules.filter { Self.isTimed($0) && Self.mine($0) == (query["shared"] != "1") }.map(listed)
		case ("GET", "workflows", 1): return schedules.filter { Self.isWorkflow($0) && Self.mine($0) == (query["shared"] != "1") }.map(workflow)
		case ("POST", "sessions", 3) where at(2) == "workflow": return try goOn(at(1)!, body)
		case ("PATCH", "schedules", 2):
			guard let index = schedules.firstIndex(where: { $0["id"] as? String == at(1) && Self.mine($0) }), var settings = schedules[index]["settings"] as? [String: Any] else { throw none }
			settings["shared"] = body["shared"]
			schedules[index]["settings"] = settings
			return listed(schedules[index])
		case ("POST", "schedules", 1): return try save(schedule: nil, body)
		case ("GET", "schedules", 2) where at(1) == "calendar": return calendar(shared: query["shared"] == "1", from: Double(query["from"] ?? "") ?? 0, to: Double(query["to"] ?? "") ?? 0)
		case ("PUT", "schedules", 2): return try save(schedule: at(1), body)
		case ("DELETE", "schedules", 2):
			schedules.removeAll { $0["id"] as? String == at(1) }
			return [:] as [String: Any]
		case ("GET", "schedules", 3) where at(2) == "runs":
			guard let schedule = schedules.first(where: { $0["id"] as? String == at(1) }) else { throw none }
			let before = Double(query["before"] ?? "") ?? now()
			return Array(runs(of: schedule, from: before - 120 * 86_400_000, to: before).reversed().prefix(30))
		case ("GET", "schedules", 3) where at(2) == "webhook": return ["url": "https://tiny.example/hooks/demo", "from": "Stripe", "secret": "whsec_demo"]
		case ("GET", "schedules", 3) where at(2) == "arrived":
			guard let said = flowArrived[at(1)!]?.first(where: { "\($0["id"]!)" == query["item"] })?["payload"], let data = try? JSONSerialization.data(withJSONObject: said, options: .prettyPrinted) else { throw none }
			return ["payload": String(decoding: data, as: UTF8.self)]
		case ("POST", "schedules", 3) where at(2) == "run":
			if let schedule = schedules.first(where: { $0["id"] as? String == at(1) }), Self.isWorkflow(schedule) { start(schedule) }
			return [:] as [String: Any]
		case ("POST", "schedules", 3) where at(2) == "start" || at(2) == "dismiss":
			guard let index = schedules.firstIndex(where: { $0["id"] as? String == at(1) }), let proposal = schedules[index]["proposal"] as? [String: Any],
			      proposal["id"] as? String == body["proposal"] as? String else { throw Refusal(message: "That proposal is no longer waiting.") }
			if at(2) == "start", proposal["remove"] as? Bool == true {
				guard body["remove"] as? Bool == true else { throw Refusal(message: "This would delete the schedule, not change it.") }
				schedules.remove(at: index)
				return ["schedule": NSNull()]
			}
			schedules[index]["proposal"] = NSNull()
			if at(2) == "start", var settings = proposal["settings"] as? [String: Any] {
				settings["shared"] = body["shared"] ?? settings["shared"]
				schedules[index]["settings"] = settings
			}
			if schedules[index]["settings"] is NSNull || schedules[index]["settings"] == nil {
				schedules.remove(at: index)
				return ["schedule": NSNull()]
			}
			return ["schedule": listed(schedules[index])]
		default: throw none
		}
	}

	private func now() -> Double { (Date().timeIntervalSince1970 * 1000).rounded() }

	private func id(_ prefix: String) -> String {
		counter += 1
		return "\(prefix)-\(counter)"
	}

	// ---- Artifacts ----

	private func artifact(_ id: String) throws -> Int {
		guard let index = artifacts.firstIndex(where: { $0["id"] as? String == id }) else { throw Refusal(message: "This artifact is no longer available.", status: 404) }
		return index
	}

	private func shownArtifact(_ row: [String: Any]) -> [String: Any] {
		var row = row
		let id = row["id"] as! String
		let session = sessions.first { $0["id"] as? String == row["session"] as? String }
		row["version"] = row["versions"]
		row["versions"] = nil
		row["withSession"] = session?["shared"] as? Bool == true
		row["shared"] = row["shared"] ?? false
		row["session"] = session?["id"]
		row["url"] = "\(DEFAULT_SERVER)/a/\(id)"
		row["publicUrl"] = row["public"] as? Bool == true ? "\(DEFAULT_SERVER)/pub/demo-\(id)" : nil
		return row
	}

	private func iconFile(_ request: URLRequest) -> Data? {
		let path = request.url!.absoluteURL.path.split(separator: "/").map(String.init)
		return path.count == 4 && path[1] == "projects" && path[3] == "icon" ? icons[path[2]] : nil
	}

	// Its page as HTML, or its picture. One published in the demo borrows another's.
	private func artifactFile(_ request: URLRequest) throws -> Data? {
		let path = request.url!.absoluteURL.path.split(separator: "/").map(String.init)
		guard path.count == 4, path[1] == "artifacts", let index = try? artifact(path[2]) else { return nil }
		let name = artifacts[index]["page"] as? String ?? path[2]
		let version = URLComponents(url: request.url!, resolvingAgainstBaseURL: true)?.queryItems?.first { $0.name == "version" }?.value ?? "\(artifacts[index]["versions"]!)"
		let file = try Data(contentsOf: dir.appending(path: "artifacts/\(name).\(path[3] == "page" ? "html" : "jpg")"))
		return path[3] == "page" ? Data(String(decoding: file, as: UTF8.self).replacingOccurrences(of: "{{version}}", with: version).utf8) : file
	}

	// A message that says "publish" adds a version to the session's artifact, or makes its first.
	private func publish(_ id: String) {
		guard let session = sessions.first(where: { $0["id"] as? String == id }) else { return }
		var row: [String: Any] = ["id": self.id("artifact"), "page": "a-signups", "title": "Signups this week", "versions": 0, "createdAt": now(), "session": id]
		row["projectId"] = session["projectId"]
		if let index = artifacts.firstIndex(where: { $0["session"] as? String == id }) { row = artifacts.remove(at: index) }
		row["versions"] = (row["versions"] as? Int ?? 0) + 1
		row["updatedAt"] = now()
		artifacts.append(row)
		emit(id, ["type": "harness.artifact", "artifact": row["id"]!, "version": row["versions"]!, "title": row["title"]!])
	}

	// ---- Sessions ----

	private func provider(of row: [String: Any]) -> ModelProvider? {
		let model = row["model"] as? String ?? SessionRow.legacyModel
		return catalog.first { $0.offers(model) }
	}

	private func session(_ id: String) throws -> Int {
		guard let index = sessions.firstIndex(where: { $0["id"] as? String == id }) else { throw Refusal(message: "No such session", code: "404", status: 404) }
		return index
	}

	private func erase(_ parent: String) {
		let gone = Set([parent] + sessions.filter { $0["parentId"] as? String == parent }.compactMap { $0["id"] as? String })
		sessions.removeAll { gone.contains($0["id"] as? String ?? "") }
		for id in gone {
			waiting.remove(id)
			turns[id]?.cancel()
			for listener in (listeners[id] ?? [:]).values { listener.finish(throwing: Refusal(message: "No such session", code: "404", status: 404)) }
			listeners[id] = nil
		}
	}

	private func log(_ id: String) -> [(seq: Int, event: [String: Any])] {
		if let log = logs[id] { return log }
		let forks = sessions.first { $0["id"] as? String == id }.flatMap { provider(of: $0) }?.forks == true
		let text = (try? String(contentsOf: dir.appending(path: "\(id).jsonl"), encoding: .utf8)) ?? ""
		var log: [(seq: Int, event: [String: Any])] = []
		for line in text.split(separator: "\n") {
			guard let event = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] else { continue }
			log.append((log.count + 1, event))
			if forks, event["type"] as? String == "harness.turn_end", event["exitCode"] as? Int == 0, event["stopped"] as? Bool != true, let turn = event["turn"] as? Int {
				log.append((log.count + 1, saved(turn)))
			}
		}
		if id == "s-mac", state.contains("mac-enabled") || state.contains("mac-dismissed") {
			let action = state.contains("mac-enabled") ? "enable" : "dismiss"
			log.append((log.count + 1, ["type": "harness.mac_answer", "request": "test-ios", "projectId": "p-harness", "action": action]))
		}
		logs[id] = log
		return log
	}

	private func saved(_ turn: Int) -> [String: Any] {
		["type": "harness.saved", "turn": turn, "until": now() + 30 * 86_400_000]
	}

	private func fork(_ source: String, _ body: [String: Any]) throws -> [String: Any] {
		let turn = body["turn"] as? Int
		var row = sessions[try session(source)]
		// A coworker's session forks onto the person's own plan.
		if !Self.mine(row) { for key in ["model", "effort"] where body[key] != nil { row[key] = body[key] } }
		row["model"] = row["model"] as? String ?? SessionRow.legacyModel
		let history = log(source)
		guard let turn, let end = history.firstIndex(where: { $0.event["type"] as? String == "harness.saved" && $0.event["turn"] as? Int == turn }) else {
			throw Refusal(message: "The saved workspace for this reply is no longer available.", status: 409)
		}
		let id = try create(row)["id"] as! String
		sessions[0]["title"] = "Fork of \(row["title"] as? String ?? "Untitled session")"
		choices[id] = choices[source]
		let omitted = ["harness.title", "harness.queued", "harness.unqueued", "harness.schedule", "harness.schedule_answer",
			"harness.connection", "harness.connection_answer", "harness.approval", "harness.approval_answer", "harness.secret", "harness.secret_answer", "harness.mac_request", "harness.mac_answer", "harness.tool", "harness.tool_answer"]
		logs[id] = history[...end].filter { !omitted.contains($0.event["type"] as? String ?? "") }
		return sessions[0]
	}

	private func setup(_ row: [String: Any]) -> [String: Any] {
		let project = projects.first { $0["id"] as? String == row["projectId"] as? String }
		var setup: [String: Any] = ["repo": project?["repo"] ?? "", "branch": row["branch"] ?? project?["branch"] ?? ""]
		if let project {
			setup["scope"] = project["id"]
			setup["connections"] = list(project["id"] as? String).filter(Self.usable).compactMap { $0["name"] as? String }
		}
		return setup
	}

	private func view(of id: String) throws -> [String: Any] {
		let row = sessions[try session(id)]
		let made = setup(row)
		return ["setup": made, "started": !log(id).isEmpty, "connections": choices[id] ?? (made["connections"].map { ["on": $0] } ?? ["off": [String]()])]
	}

	private func create(_ body: [String: Any]) throws -> [String: Any] {
		guard let model = body["model"] as? String, catalog.contains(where: { $0.offers(model) }) else { throw Refusal(message: "Choose an available model.") }
		var row: [String: Any] = ["id": id("session"), "title": "", "createdAt": now(), "updatedAt": now(), "running": false, "run": false, "model": model, "effort": body["effort"] ?? "high"]
		if let project = body["projectId"] { row["projectId"] = project }
		if let branch = body["branch"] { row["branch"] = branch }
		sessions.insert(row, at: 0)
		logs[row["id"] as! String] = []
		var made = setup(row)
		if let on = body["connections"] { made["connections"] = on }
		row["setup"] = made
		return row
	}

	// Max asks the person something in his session, as the Worker tells it.
	func mention(_ text: String = "@Ada does every night sound right, or is once a week enough?") {
		guard let index = sessions.firstIndex(where: { $0["id"] as? String == "s-max" }) else { return }
		sessions[index]["unread"] = true
		sessions[index]["mention"] = ["by": "Max Weber", "at": now()]
		emit("s-max", ["type": "harness.chat", "followupId": UUID().uuidString, "to": [["id": Self.me, "name": "Ada Morgan"]], "text": text])
	}

	// What the Worker has a notification say.
	private func news(_ id: String, named: Bool) -> [String: Any] {
		let events = log(id).map(\.event)
		if named { return ["kind": "message", "text": events.last { $0["to"] != nil && $0["text"] != nil }?["text"] ?? NSNull()] }
		if let run = flowRuns.values.joined().first(where: { $0["session"] as? String == id }) {
			if let asks = run["waits"] { return ["kind": "question", "text": asks] }
			if run["state"] as? String == "failed" { return ["kind": "failed", "text": run["reason"] ?? NSNull()] }
			if let out = run["out"] { return ["kind": "answer", "text": out] }
		}
		if let error = events.last(where: { $0["type"] as? String == "harness.turn_end" })?["error"] { return ["kind": "failed", "text": error] }
		let said = events.last { $0["type"] as? String == "assistant" }?["message"] as? [String: Any]
		return ["kind": "answer", "text": (said?["content"] as? [[String: Any]])?.last { $0["text"] != nil }?["text"] ?? NSNull()]
	}

	private func emit(_ id: String, _ event: [String: Any]) {
		var log = log(id)
		let seq = (log.last?.seq ?? 0) + 1
		log.append((seq, event))
		logs[id] = log
		for listener in (listeners[id] ?? [:]).values { Self.send(listener, seq, event) }
	}

	private static func send(_ listener: AsyncThrowingStream<String, Error>.Continuation, _ seq: Int?, _ event: [String: Any]) {
		guard let data = try? JSONSerialization.data(withJSONObject: event), let text = String(data: data, encoding: .utf8) else { return }
		if let seq { listener.yield("id: \(seq)") }
		listener.yield("data: \(text)")
	}

	private func running(_ id: String, _ value: Bool) {
		if let index = sessions.firstIndex(where: { $0["id"] as? String == id }) { sessions[index]["running"] = value }
	}

	// What "long reply" is answered with: eight paragraphs, about 450 words, which take about six seconds to write.
	private static let long = (1 ... 8).map { "Paragraph \($0). " + Array(repeating: "The quick brown fox jumps over the lazy dog.", count: 6).joined(separator: " ") }.joined(separator: "\n\n")

	// A message gets a short scripted turn: one command, then a reply written a word at a time. A message that says
	// "slow" runs until stopped, "wait for threads" or "wait for a job" waits for a follow-up or Stop,
	// "background work" gives two results with a pause, "fail" ends in an error, "long reply" gets a long one,
	// "no branch" is refused like a missing branch, "delete thread" deletes the session's finished threads, and
	// "publish" publishes an artifact, or its next version. "notify" names Max in the reply.
	private func message(_ id: String, _ body: [String: Any]) throws -> [String: Any] {
		let index = try session(id)
		let root = try session(sessions[index]["parentId"] as? String ?? id)
		if sessions[root]["deleteAt"] != nil || sessions[index]["deleteAt"] != nil {
			throw Refusal(message: "Restore the session before sending a message.", status: 409)
		}
		let text = body["text"] as? String ?? ""
		// Who it names, whom the Worker tells. With `chat` it is for them alone and starts nothing.
		let named = body["mentions"] as? [String] ?? []
		let project = projects.first { $0["id"] as? String == sessions[index]["projectId"] as? String }
		let people = ([project?["owner"] as? [String: Any]].compactMap { $0 } + (project?["members"] as? [[String: Any]] ?? [])
			+ (project?["invites"] as? [[String: Any]] ?? []).map { ["id": $0["id"] ?? "", "name": $0["email"] ?? ""] }).filter { named.contains($0["id"] as? String ?? "") }
		if !named.isEmpty, sessions[root]["shared"] as? Bool != true { throw Refusal(message: "Share this session so the people you mention can open it.", code: "private", status: 409) }
		if people.count < named.count { throw Refusal(message: "Someone you mentioned isn’t in this project.", status: 409) }
		let to = people.map { ["id": $0["id"] ?? "", "name": $0["name"] ?? ""] }
		if body["chat"] as? Bool == true {
			var event: [String: Any] = ["type": "harness.chat", "followupId": body["followupId"] ?? "", "to": to, "text": text]
			if let images = body["images"] as? [[String: String]] { event["previews"] = images.compactMap { $0["preview"] } }
			if !Self.mine(sessions[index]) { event["by"] = ["id": Self.me, "name": "Ada Morgan"] }
			sessions[index]["updatedAt"] = now()
			emit(id, event)
			if sessions[index]["title"] as? String == "" {
				sessions[index]["title"] = String(text.prefix(48))
				emit(id, ["type": "harness.title", "title": String(text.prefix(48))])
			}
			return ["accepted": true]
		}
		guard let provider = provider(of: sessions[index]) else { throw Refusal(message: "This model is unavailable.") }
		if Self.mine(sessions[index]), (me[provider.id] as? [String: Any])?["state"] as? String != "connected" {
			return ["accepted": false, "reason": "Connect your \(provider.name) plan to send messages.", "code": "\(provider.id)-missing"]
		}
		if text.contains("no branch") { return ["accepted": false, "reason": "The branch “\(body["branch"] as? String ?? "main")” does not exist in this repository.", "code": "checkout"] }
		let busy = sessions[index]["running"] as? Bool == true
		if busy, body["followupId"] == nil { return ["accepted": false, "reason": "A turn is already running."] }
		sessions[index]["updatedAt"] = now()
		sessions[index]["run"] = false
		if sessions[root]["ephemeralUntil"] != nil { sessions[root]["ephemeralUntil"] = now() + Self.week }
		var message: [String: Any] = ["text": text, "model": body["model"] ?? sessions[index]["model"] ?? SessionRow.legacyModel, "effort": body["effort"] ?? sessions[index]["effort"] ?? "high"]
		if let images = body["images"] as? [[String: String]] { message["previews"] = images.compactMap { $0["preview"] } }
		message["followupId"] = body["followupId"]
		if !to.isEmpty { message["to"] = to }
		if !Self.mine(sessions[index]) { message["by"] = ["id": Self.me, "name": "Ada Morgan"] }
		if busy {
			// It joins the running turn, or replaces a wait with a new one.
			var event = message
			event["type"] = "harness.followup"
			emit(id, event)
			if waiting.contains(id) { finish(id, next: message) }
			return ["accepted": true]
		}
		begin(id, message)
		return ["accepted": true]
	}

	private func begin(_ id: String, _ message: [String: Any]) {
		let first = log(id).isEmpty
		var event = message
		event["type"] = "harness.user"
		let text = event["text"] as? String ?? ""
		running(id, true)
		emit(id, event)
		turns[id] = Task { await self.turn(id, text, first: first) }
	}

	private func stamp() -> String { ISO8601DateFormatter().string(from: Date()) }

	private func turn(_ id: String, _ text: String, first: Bool) async {
		func pause(_ ms: Int, required: Bool = false) async -> Bool {
			guard paced || required else { return !Task.isCancelled }
			return (try? await Task.sleep(for: .milliseconds(ms))) != nil
		}
		let tool = self.id("toolu")
		var stopped = !(await pause(200))
		if !stopped {
			if first {
				let title = String(text.split(whereSeparator: \.isNewline).first ?? "Image").prefix(48)
				if let index = sessions.firstIndex(where: { $0["id"] as? String == id }) { sessions[index]["title"] = String(title) }
				emit(id, ["type": "harness.title", "title": String(title)])
			}
			emit(id, ["type": "assistant", "timestamp": stamp(), "message": ["content": [["type": "tool_use", "id": tool, "name": "Bash", "input": ["command": "ls -la", "description": "Listing the workspace"]]]]])
			let slow = text.contains("slow")
			stopped = !(await pause(slow ? 120_000 : 350, required: slow))
		}
		if !stopped {
			emit(id, ["type": "user", "timestamp": stamp(), "message": ["content": [["type": "tool_result", "tool_use_id": tool, "content": "README.md\nsrc\ntest"]]]])
			if text.contains("make changes"), let index = try? session(id) { sessions[index]["ephemeralUntil"] = nil }
			if text.contains("publish") { publish(id) }
			if text.contains("delete thread") {
				// The Worker lets an agent delete only its own threads, and never one whose turn is running.
				for thread in sessions.filter({ $0["parentId"] as? String == id && $0["running"] as? Bool != true }) {
					guard let gone = thread["id"] as? String else { continue }
					sessions.removeAll { $0["id"] as? String == gone }
					emit(id, ["type": "harness.thread", "thread": gone, "name": thread["title"] as? String ?? "", "deleted": true])
				}
			}
			let echo = text.isEmpty ? "You sent an image." : "You wrote: \(text)"
			let reply = text.contains("long reply") ? Self.long : text.contains("notify") ? "The tests pass. **@Max**, the changelog is ready for you to read." : "This is the demo, so nothing ran. \(echo)"
			emit(id, ["type": "stream_event", "event": ["type": "content_block_start", "content_block": ["type": "text"]]])
			for word in reply.split(separator: " ", omittingEmptySubsequences: false) {
				if !(await pause(12)) { stopped = true; break }
				emit(id, ["type": "stream_event", "event": ["type": "content_block_delta", "delta": ["type": "text_delta", "text": word + " "]]])
			}
			if !stopped {
				emit(id, ["type": "assistant", "timestamp": stamp(), "message": ["content": [["type": "text", "text": reply]]]])
				if !text.contains("fail") { emit(id, ["type": "result", "duration_ms": 1400.0, "num_turns": 2]) }
				if text.contains("background work") {
					stopped = !(await pause(3000, required: true))
					if !stopped { emit(id, ["type": "result", "duration_ms": 4400.0, "num_turns": 3]) }
				} else if text.contains("wait for threads") || text.contains("wait for a job") {
					emit(id, text.contains("wait for a job") ? ["type": "harness.waiting", "job": "0123456789ab"] : ["type": "harness.waiting", "count": 1])
					waiting.insert(id)
					turns[id] = nil
					return
				}
			}
		}
		if !stopped, !text.contains("fail"), text.contains("archive me"),
		   let index = try? session(id), sessions[index]["run"] as? Bool != true,
		   !sessions.contains(where: { $0["parentId"] as? String == id && $0["running"] as? Bool == true }) {
			sessions[index]["ephemeralUntil"] = nil
			sessions[index]["deleteAt"] = now() + Self.week
		}
		finish(id, stopped: stopped, failed: text.contains("fail"), told: text.contains("notify") ? [["id": "u-max", "name": "Max Weber"]] : nil)
	}

	private func finish(_ id: String, stopped: Bool = false, failed: Bool = false, told: [[String: String]]? = nil, next: [String: Any]? = nil) {
		waiting.remove(id)
		let turn = log(id).count { $0.event["type"] as? String == "harness.user" }
		var end: [String: Any] = ["type": "harness.turn_end", "turn": turn, "exitCode": 0]
		if stopped { end["stopped"] = true } else if failed { end["error"] = "The demo turn failed, as the message asked." } else if let told { end["to"] = told }
		if next != nil { end["continuing"] = true }
		emit(id, end)
		if !stopped, !failed, let row = sessions.first(where: { $0["id"] as? String == id }), provider(of: row)?.forks == true { emit(id, saved(turn)) }
		if let next {
			begin(id, next)
		} else {
			running(id, false)
			turns[id] = nil
			// Work the person asked for is unread until they look, as the Worker has it.
			let asked = log(id).last { $0.event["type"] as? String == "harness.user" }?.event["agent"] as? Bool != true
			if !stopped, asked, let index = try? session(id), sessions[index]["muted"] as? Bool != true { sessions[index]["unread"] = true }
		}
	}

	// A session's stream: its stored events, then what a turn adds while the stream stays open.
	func lines(for request: URLRequest) async throws -> (AsyncThrowingStream<String, Error>, Int) {
		let parts = URLComponents(url: request.url!.absoluteURL, resolvingAgainstBaseURL: true)!
		let path = parts.path.split(separator: "/").map(String.init)
		let id = path.count > 2 ? path[2] : ""
		let after = Int(parts.queryItems?.first { $0.name == "after" }?.value ?? "") ?? 0
		guard let row = sessions.first(where: { $0["id"] as? String == id }) else { return (AsyncThrowingStream { $0.finish() }, 404) }
		let key = UUID()
		let (stream, listener) = AsyncThrowingStream<String, Error>.makeStream()
		for entry in log(id) where entry.seq > after { Self.send(listener, entry.seq, entry.event) }
		var snapshot: [String: Any] = ["type": "harness.caught_up", "running": row["running"] as? Bool ?? false]
		// Stay at startup: a ready Mac would open a network connection to the desktop viewer.
		if id == "s-flaky", state.contains("mac") { snapshot["mac"] = "starting" }
		if id == "s-flaky", let kind = ["phone", "mac", "web"].first(where: { state.contains("preview-\($0)") }) {
			if kind != "web" { snapshot["mac"] = "ready" }
			let info = ["preview": "demo", "kind": kind, "name": kind == "phone" ? "iPhone 17 Pro" : kind == "mac" ? "tiny-harness" : "Garden planner"]
			Self.send(listener, nil, info.merging(["type": "harness.preview"]) { $1 })
			snapshot["preview"] = info
		}
		Self.send(listener, nil, snapshot)
		listeners[id, default: [:]][key] = listener
		// The Worker says it is still there every few seconds, and the app takes a silent stream for a dead one.
		let alive = Task {
			while (try? await Task.sleep(for: .seconds(5))) != nil { listener.yield(": keep-alive") }
		}
		listener.onTermination = { _ in
			alive.cancel()
			Task { await self.forget(id, key) }
		}
		return (stream, 200)
	}

	private func forget(_ id: String, _ key: UUID) { listeners[id]?[key] = nil }

	// ---- Projects ----

	// Remember only the version, never a value or a copy of the request body.
	private func changeSecret(_ project: String, _ body: [String: Any]) throws -> [String: Bool] {
		let invalid = Refusal(message: "Invalid secret change.")
		guard let name = body["name"] as? String, let action = body["action"] as? String,
			body["version"] is String || body["version"] is NSNull,
			(action == "save" || action == "ephemeral") ? body["value"] is String : body["value"] == nil else { throw invalid }
		let version = body["version"] as? String
		let request = body["request"] as? String
		let session = body["session"] as? String
		if let request, let session {
			guard let event = log(session).last(where: { $0.event["request"] as? String == request })?.event,
				let info = SecretRequest(event), info.projectId == project, info.secret.name == name, info.secret.version == version,
				action == "dismiss" || (info.remove == (action == "delete") && (!info.ephemeral || action == "ephemeral")) else { throw invalid }
		} else if request != nil || session != nil || action == "dismiss" || action == "ephemeral" { throw invalid }
		if action != "dismiss" {
			guard secretVersions[project]?[name] == version else { throw Refusal(message: "This secret has changed. Check the project’s secrets.", status: 409) }
			if action != "ephemeral" {
				_ = try managed(project)
				secretVersions[project, default: [:]][name] = action == "save" ? id("version") : nil
			}
		}
		if let request, let session { emit(session, ["type": "harness.secret_answer", "request": request, "action": action]) }
		return ["ok": true]
	}

	// Where a project is, once the person may configure it, as `manages` in src/registry.ts decides.
	private func managed(_ id: String?) throws -> Int {
		guard let index = projects.firstIndex(where: { $0["id"] as? String == id }) else { throw Refusal(message: "No such project.", status: 404) }
		let members = projects[index]["members"] as? [[String: Any]] ?? []
		guard projects[index]["owner"] == nil || members.contains(where: { $0["id"] as? String == Self.me && $0["role"] as? String == "admin" }) else {
			throw Refusal(message: "Only an admin can change this project.", status: 409)
		}
		return index
	}

	private func save(project id: String?, _ body: [String: Any]) throws -> [String: Any] {
		if let id { _ = try managed(id) }
		let name = (body["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
		if name.isEmpty { throw Refusal(message: "Give the project a name.") }
		let branch = (body["branch"] as? String ?? "").isEmpty ? "main" : body["branch"] as? String ?? "main"
		if branch.contains(" ") { throw Refusal(message: "Enter a valid branch name.") }
		let machine = body["machine"] as? String ?? Project.defaultMachine
		guard Project.machines.contains(where: { $0.value == machine }) else { throw Refusal(message: "Choose a machine size.") }
		let index = projects.firstIndex { $0["id"] as? String == id }
		var saved: [String: Any] = [
			"id": id ?? self.id("project"), "name": name, "repo": body["repo"] ?? "", "branch": branch, "archived": body["archived"] ?? false,
			"accountCheckout": body["accountCheckout"] ?? false, "machine": machine,
			"defaultModel": body["defaultModel"] ?? index.flatMap { projects[$0]["defaultModel"] } ?? NSNull(),
		]
		saved["mac"] = body["mac"]
		saved["instructions"] = body["instructions"] ?? index.flatMap { projects[$0]["instructions"] }
		saved["emblem"] = body["emblem"] ?? index.flatMap { projects[$0]["emblem"] }
		for key in ["owner", "members", "invites", "suggested", "tools"] { saved[key] = index.flatMap { projects[$0][key] } }
		saved["icon"] = index.flatMap { projects[$0]["icon"] }
		if let image = (body["image"] as? String).flatMap({ Data(base64Encoded: $0) }) {
			icons[saved["id"] as! String] = image
			saved["icon"] = self.id("icon")
		} else if body["image"] is NSNull { saved["icon"] = nil }
		if let suggested = body["suggested"] as? [[String: String]] {
			saved["suggested"] = suggested.map { $0.merging(["name": MCP.key($0["title"] ?? "")]) { $1 } }
		}
		if let index { projects[index] = saved } else { projects.append(saved) }
		return saved
	}

	private func repositories(page: Int, search: String) throws -> [String: Any] {
		if !search.isEmpty {
			return ["repos": ["\(search)/\(search)", "example/\(search)", "\(search)-labs/core"].map { ["repo": $0, "branch": "main", "private": false] }, "more": false]
		}
		guard servers.contains(where: { $0["name"] as? String == "github" && Self.usable($0) }) else { throw Refusal(message: "Connect GitHub to browse your repositories.") }
		let size = 6
		let slice = repos.dropFirst((page - 1) * size).prefix(size)
		return ["repos": Array(slice), "more": page * size < repos.count]
	}

	// ---- Slack ----

	private func slackAnswer(_ method: String, _ path: String?, _ query: [String: String], _ body: [String: Any]) throws -> [String: Any] {
		let ready = !state.contains("slack-disabled")
		if method == "GET", path == nil, let project = query["project"] {
			let connected = channels.filter { slack?[project]?.contains($0["id"] as? String ?? "") == true }
			let workspace: [String: Any] = ["id": "T1", "name": "Acme", "channels": connected]
			return ["ready": ready, "workspaces": slack == nil ? [] : [workspace]]
		}
		guard ready else { throw Refusal(message: "Slack is unavailable. Try again later.") }
		if method == "POST", path == "install", body["native"] as? Bool == true, let project = body["project"] as? String,
		   projects.contains(where: { $0["id"] as? String == project && $0["archived"] as? Bool != true }) {
			return ["url": "https://demo.invalid/slack"]
		}
		if method == "POST", path == "finish" {
			let items = URLComponents(string: "?\(body["query"] as? String ?? "")")?.queryItems ?? []
			guard items.contains(URLQueryItem(name: "state", value: "app.demo")) else { throw Refusal(message: "This Slack link has expired.") }
			if items.contains(where: { $0.name == "error" }) { throw Refusal(message: "Slack connection cancelled.") }
			guard items.contains(URLQueryItem(name: "code", value: "demo&slack")) else { throw Refusal(message: "Slack couldn’t connect.") }
			if slack == nil { slack = [:] }
			return ["team": "T1"]
		}
		let missing = Refusal(message: "No such Slack connection.", status: 404)
		guard slack != nil, (query["team"] ?? body["team"] as? String) == "T1" else { throw missing }
		if method == "DELETE", path == "install" {
			slack = nil
			return ["ok": true]
		}
		guard path == "channels" else { throw missing }
		if method == "GET" {
			let cursor = "page+2&after="
			if query["cursor"] == cursor { return ["channels": Array(channels.dropFirst(5)), "next": ""] }
			return ["channels": Array(channels.prefix(5)), "next": cursor]
		}
		guard let project = body["project"] as? String, let channel = body["channel"] as? String,
		      channels.contains(where: { $0["id"] as? String == channel }) else { throw missing }
		_ = try managed(project)
		if method == "PUT" { slack?[project, default: []].insert(channel) }
		else if method == "DELETE" { slack?[project]?.remove(channel) }
		else { throw missing }
		return ["ok": true]
	}

	// ---- Connections ----

	private static func usable(_ server: [String: Any]) -> Bool {
		server["builtin"] == nil || server["builtin"] is NSNull || (server["oauth"] as? [String: Any])?["signedIn"] as? Bool == true
	}

	// A project starts with the catalog's servers, and only GitHub signed in, where the person connected it.
	private func list(_ project: String?) -> [[String: Any]] {
		guard let project else { return servers }
		return own(project).map { server in
			// GitHub is the person's one connection, on in every project.
			server["name"] as? String == "github" ? servers.first { $0["name"] as? String == "github" } ?? server : server
		}
	}

	private func own(_ project: String) -> [[String: Any]] {
		if let own = projectServers[project] { return own }
		let own = servers.filter { !($0["builtin"] == nil || $0["builtin"] is NSNull) }.map { server in
			var server = server
			server["oauth"] = ["signedIn": false]
			return server
		}
		projectServers[project] = own
		return own
	}

	private func server(_ name: String, _ project: String?) throws -> [String: Any] {
		guard let found = list(project).first(where: { $0["name"] as? String == name }) else { throw Refusal(message: "No such server.", status: 404) }
		if let builtin = found["builtin"] as? [String: Any], builtin["ready"] as? Bool == false { throw Refusal(message: "This service is unavailable. Refresh connections and try again.") }
		return found
	}

	private func change(_ name: String, _ project: String?, _ edit: (inout [String: Any]) -> Void) {
		var all = list(project)
		guard let index = all.firstIndex(where: { $0["name"] as? String == name }) else { return }
		edit(&all[index])
		if let project { projectServers[project] = all } else { servers = all }
	}

	// ---- Schedules ----

	private static let weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]

	// When a schedule is due between two times, as the Worker works it out from its recurrence.
	private func due(_ settings: [String: Any], from: Double, to: Double) -> [Double] {
		guard let rule = settings["repeat"] as? [String: Any], let at = rule["at"] as? String, to > from else { return [] }
		if let date = rule["date"] as? String {
			let format = DateFormatter()
			format.locale = Locale(identifier: "en_US_POSIX")
			format.timeZone = TimeZone(identifier: settings["timezone"] as? String ?? "") ?? .current
			format.dateFormat = "yyyy-MM-dd HH:mm"
			guard let instant = format.date(from: "\(date) \(at)") else { return [] }
			let ms = instant.timeIntervalSince1970 * 1000
			return ms >= from && ms < to ? [ms] : []
		}
		let calendar = Calendar.current
		let clock = at.split(separator: ":").compactMap { Int($0) }
		guard clock.count == 2 else { return [] }
		var times: [Double] = []
		var day = calendar.startOfDay(for: Date(timeIntervalSince1970: from / 1000))
		while day.timeIntervalSince1970 * 1000 < to {
			let first = calendar.date(bySettingHour: clock[0], minute: clock[1], second: 0, of: day) ?? day
			if let hours = rule["hours"] as? Int, hours > 0 {
				var time = first
				while calendar.isDate(time, inSameDayAs: day) {
					times.append(time.timeIntervalSince1970 * 1000)
					time = time.addingTimeInterval(Double(hours) * 3600)
				}
			} else if let monthDay = rule["monthDay"] as? Int {
				if calendar.component(.day, from: day) == monthDay { times.append(first.timeIntervalSince1970 * 1000) }
			} else if (rule["days"] as? [String] ?? []).contains(Self.weekdays[calendar.component(.weekday, from: day) - 1]) {
				times.append(first.timeIntervalSince1970 * 1000)
			}
			day = calendar.date(byAdding: .day, value: 1, to: day) ?? day.addingTimeInterval(86_400)
		}
		return times.filter { $0 >= from && $0 < to }
	}

	// The runs a schedule has had: one for each time it was due, most of them done, now and then one that failed or
	// was skipped, so every state shows somewhere.
	private func runs(of schedule: [String: Any], from: Double, to: Double) -> [[String: Any]] {
		guard let settings = schedule["settings"] as? [String: Any], let id = schedule["id"] as? String else { return [] }
		if Self.isWorkflow(schedule) { return (flowRuns[id] ?? []).filter { ($0["at"] as! Double) >= from && ($0["at"] as! Double) < to } }
		let kept = sessions.first { $0["scheduleId"] as? String == id }?["id"]
		let times = due(settings, from: from, to: min(to, now()))
		return times.enumerated().map { index, at in
			let number = Int(at / 60_000)
			let state = number % 11 == 0 ? "failed" : number % 13 == 0 ? "skipped" : "done"
			var run: [String: Any] = ["id": number, "schedule": id, "at": at, "state": state]
			if state == "skipped" { run["reason"] = "The plan was not connected" } else {
				run["startedAt"] = at + 2000
				run["endedAt"] = at + 2000 + Double(40 + number % 200) * 1000
			}
			// The newest run keeps its session, so a run can be opened.
			if index == times.count - 1, state != "skipped", let kept { run["session"] = kept }
			return run
		}
	}

	private func calendar(shared: Bool, from: Double, to: Double) -> [String: Any] {
		var planned: [String: [Double]] = [:]
		var all: [[String: Any]] = []
		for schedule in schedules where Self.mine(schedule) != shared && Self.isTimed(schedule) {
			guard let settings = schedule["settings"] as? [String: Any], let id = schedule["id"] as? String else { continue }
			all += runs(of: schedule, from: from, to: to)
			if settings["on"] as? Bool == true { planned[id] = due(settings, from: max(from, now()), to: to) }
		}
		return ["runs": all, "planned": planned]
	}

	// A schedule as the list shows it, with the time of its next run.
	private func listed(_ schedule: [String: Any]) -> [String: Any] {
		var schedule = schedule
		if let settings = schedule["settings"] as? [String: Any], settings["on"] as? Bool == true {
			let once = (settings["repeat"] as? [String: Any])?["date"] != nil
			schedule["next"] = due(settings, from: now(), to: once ? .infinity : now() + 62 * 86_400_000).first ?? NSNull()
		} else {
			schedule["next"] = NSNull()
		}
		return schedule
	}

	private static func words(_ rule: [String: Any]) -> String {
		let at = rule["at"] as? String ?? ""
		if let date = rule["date"] as? String { return "Once on \(date) at \(at)" }
		if let hours = rule["hours"] as? Int { return hours == 1 ? "Every hour from \(at)" : "Every \(hours) hours from \(at)" }
		if let day = rule["monthDay"] as? Int { return "Day \(day) of every month at \(at)" }
		let days = rule["days"] as? [String] ?? []
		if days == ["mon", "tue", "wed", "thu", "fri"] { return "Weekdays at \(at)" }
		if days.count == 7 { return "Every day at \(at)" }
		return "\(days.map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: ", ")) at \(at)"
	}

	private func save(schedule id: String?, _ body: [String: Any]) throws -> [String: Any] {
		var settings = body
		if (settings["name"] as? String ?? "").isEmpty { throw Refusal(message: "Give the schedule a name.") }
		settings["when"] = Self.words(settings["repeat"] as? [String: Any] ?? [:])
		if let index = schedules.firstIndex(where: { $0["id"] as? String == id }) {
			for key in ["steps", "starts", "when"] where Self.isWorkflow(schedules[index]) { settings[key] = Self.settings(schedules[index])?[key] }
			schedules[index]["settings"] = settings
			return listed(schedules[index])
		}
		let made: [String: Any] = ["id": self.id("schedule"), "settings": settings, "proposal": NSNull()]
		schedules.append(made)
		return listed(made)
	}
}
#endif
