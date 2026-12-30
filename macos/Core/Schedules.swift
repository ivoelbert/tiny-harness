// Schedules, as the page's public/schedules.js: the account's schedules, the calendar's place and what each of its
// days holds, one schedule's runs, and what the person answered a schedule the agent proposed. The Worker works out
// when runs happen (src/schedules.ts), so the app only draws what it is told.
import Foundation
import Observation

// A proposal as its card shows it, from a conversation's log or from the list of schedules.
struct ProposalInfo: Equatable {
	let schedule: String
	let proposal: String
	let change: Bool
	// Whether the agent asks to delete the schedule.
	let remove: Bool
	let name: String
	let when: String
	let prompt: String
	// Older conversations recorded neither the model nor the effort.
	let model: String?
	let effort: String?
	let projectId: String?
	// Whether the agent asked for it to be shared with its project.
	let shared: Bool
	// A workflow's steps, what starts it, and which steps are new or different (Workflows.swift).
	var steps: [FlowStep]?
	var starts: Starts?
	var marks: [String: String] = [:]
	var thing: String { steps == nil ? "schedule" : "workflow" }
	@MainActor func meta(in app: AppModel) -> String { app.meta(model, effort) }
}

extension Schedule {
	var info: ProposalInfo? {
		guard let proposal else { return nil }
		let proposed = proposal.settings
		return ProposalInfo(schedule: id, proposal: proposal.id, change: settings != nil, remove: proposal.remove == true, name: proposed.name,
			when: proposed.when, prompt: proposed.prompt, model: proposed.model, effort: proposed.effort,
			projectId: proposed.projectId, shared: proposed.shared == true, steps: proposed.steps, starts: proposed.starts, marks: proposal.marks ?? [:])
	}
}

// Dates and times, written as the Worker writes a schedule's "when": in English, on a 24-hour clock. Days are the
// person's own: a run shows on the day it falls on where they are.
@MainActor
enum Times {
	static let calendar = Calendar.current
	// Where the person is. A schedule they make here keeps its times in this timezone.
	static let zone = TimeZone.current.identifier
	static let weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
	static let dayNames = ["sun": "Sunday", "mon": "Monday", "tue": "Tuesday", "wed": "Wednesday", "thu": "Thursday", "fri": "Friday", "sat": "Saturday"]
	static let hourSteps = [1, 2, 3, 4, 6, 8, 12]
	// Six weeks always, so the grid keeps its height from month to month.
	static let gridDays = 42

	private static func format(_ pattern: String) -> DateFormatter {
		let formatter = DateFormatter()
		formatter.locale = Locale(identifier: "en_GB")
		formatter.dateFormat = pattern
		return formatter
	}
	private static let clockFormat = format("HH:mm")
	private static let dayFormat = format("EEE d MMM")
	private static let dateFormat = format("d MMM")
	private static let weekdayFormat = format("EEE")
	private static let monthFormat = format("MMMM yyyy")
	private static let longFormat = format("EEEE d MMMM")

	static func date(_ ms: Double) -> Date { Date(timeIntervalSince1970: ms / 1000) }
	static func ms(_ date: Date) -> Int { Int((date.timeIntervalSince1970 * 1000).rounded()) }
	static func clock(_ ms: Double) -> String { clockFormat.string(from: date(ms)) }
	static func day(_ date: Date) -> String { dayFormat.string(from: date) }
	static func when(_ ms: Double) -> String { "\(day(date(ms))), \(clock(ms))" }
	// Runs of one schedule share a name, so the list tells them apart by the time today and by the day before that.
	static func brief(_ ms: Double) -> String { calendar.isDateInToday(date(ms)) ? clock(ms) : dateFormat.string(from: date(ms)) }
	static func weekday(_ date: Date) -> String { weekdayFormat.string(from: date).lowercased() }
	static func monthTitle(_ month: Date) -> String { monthFormat.string(from: month).lowercased() }
	static func long(_ date: Date) -> String { longFormat.string(from: date) }

