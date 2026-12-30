// Workflows, as the page's public/workflows.js: the account's workflows with their latest runs, what needs the person,
// and the way a run went through the steps. A workflow is a schedule with steps, so it is approved, switched on and
// off, shared, and deleted through Schedules.swift. The agent writes the steps, and the app only shows them.
import Foundation
import Observation

// What starts a workflow, in words, and whose mark goes with it.
struct Starts: Decodable, Equatable { let who: String; let text: String }

// One step (src/workflows.ts). `kind` is agent, run, ask, wait, together, or each. `who` is who does it: the agent, the
// person, or the service its command reaches.
struct FlowStep: Decodable, Equatable, Identifiable {
	// One of the ways a step can go. After its own steps the run goes on, unless it ends or goes back to a step.
	struct Path: Decodable, Equatable { let label: String; let steps: [FlowStep]; var end: Bool?; var back: String? }
	// One of the agents that work at the same time.
	struct Lane: Decodable, Equatable, Identifiable { let id: String; let name: String; let text: String; let prompt: String }
	let id: String
	let kind: String
	let text: String
	let who: String
	let label: String
	var prompt: String?
	var command: String?
	var paths: [Path]?
	var lanes: [Lane]?
	var steps: [FlowStep]?
}

extension [FlowStep] {
	// Each step with those inside it, in the order they are read.
	var every: [FlowStep] {
		flatMap { step in [step] + (step.paths ?? []).flatMap(\.steps.every) + (step.steps?.every ?? []) }
	}
}

// The way a run went: how often it did each step and took each way, where it is, and which item it is on.
struct Trace: Decodable, Equatable {
	struct Part: Decodable, Equatable { let k: Int; let n: Int; let item: String }
	var done: [String: Int]
	var ways: [String: [Int]]
	var now: String?
	var part: Part?
}

// How one run lights a map: dark where it passed, faded where it didn't. Without a run nothing is lit.
struct FlowLight: Equatable {
	enum State { case plain, ahead, done, now, waiting, failed, off }
	private var states: [String: State] = [:]
	private var ways: [String: [Bool]] = [:]
	private var joined: Set<String> = []
	private(set) var part: Trace.Part?
	private(set) var over = false
	private(set) var isLit = false

	init(_ steps: [FlowStep], _ run: Run?) {
		guard let run, let trace = run.trace else { return }
		isLit = true
		part = trace.part
		over = trace.now == nil
		let here: State = run.state == "failed" || run.state == "stopped" ? .failed : run.waits != nil ? .waiting : .now
		let every = steps.every
		for step in every {
			let state: State = step.id == trace.now ? here : trace.done[step.id] != nil || step.steps?.every.contains { $0.id == trace.now } == true ? .done : step.kind == "each" ? .plain : over ? .off : .ahead
			states[step.id] = state
			for lane in step.lanes ?? [] { states[lane.id] = state == .failed ? .now : state }
			if let lanes = step.lanes { ways[step.id] = lanes.map { _ in state != .ahead && state != .off } }
			if let paths = step.paths { ways[step.id] = paths.indices.map { way in trace.ways[step.id].map { way < $0.count && $0[way] > 0 } ?? false } }
		}
		// The lines below a step's ways are lit once the run went on from there.
		for (index, step) in every.enumerated() where ways[step.id] != nil {
			let after = every.dropFirst(index + [step].every.count)
			if over || after.contains(where: { ![.plain, .ahead, .off].contains(states[$0.id]) }) { joined.insert(step.id) }
		}
	}

	func state(_ id: String) -> State { states[id] ?? .plain }
	func took(_ step: String, _ way: Int) -> Bool { ways[step].map { way < $0.count && $0[way] } ?? false }
	func decided(_ step: String) -> Bool { ways[step]?.contains(true) ?? false }
	func wentOn(_ step: String) -> Bool { joined.contains(step) }
}

// How one run lights the track on its workflow's card, which has only the steps at the top level.
struct TrackLight {
	enum Look { case plain, on, off, ahead }
	let trace: Trace
	let at: FlowLight.State
	// It goes no further, so what it did not reach is faded.
	let over: Bool