	static func dayStart(_ date: Date) -> Date { calendar.startOfDay(for: date) }
	static func month(of date: Date) -> Date { calendar.date(from: calendar.dateComponents([.year, .month], from: date)) ?? date }
	static func add(_ date: Date, days: Int) -> Date { dayStart(calendar.date(byAdding: .day, value: days, to: date) ?? date) }
	static func add(_ month: Date, months: Int) -> Date { calendar.date(byAdding: .month, value: months, to: month) ?? month }
	// The first day the grid shows: the start of the week the month begins in, where the person is.
	static func gridStart(_ month: Date) -> Date {
		add(month, days: -((calendar.component(.weekday, from: month) - calendar.firstWeekday + 7) % 7))
	}
	// The weekdays in the order a week has them where the person is.
	static var week: [String] { (0 ..< 7).map { weekdays[($0 + calendar.firstWeekday - 1) % 7] } }

	// A timezone as people say it: "Cordoba time" for America/Argentina/Cordoba.
	static func zoneName(_ zone: String) -> String { "\((zone.split(separator: "/").last ?? "").replacingOccurrences(of: "_", with: " ")) time" }
	// Whether a timezone's clock shows another time than the person's own. One place can have two names.
	static func elsewhere(_ zone: String) -> Bool {
		guard zone != Times.zone, let other = TimeZone(identifier: zone) else { return false }
		return other.secondsFromGMT() != TimeZone.current.secondsFromGMT()
	}

	// A time as the person typed it, as HH:MM: "9", "930", "9:30", and "09:30" all read.
	static func time(_ text: String) -> String? {
		let typed = text.trimmingCharacters(in: .whitespaces)
		let parts: [Substring]
		if typed.contains(":") { parts = typed.split(separator: ":", omittingEmptySubsequences: false) }
		else if typed.count <= 2 { parts = [Substring(typed), "00"] }
		else { parts = [typed.dropLast(2), typed.suffix(2)] }
		guard parts.count == 2, parts.allSatisfy({ (1 ... 2).contains($0.count) && $0.allSatisfy { $0.isASCII && $0.isNumber } }),
		      let hour = Int(parts[0]), let minute = Int(parts[1]), hour < 24, minute < 60 else { return nil }
		return String(format: "%02d:%02d", hour, minute)
	}
}

// ---- The account's schedules, and the calendar's place ----

@MainActor @Observable
final class Schedules {
	// Whose schedules show: every project's, the ones without a project, or one project's.
	enum Filter: Hashable { case all, none, project(String) }
	enum Mode: String { case month, list }
	enum Status { case waiting, started, dismissed, gone }
	// Where the calendar's scroll goes next: to a day of the list, or to the top.
	struct Jump: Equatable { let ticket: Int; let day: Date? }
	// A day's runs of one schedule share an entry, which takes the state that most needs a look.
	struct Entry: Identifiable {
		let id: String
		let schedule: String
		let name: String
		let projectId: String?
		var at: Double
		var states: [String] = []
		var state: String { Schedules.states.first { states.contains($0) } ?? "done" }
		// One failure among three runs reads "1 of 3", because "×3" beside a red cross would say that all of them failed.
		var count: String {
			let same = states.count { $0 == state }
			return states.count < 2 ? "" : same < states.count ? "\(same) of \(states.count)" : "×\(states.count)"
		}
	}
	// A workflow's run can wait for the person, or be paused until a time.
	nonisolated static let states = ["waiting", "running", "paused", "failed", "stopped", "planned", "done", "skipped"]
	nonisolated static let stateNames = ["waiting": "Waits for you", "paused": "Waiting", "running": "Running", "failed": "Failed", "stopped": "Stopped", "planned": "Planned", "done": "Done", "skipped": "Skipped"]

	var all: [Schedule] = []
	// The month on show. `wanted` runs ahead of it while a month not seen yet loads, so that month is drawn whole.
	var month = Times.month(of: Date())
	var filter = Filter.all
	var mode = Mode.month
	// What the Worker said about each month already visited.
	var data: [Date: CalendarData] = [:]
	// Whether this month's list shows the days already over.
	var earlier = false
	var jump: Jump?
	// What the person answered each proposal. A proposal that just arrived in a conversation is `fresh`: it waits,
	// though the list of schedules, or of workflows when its value is true, has not heard of it yet.
	var answers: [String: Bool] = [:]
	private(set) var fresh: [String: Bool] = [:]
	// Whether the person wants a proposed schedule shared, once they said so on its card.
	private var sharing: [String: Bool] = [:]
	// The runs of the schedule whose dialog is open, the newest first; nil while they load.
	var runs: [Run]?
	var runsError: String?
	var moreRuns = false
	// Why the calendar could not be read, which it says in place until a later read works. It refreshes by itself, so
	// an alert each time would nag.
	var loadError: String?

	@ObservationIgnored private unowned let app: AppModel
	@ObservationIgnored private var wanted = Times.month(of: Date())
	@ObservationIgnored private var request = 0
	@ObservationIgnored private var listing = 0
	@ObservationIgnored private var runsRequest = 0
	@ObservationIgnored private var jumps = 0
	@ObservationIgnored private var shown: String?
	// The day a "+2 more" asked for, until its month shows.
	@ObservationIgnored private var peeked: Date?

	init(app: AppModel) {
		self.app = app
		mode = Mode(rawValue: app.defaults.string(forKey: "scheduleView") ?? "") ?? .month
	}

	func reset() {
		all = []
		data = [:]
		answers = [:]
		fresh = [:]
		sharing = [:]
		runs = nil
		filter = .all
		month = Times.month(of: Date())
		wanted = month
	}

	// A workflow without a time is only in the list of workflows.
	func byId(_ id: String) -> Schedule? { all.first { $0.id == id } ?? app.workflows.byId(id) }

	func shows(_ settings: ScheduleSettings) -> Bool {
		switch filter {
		case .all: true
		case .none: settings.projectId == nil
		case .project(let id): settings.projectId == id
		}
	}

	// The schedules of the project on show, and those of them the agent proposed that still wait for an answer.
	var mine: [Schedule] { all.filter { ($0.settings ?? $0.proposal?.settings).map(shows) ?? false } }
	// A workflow waits in Workflows.
	var waiting: [Schedule] { mine.filter { !$0.isWorkflow && $0.info.map { status(of: $0) == .waiting } ?? false } }
	var waitingCount: Int { all.filter { $0.proposal != nil && $0.owner == nil && !$0.isWorkflow }.count }

	func next(_ schedule: Schedule) -> String {
		if schedule.elapsed == true { return "Ended" }
		guard let settings = schedule.settings, settings.on else { return "Off" }
		return schedule.next.map { "Next \(Times.when($0))" } ?? "Project archived"
	}

	// What runs next in a project, in one line. The time comes first, so a long name never hides it.
	func nextRun(in project: String) -> String? {
		let runs = all.compactMap { schedule in
			schedule.settings.flatMap { settings in settings.on && settings.projectId == project ? schedule.next.map { ($0, settings.name) } : nil }
		}
		guard let (at, name) = runs.min(by: { $0.0 < $1.0 }) else { return nil }
		return "\(Times.calendar.isDateInToday(Times.date(at)) ? "Today \(Times.clock(at))" : Times.when(at)) · \(name)"
	}

	// ---- Reading ----

	var due: Bool {
		let now = Date().timeIntervalSince1970 * 1000
		return all.contains { $0.owner == nil && ($0.next ?? .infinity) <= now }
	}

	func set(_ schedules: [Schedule]) {
		// The calendar can learn that a run was due before the session list does.
		if due { app.refreshSessionsSoon() }
		if schedules != all { all = schedules }
		known(workflows: false)
	}

	// The list now knows every proposal, so it decides which ones still wait.
	func known(workflows: Bool) {
		if fresh.values.contains(workflows) { fresh = fresh.filter { $0.value != workflows } }
	}

	// The person's own schedules and those shared with them (AppModel.listSessions).
	func list(alone: Bool = false) async throws -> [Schedule] {
		try await app.both("/schedules", "/schedules?shared=1", alone: alone)
	}