	init?(_ run: Run?) {
		guard let run, let trace = run.trace else { return nil }
		self.trace = trace
		at = run.state == "failed" || run.state == "stopped" ? .failed : run.waits != nil ? .waiting : .now
		over = trace.now == nil || at == .failed
	}

	func inside(_ step: FlowStep) -> Bool { [step].every.contains { $0.id == trace.now } }
	func reached(_ steps: [FlowStep]) -> Bool { steps.every.contains { $0.id == trace.now || trace.done[$0.id] != nil } }
	// The step the run is at. One inside a way is shown on that way.
	func here(_ steps: [FlowStep]) -> FlowStep? { steps.first { $0.paths == nil ? inside($0) : $0.id == trace.now } }
	func taken(_ step: FlowStep) -> [Bool] {
		if let lanes = step.lanes { return lanes.map { _ in reached([step]) } }
		return (step.paths ?? []).indices.map { way in trace.ways[step.id].map { way < $0.count && $0[way] > 0 } ?? false }
	}
	func look(_ reached: Bool) -> Look { reached ? .on : over ? .off : .ahead }
}

@MainActor @Observable
final class Workflows {
	// What waits for the person: a workflow the agent proposed, one that can't hear what it waits for, a question a run
	// asked, or a run that stopped halfway.
	struct Need: Identifiable {
		let workflow: Schedule
		let run: Run?
		let at: Double
		var trouble: String?
		var id: String { "\(workflow.id) \(run?.id ?? 0)\(trouble == nil ? "" : " trouble")" }
		var failed: Bool { trouble != nil || run?.state == "failed" }

		// Its card has the name, so these don't say it again.
		@MainActor var title: String {
			if trouble != nil { return "Can’t hear what it waits for" }
			if let run { return failed ? run.title ?? "Stopped halfway" : run.waits ?? "" }
			return workflow.proposal?.remove == true ? "Delete it?" : workflow.settings != nil ? "Change it?" : "Start it?"
		}
		@MainActor var detail: String? {
			if let trouble { return trouble }
			if let run { return failed ? run.reason ?? "A step failed" : run.title }
			return workflow.proposal?.remove == true ? "The agent asks to delete it" : workflow.settings != nil ? "The agent wrote new steps" : "The agent wrote the steps"
		}
		var action: String { trouble != nil ? "Look at it" : run != nil ? failed ? "See why" : "Read and answer" : workflow.proposal?.remove == true ? "Look at it" : "Look at them" }
	}

	// The system's picture of a way with a start and an end, for the sidebar and the marks of its runs.
	nonisolated static let symbol = "point.topleft.down.to.point.bottomright.curvepath"

	// The new one the person is describing: their words, and how often New Workflow asked for the keyboard in its box.
	var idea = ""
	private(set) var wanted = 0
	// The project they chose for it, with nil for none, once they did.
	private var chosen: String??
	private(set) var beginning = false

	// Nil until they were read once.
	private(set) var all: [Schedule]?
	// Why they could not be read, while there is nothing to show.
	private(set) var failed: String?
	// The run each workflow's map shows the way of.
	private(set) var picked: [String: Int] = [:]
	// The runs before the newest that the person asked for, and the workflows whose first run is among them.
	private var before: [String: [Run]] = [:]
	private var whole: Set<String> = []
	private(set) var starting: Set<String> = []
	private var order: [String] = []

	@ObservationIgnored private unowned let app: AppModel
	@ObservationIgnored private var listing = 0
	@ObservationIgnored private var seen: [String] = []
	@ObservationIgnored private var ticks = 0

	init(app: AppModel) { self.app = app }

	func reset() {
		listing += 1
		all = nil
		failed = nil
		picked = [:]
		before = [:]
		whole = []
		idea = ""
		chosen = nil
	}

	func byId(_ id: String?) -> Schedule? { all?.first { $0.id == id } }

	// ---- Reading ----

	func list(alone: Bool = false) async throws -> [Schedule] {
		try await app.both("/workflows", "/workflows?shared=1", alone: alone)
	}