	func load() async {
		listing += 1
		let ticket = listing
		guard let schedules = try? await list(), ticket == listing else { return }
		set(schedules)
	}

	// Puts one schedule the Worker answered with into the list, or takes it out when it is gone. The month on show
	// keeps what it shows until the Worker says what changed, so nothing blinks; the other months are read again.
	func put(_ id: String, _ schedule: Schedule?) {
		if (schedule ?? byId(id))?.isWorkflow == true { app.workflows.put(id, schedule) }
		if let index = all.firstIndex(where: { $0.id == id }) {
			if let schedule { all[index] = schedule } else { all.remove(at: index) }
		} else if let schedule, !schedule.isWorkflow || schedule.settings?.repeat.at != nil {
			all.append(schedule)
		}
		data = data.filter { $0.key == month }
		if app.showingSchedules { Task { await refresh() } }
	}

	func open(_ filter: Filter) {
		self.filter = filter
		earlier = false
		wanted = month
		top()
		Task { await refresh() }
	}

	func refresh() async {
		let target = wanted
		let start = Times.gridStart(target)
		request += 1
		let ticket = request
		do {
			let range = "from=\(Times.ms(start))&to=\(Times.ms(Times.add(start, days: Times.gridDays)))"
			async let schedules = list()
			async let mine = app.api.get("/schedules/calendar?\(range)", as: CalendarData.self)
			async let shared = app.api.get("/schedules/calendar?shared=1&\(range)", as: CalendarData.self)
			let (list, own, theirs) = try await (schedules, mine, shared)
			let answer = CalendarData(runs: own.runs + theirs.runs, planned: own.planned.merging(theirs.planned) { mine, _ in mine })
			guard ticket == request else { return }
			loadError = nil
			if data[target] != answer { data[target] = answer }
			set(list)
			if wanted == target { turn(to: target) }
		} catch is SignedOut {
		} catch {
			if ticket == request, app.showingSchedules { loadError = error.localizedDescription }
		}
	}

	private func turn(to target: Date) {
		guard month != target else { return }
		month = target
		// Every month's grid is the same height, so it keeps its place. A list is a different list, which starts at
		// its top, or at the day the person asked to see.
		if mode == .list { go(peeked.flatMap { Times.month(of: $0) == target ? $0 : nil }) }
		peeked = nil
	}

	// Another month. One already seen shows at once. One not seen yet is drawn when the Worker has answered, whole,
	// or empty if that takes long enough to notice.
	func show(_ target: Date) {
		wanted = target
		earlier = false
		if data[target] != nil { turn(to: target) }
		else {
			Task {
				try? await Task.sleep(for: .milliseconds(400))
				if wanted == target { turn(to: target) }
			}
		}
		Task { await refresh() }
	}

	func step(_ months: Int) { show(Times.add(wanted, months: months)) }
	func today() { show(Times.month(of: Date())) }

	// `remember` is false for a look at one full day, which is not a choice of view.
	func choose(_ mode: Mode, remember: Bool = true) {
		self.mode = mode
		if remember { app.defaults.set(mode.rawValue, forKey: "scheduleView") }
	}

	func pick(_ mode: Mode) {
		earlier = false
		choose(mode)
		top()
	}

	// The whole of one day, from its "+2 more": the list, opened at that day.
	func peek(_ day: Date) {
		choose(.list, remember: false)
		peeked = day
		show(Times.month(of: day))
		earlier = true
		go(day)
	}

	func top() { go(nil) }

	private func go(_ day: Date?) {
		jumps += 1
		jump = Jump(ticket: jumps, day: day)
	}

	// What each day shows, in the order its runs are due.
	func entries() -> [Date: [Entry]] {
		guard let span = data[month] else { return [:] }
		var days: [Date: [String: Entry]] = [:]
		func add(_ id: String, _ at: Double, _ state: String) {
			// A schedule switched off a moment ago has no runs to come, whatever the Worker last listed.
			guard let settings = byId(id)?.settings, shows(settings), state != "planned" || settings.on else { return }
			let day = Times.dayStart(Times.date(at))
			var entry = days[day]?[id] ?? Entry(id: "\(id) \(Times.ms(day))", schedule: id, name: settings.name, projectId: settings.projectId, at: at)
			entry.at = min(entry.at, at)
			entry.states.append(state)
			days[day, default: [:]][id] = entry
		}
		for run in span.runs { add(run.schedule, run.at, run.waits == nil ? run.state : byId(run.schedule).map { app.workflows.asks($0, run) } == true ? "waiting" : "paused") }
		for (id, times) in span.planned { for at in times { add(id, at, "planned") } }
		return days.mapValues { $0.values.sorted { ($0.at, $0.name) < ($1.at, $1.name) } }
	}

	var running: Bool { data[month]?.runs.contains { $0.state == "running" && $0.waits == nil } ?? false }

	// ---- What the agent proposed ----

	func status(of info: ProposalInfo) -> Status {
		if let started = answers[info.proposal] { return started ? .started : .dismissed }
		if fresh[info.proposal] != nil || byId(info.schedule)?.proposal?.id == info.proposal { return .waiting }
		return .gone
	}

	// A proposal in a conversation's log. `live` is set for one that arrived while the person watched.
	func proposed(_ info: ProposalInfo, live: Bool) {
		guard live else { return }
		fresh[info.proposal] = info.steps != nil
		Task { await loadAll() }
	}

	private func loadAll() async {
		async let workflows: Void = app.workflows.load()
		await load()
		await workflows
	}

	// The conversation's log says what the person answered, on this Mac or elsewhere.
	func settle(_ proposal: String, started: Bool, live: Bool) {
		guard answers[proposal] != started else { return }
		answers[proposal] = started
		if live { Task { await loadAll() } }
	}

	// A schedule is private unless the agent was asked to share it. The card says which, and one click changes it.
	func shares(_ info: ProposalInfo) -> Bool { sharing[info.proposal] ?? info.shared }
	func share(_ info: ProposalInfo, _ shared: Bool) { sharing[info.proposal] = shared }

	// The answer shows at once, and is taken back if the Worker refuses it.
	func answer(_ info: ProposalInfo, start: Bool) async {
		struct Answer: Decodable { let schedule: Schedule? }
		if start, info.remove { guard await confirmsDeletion(info.schedule) else { return } }
		answers[info.proposal] = start
		var body: [String: Any] = ["proposal": info.proposal]
		if start, info.remove { body["remove"] = true }
		else if start, let shared = sharing[info.proposal] { body["shared"] = shared }
		do {
			let data = try await app.api.call("POST", "/schedules/\(info.schedule)/\(start ? "start" : "dismiss")", body)
			put(info.schedule, try JSONDecoder().decode(Answer.self, from: data).schedule)
			// Its runs went with it, except the session that asked and the ones the person kept.
			if start, info.remove { app.refreshSessionsSoon() }
		} catch is SignedOut {
		} catch {
			answers[info.proposal] = nil
			app.report(error)
			await loadAll()
		}
	}

	// ---- Changing a schedule ----

	// POST /api/schedules creates a schedule and PUT /api/schedules/<id> replaces its settings.
	func save(_ id: String?, _ body: [String: Any]) async throws -> Schedule {
		let saved = try JSONDecoder().decode(Schedule.self, from: try await app.api.call(id == nil ? "POST" : "PUT", id.map { "/schedules/\($0)" } ?? "/schedules", body))
		put(saved.id, saved)
		return saved
	}

	// A workflow with a time is in both lists.
	private func edit(_ id: String, _ change: (inout Schedule) -> Void) {
		if let index = all.firstIndex(where: { $0.id == id }) { change(&all[index]) }
		app.workflows.edit(id, change)
	}

	// Switches a schedule on or off. The switch moves at once, and moves back if the Worker refuses.
	func setOn(_ id: String, _ on: Bool) async {
		guard let before = byId(id), var settings = before.settings else { return }
		settings.on = on
		edit(id) {
			$0.settings = settings
			if !on { $0.next = nil }
		}
		do { _ = try await save(id, settings.json) } catch is SignedOut {} catch {
			put(id, before)
			app.report(error)
		}
	}