	func load() async {
		listing += 1
		let ticket = listing
		do {
			let list = try await list()
			guard ticket == listing else { return }
			set(list)
		} catch is SignedOut {
		} catch {
			if ticket == listing, all == nil { failed = error.localizedDescription }
		}
	}

	func set(_ workflows: [Schedule]) {
		failed = nil
		if workflows != all { all = workflows }
		app.schedules.known(workflows: true)
		// A run can start before the list of sessions hears of it.
		let sessions = Set(app.sessions.map(\.id))
		if workflows.contains(where: { $0.owner == nil && $0.runs?.first?.session.map { !sessions.contains($0) } == true }) { app.refreshSessionsSoon() }
	}

	// Takes one the Worker answered with, which says nothing of its runs, or takes it out.
	func put(_ id: String, _ workflow: Schedule?) {
		guard let index = all?.firstIndex(where: { $0.id == id }) else {
			if let workflow, workflow.isWorkflow { all?.append(workflow) }
			return
		}
		guard var workflow else { all?.remove(at: index); return }
		let old = all![index]
		workflow.runs = workflow.runs ?? old.runs
		workflow.since = workflow.since ?? old.since
		workflow.total = workflow.total ?? old.total
		workflow.counts = workflow.counts ?? old.counts
		workflow.arrived = workflow.arrived ?? old.arrived
		all![index] = workflow
	}

	func edit(_ id: String, _ change: (inout Schedule) -> Void) {
		if let index = all?.firstIndex(where: { $0.id == id }) { change(&all![index]) }
	}

	// Runs change with every step. What a run's session says of itself tells when to look again, a page that shows a run
	// under way looks often, and something on GitHub can start one at any time.
	func tick() async {
		ticks += 1
		let now = app.sessions.filter { $0.scheduleId != nil }.map { "\($0.id) \($0.running) \($0.unread)" }
		let changed = now != seen
		seen = now
		let going = app.showingWorkflows && all?.contains { $0.runs?.contains { $0.state == "running" && $0.waits == nil } == true } == true
		if changed || going || ticks % 8 == 0, Platform.isActive() { await load() }
	}

	// ---- What a run says ----

	// Whether a run waits for the person, and not for a time.
	func asks(_ workflow: Schedule, _ run: Run) -> Bool {
		guard run.waits != nil, let now = run.trace?.now else { return false }
		return (workflow.settings ?? workflow.proposal?.settings)?.steps?.every.first { $0.id == now }?.kind == "ask"
	}

	func outcome(_ workflow: Schedule, _ run: Run) -> String {
		if run.waits != nil { return asks(workflow, run) ? "Waits for an answer" : "Waiting" }
		switch run.state {
		case "running": return "Running"
		case "done": return run.out ?? "Done"
		default: return run.reason ?? Schedules.stateNames[run.state] ?? run.state
		}
	}

	var needs: [Need] { needs(of: all ?? []) }

	func needs(of workflows: [Schedule]) -> [Need] {
		var needs: [Need] = []
		for workflow in workflows where workflow.owner == nil {
			if let info = workflow.info, app.schedules.status(of: info) == .waiting { needs.append(Need(workflow: workflow, run: nil, at: workflow.proposal?.at ?? 0)) }
			if let trouble = workflow.trouble, workflow.settings?.on == true { needs.append(Need(workflow: workflow, run: nil, at: Date().timeIntervalSince1970 * 1000, trouble: trouble)) }
			for (index, run) in (workflow.runs ?? []).enumerated() {
				if asks(workflow, run) { needs.append(Need(workflow: workflow, run: run, at: run.at)) }
				else if index == 0, run.state == "failed" {
					// Until they looked at it, or for a day when there is nothing left to look at.
					let unread = run.session.map { id in app.sessions.first { $0.id == id }?.unread == true } ?? (run.at > Date().timeIntervalSince1970 * 1000 - 86_400_000)
					if unread { needs.append(Need(workflow: workflow, run: run, at: run.at)) }
				}
			}
		}
		return needs.sorted { $0.at > $1.at }
	}