	// Shows a schedule and its later runs to the project's people, or keeps them private.
	func setShared(_ id: String, _ shared: Bool) async {
		guard let before = byId(id), before.settings != nil else { return }
		edit(id) { $0.settings?.shared = shared }
		do {
			put(id, try JSONDecoder().decode(Schedule.self, from: try await app.api.call("PATCH", "/schedules/\(id)", ["shared": shared])))
		} catch is SignedOut {} catch {
			put(id, before)
			app.report(error)
		}
	}

	func run(_ id: String) async {
		do { try await app.api.call("POST", "/schedules/\(id)/run") } catch is SignedOut { return } catch { app.report(error) }
		app.refreshSessionsSoon()
		if app.showingSchedules { await refresh() }
		if shown == id { await loadRuns() }
	}

	private func confirmsDeletion(_ id: String) async -> Bool {
		let thing = byId(id)?.isWorkflow == true ? "workflow" : "schedule"
		return await Platform.confirm(Question(
			title: "Delete “\(byId(id)?.settings?.name ?? "this \(thing)")”?",
			message: "It stops running, and its runs are deleted with their sessions. Sessions you wrote in are kept. This cannot be undone.",
			confirm: "Delete \(thing.capitalized)"
		))
	}

	func delete(_ id: String) async {
		guard await confirmsDeletion(id) else { return }
		do { try await app.api.call("DELETE", "/schedules/\(id)") } catch { return app.report(error) }
		if app.sheet == .schedule(id) { app.sheet = nil }
		let runs = Set(app.sessions.filter { $0.run && $0.scheduleId == id }.map(\.id))
		app.forget(Set(app.sessions.filter { runs.contains($0.parentId ?? $0.id) }.map(\.id)))
		app.left(workflow: id)
		put(id, nil)
	}

	// ---- One schedule's runs ----

	func openRuns(_ id: String) async {
		shown = id
		runs = nil
		runsError = nil
		moreRuns = false
		await loadRuns()
	}

	func closeRuns(_ id: String) {
		if shown == id { shown = nil }
	}

	// Reads the newest runs, or with `before` the 30 that came before that time. The newest are read again while a
	// run is going, and keep the earlier ones already on show under them.
	func loadRuns(before: Double? = nil) async {
		guard let id = shown else { return }
		runsRequest += 1
		let ticket = runsRequest
		do {
			let query = [before.map { "before=\(Int($0))" }, byId(id)?.owner == nil ? nil : "shared=1"].compactMap { $0 }.joined(separator: "&")
			let page = try await app.api.get("/schedules/\(id)/runs\(query.isEmpty ? "" : "?\(query)")", as: [Run].self)
			guard ticket == runsRequest, shown == id else { return }
			let ids = Set(page.map(\.id))
			let kept = (runs ?? []).filter { !ids.contains($0.id) }
			if before != nil { runs = kept + page } else { runs = page + kept.filter { old in page.last.map { old.at <= $0.at } ?? false } }
			if before != nil || kept.isEmpty { moreRuns = page.count == 30 }
			runsError = nil
		} catch is SignedOut {
		} catch {
			if ticket == runsRequest, shown == id, runs == nil { runsError = error.localizedDescription }
		}
	}
}

// The form that makes or changes a schedule: what the person entered, and what the Worker takes of it.
@MainActor
struct ScheduleForm {
	enum Kind: Hashable { case once, days, hours, month }

	var name: String
	var prompt: String {
		didSet {
			if oldValue.isEmpty != prompt.isEmpty { draftModel = prompt.isEmpty ? nil : app.startingModel(projectId) }
		}
	}
	// An empty id is no project.
	var projectId: String {
		didSet {
			if !prompt.isEmpty { draftModel = app.startingModel(projectId) }
			// Sharing was chosen for one project's people, never for another's.
			if projectId != oldValue { shared = saved?.shared == true && projectId == saved?.projectId }
		}
	}
	var shared: Bool
	// The project whose people it can be shared with, when it has any.
	var team: Project? { app.projects.first { $0.id == projectId && $0.isTeam } }
	private let saved: ScheduleSettings?
	var kind: Kind
	var days: Set<String>
	var hours: Int
	var monthDay: String
	var date: Date
	private let dateFormat: DateFormatter
	var at: String
	// A new schedule follows the project picker until the person picks a model. An existing one keeps its choice.
	private let app: AppModel
	private var chosenModel: String?
	// A background connection refresh must not move an unsaved prompt to another plan.
	private var draftModel: String?
	private var chosenEffort: String
	var model: String {
		get { chosenModel ?? draftModel ?? app.startingModel(projectId) }
		set { chosenModel = newValue }
	}
	var effort: String {
		get { app.adjustedEffort(chosenEffort, for: model) }
		set { chosenEffort = newValue }
	}
	// A schedule keeps the timezone it was made in, and whether it is on.
	let timezone: String
	let on: Bool

	init(app: AppModel, schedule: Schedule? = nil, project: String? = nil) {
		self.app = app
		let settings = schedule?.settings
		let rule = settings?.repeat
		saved = settings
		shared = settings?.shared == true
		name = settings?.name ?? ""
		prompt = settings?.prompt ?? ""
		projectId = (settings == nil ? project : settings?.projectId) ?? ""
		let zone = TimeZone(identifier: settings?.timezone ?? Times.zone) ?? .current
		let formatter = DateFormatter()
		formatter.locale = Locale(identifier: "en_US_POSIX")
		formatter.timeZone = zone
		formatter.dateFormat = "yyyy-MM-dd"
		dateFormat = formatter
		var calendar = Calendar(identifier: .gregorian)
		calendar.timeZone = zone
		date = rule?.date.flatMap(formatter.date(from:)) ?? calendar.date(byAdding: .day, value: 1, to: Date())!
		kind = rule?.date != nil ? .once : rule?.hours != nil ? .hours : rule?.monthDay != nil ? .month : .days
		days = Set(rule?.days ?? ["mon", "tue", "wed", "thu", "fri"])
		hours = rule?.hours ?? 6
		monthDay = String(rule?.monthDay ?? 1)
		at = rule?.at ?? "09:00"
		chosenModel = settings?.model
		chosenEffort = settings?.effort ?? app.effort
		timezone = settings?.timezone ?? Times.zone
		on = schedule?.elapsed == true || (settings?.on ?? true)
	}

	// What POST and PUT /api/schedules take. It throws what is wrong, in words for the person.
	func body() throws -> [String: Any] {
		let named = name.trimmingCharacters(in: .whitespacesAndNewlines)
		if named.isEmpty { throw APIError(message: "Give the schedule a name.") }
		if prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { throw APIError(message: "Write what each run should do.") }
		guard app.provider(for: model)?.efforts.contains(effort) == true else { throw APIError(message: "Choose an available model for this schedule.") }
		guard let time = Times.time(at) else { throw APIError(message: "Enter the time on a 24-hour clock, such as 09:00.") }
		let rule: Repeat
		switch kind {
		case .once:
			rule = Repeat(date: dateFormat.string(from: date), at: time)
		case .days:
			if days.isEmpty { throw APIError(message: "Choose at least one day.") }
			rule = Repeat(days: Times.weekdays.filter(days.contains), at: time)
		case .hours:
			rule = Repeat(hours: hours, at: time)
		case .month:
			guard let day = Int(monthDay.trimmingCharacters(in: .whitespaces)), (1 ... 31).contains(day) else { throw APIError(message: "Enter a day of the month from 1 to 31.") }
			rule = Repeat(monthDay: day, at: time)
		}
		return [
			"name": String(named.prefix(64)), "prompt": String(prompt.prefix(20_000)), "repeat": rule.json, "timezone": timezone,
			"projectId": projectId.isEmpty ? NSNull() as Any : projectId as Any, "model": model, "effort": effort, "on": on,
			"shared": shared && team != nil,
		]
	}
}