	// The workflows as their cards stand. What needs the person is first when they come here, and no card moves while they
	// look: a new one goes to the end.
	var cards: [Schedule] {
		(all ?? []).enumerated().sorted { a, b in
			let one = order.firstIndex(of: a.element.id) ?? order.count, other = order.firstIndex(of: b.element.id) ?? order.count
			return one == other ? a.offset < b.offset : one < other
		}.map(\.element)
	}

	func arrange() {
		let ids = (all ?? []).map(\.id), urgent = Set(needs.map(\.workflow.id))
		order = ids.filter(urgent.contains) + ids.filter { !urgent.contains($0) }
	}

	// ---- One workflow ----

	func open(_ id: String, run: Int? = nil) {
		let last = byId(id)?.runs?.first
		// One that is under way shows where it is.
		picked[id] = run ?? (last?.state == "running" ? last?.id : nil)
		Task { await load() }
	}

	func pick(_ run: Int?, of id: String) { picked[id] = run }

	func runs(of workflow: Schedule) -> [Run] {
		let newest = workflow.runs ?? [], ids = Set(newest.map(\.id))
		return newest + (before[workflow.id] ?? []).filter { !ids.contains($0.id) }
	}

	func shownRun(of workflow: Schedule) -> Run? { runs(of: workflow).first { $0.id == picked[workflow.id] } }

	// A run from before the steps changed went another way than the map shows.
	func fits(_ workflow: Schedule, _ run: Run) -> Bool { (run.startedAt ?? run.at) >= workflow.since ?? 0 }

	func hasEarlier(_ workflow: Schedule) -> Bool { (workflow.runs?.count ?? 0) >= 20 && !whole.contains(workflow.id) }

	func loadEarlier(_ workflow: Schedule) async {
		guard let last = runs(of: workflow).last else { return }
		do {
			let page = try await app.api.get("/schedules/\(workflow.id)/runs?before=\(Int(last.at))\(workflow.owner == nil ? "" : "&shared=1")", as: [Run].self)
			before[workflow.id, default: []] += page
			if page.count < 30 { whole.insert(workflow.id) }
		} catch is SignedOut {} catch { app.report(error) }
	}

	// What one arrival said, or nil for one that was refused.
	func payload(_ item: Int, of id: String) async -> String? {
		struct Said: Decodable { let payload: String }
		return try? await app.api.get("/schedules/\(id)/arrived?item=\(item)", as: Said.self).payload
	}

	// Where the service sends events, or what it signs them with.
	func webhook(of id: String, secret: Bool) async -> String? {
		struct Webhook: Decodable { let url: String; let secret: String? }
		do {
			let webhook = try await app.api.get("/schedules/\(id)/webhook", as: Webhook.self)
			return secret ? webhook.secret : webhook.url
		} catch is SignedOut { return nil } catch { app.report(error); return nil }
	}

	// Starts a run now, and shows it on the map.
	func run(_ id: String) async {
		guard let settings = byId(id)?.settings, starting.insert(id).inserted else { return }
		defer { starting.remove(id) }
		guard let plan = app.provider(for: settings.model)?.plan else { return app.report("Its model is no longer available. Ask the agent to change it.") }
		guard app.me?[plan]?.state == "connected" else { app.sheet = .plan(plan); return }
		do { try await app.api.call("POST", "/schedules/\(id)/run") } catch is SignedOut { return } catch { return app.report(error) }
		await load()
		app.refreshSessionsSoon()
		picked[id] = byId(id)?.runs?.first?.id
	}

	// ---- A new one ----

	func describe() {
		wanted += 1
	}

	// Where the new one works: the project the person was in last, until they choose.
	var target: String? {
		get {
			if let chosen, chosen == nil || app.projects.contains(where: { $0.id == chosen && !$0.archived }) { return chosen }
			return app.recentProject
		}
		set { chosen = .some(newValue) }
	}

	// The agent draws what the person described in a session of its own. Their words stay here until they go out.
	func make() async {
		let words = idea.trimmingCharacters(in: .whitespacesAndNewlines), project = target
		guard !words.isEmpty, !beginning else { return }
		beginning = true
		defer { beginning = false }
		let model = app.startingModel(project)
		guard let plan = app.provider(for: model)?.plan else { return app.report("Its model is no longer available. Choose another one in a new session.") }
		guard app.me?[plan]?.state == "connected" else { app.sheet = .plan(plan); return }
		guard await app.hasRepository(for: SessionModel(id: nil, projectId: project, model: model, effort: app.effort, app: app)) else { return }
		idea = ""
		chosen = nil
		app.begin("Make a workflow: \(words)", in: project, model: model, effort: app.effort)
	}

	// Changing a workflow is telling the agent, in a session of its own. It answers whether the words went out.
	func ask(_ id: String, _ text: String) async -> Bool {
		guard let settings = byId(id)?.settings else { return false }
		guard let plan = app.provider(for: settings.model)?.plan else {
			app.report("Its model is no longer available. Ask in a new session instead.")
			return false
		}
		guard app.me?[plan]?.state == "connected" else { app.sheet = .plan(plan); return false }
		app.begin("Change the workflow “\(settings.name)”: \(text)", in: settings.projectId, model: settings.model, effort: settings.effort)
		return true
	}
}

extension Schedule {
	var name: String { (settings ?? proposal?.settings)?.name ?? "" }
	// One that only a person starts has nothing to switch off.
	var startsItself: Bool { settings != nil && settings?.repeat.manual != true && elapsed != true }
}

// ---- A run, as its session shows it ----

// What a workflow's run adds to its conversation, which reads as one line from top to bottom.
enum FlowPart: Equatable {
	// The head of a step: who does it, and what.
	case step(who: String, label: String, text: String)
	// The way it went.
	case way(String)
	case question(FlowQuestion)
	// When it goes on by itself.
	case wait(Double)
	case lanes([FlowLane])
	// It stopped halfway, and can do that step again.
	case again

	static func head(_ event: [String: Any]) -> FlowPart? {
		guard let step = event["step"] as? [String: Any], let text = step["text"] as? String else { return nil }
		let part = step["part"] as? [String: Any]
		let item = part.map { "\($0["item"] as? String ?? ""), \($0["k"] as? Int ?? 0) of \($0["n"] as? Int ?? 0)" }
		return .step(who: step["who"] as? String ?? "agent", label: [step["label"] as? String, item].compactMap { $0 }.joined(separator: " · "), text: text)
	}
}

struct FlowQuestion: Equatable {
	// A way that goes back first asks what should be different.
	struct Way: Equatable, Identifiable { let label: String; let note: Bool; var id: String { label } }
	let request: String
	let ways: [Way]
	var pick: String?
	var note: String?
	// Who answered, when it was someone else.
	var by: String?
	var busy = false
	// The way whose note the person is writing, and the words so far.
	var explaining: String?
	var draft = ""

	init?(_ event: [String: Any]) {
		guard let request = event["request"] as? String, let paths = event["paths"] as? [[String: Any]] else { return nil }
		self.request = request
		ways = paths.compactMap { path in (path["label"] as? String).map { Way(label: $0, note: path["note"] as? Bool == true) } }
	}
}

// What one of the agents of a step found, which its thread tells whole.
struct FlowLane: Equatable, Identifiable {
	let id: String
	let name: String
	let ok: Bool
	let said: String

	init?(_ lane: [String: Any]) {
		guard let thread = lane["thread"] as? String else { return nil }
		id = thread
		name = lane["name"] as? String ?? ""
		ok = lane["ok"] as? Bool == true
		// The first line says enough here.
		let first = (lane["text"] as? String ?? "").split(whereSeparator: \.isNewline).first { !$0.allSatisfy(\.isWhitespace) }
		let plain = (first ?? "").filter { !"*_`#".contains($0) }.trimmingCharacters(in: .whitespaces)
		said = plain.isEmpty ? ok ? "Done" : "Didn’t finish" : plain
	}
}
