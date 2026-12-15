// Schedules, as the page's public/schedules.js: the calendar of what ran and what will, the list of schedules under
// it, one schedule's dialog with its runs, the form that makes or changes one, and the card that asks the person about
// a schedule the agent proposed. The Worker works out when runs happen (src/schedules.ts), so the app only draws what
// it is told. docs/design.md, "The calendar", has the rules: runs are black squares, schedules are told apart by
// name, and the one red action is starting what the agent proposed.
import AppKit
import SwiftUI

// A proposal as its card shows it, from a conversation's log or from the list of schedules.
struct ProposalInfo: Equatable {
	let schedule: String
	let proposal: String
	let change: Bool
	let name: String
	let when: String
	let prompt: String
}

extension Schedule {
	var info: ProposalInfo? {
		proposal.map { ProposalInfo(schedule: id, proposal: $0.id, change: settings != nil, name: $0.settings.name, when: $0.settings.when, prompt: $0.settings.prompt) }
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
	private static let weekdayFormat = format("EEE")
	private static let monthFormat = format("MMMM yyyy")
	private static let longFormat = format("EEEE d MMMM")

	static func date(_ ms: Double) -> Date { Date(timeIntervalSince1970: ms / 1000) }
	static func ms(_ date: Date) -> Int { Int((date.timeIntervalSince1970 * 1000).rounded()) }
	static func clock(_ ms: Double) -> String { clockFormat.string(from: date(ms)) }
	static func day(_ date: Date) -> String { dayFormat.string(from: date) }
	static func when(_ ms: Double) -> String { "\(day(date(ms))), \(clock(ms))" }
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
	enum Filter: Equatable { case all, none, project(String) }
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
	}
	nonisolated static let states = ["running", "failed", "stopped", "planned", "done", "skipped"]
	nonisolated static let stateNames = ["running": "Running", "failed": "Failed", "stopped": "Stopped", "planned": "Planned", "done": "Done", "skipped": "Skipped"]

	var all: [Schedule] = []
	// The month on show. `wanted` runs ahead of it while a month not seen yet loads, so that month is drawn whole.
	var month = Times.month(of: Date())
	var filter = Filter.all
	var mode = Mode(rawValue: UserDefaults.standard.string(forKey: "scheduleView") ?? "") ?? .month
	// What the Worker said about each month already visited.
	var data: [Date: CalendarData] = [:]
	// Whether this month's list shows the days already over.
	var earlier = false
	var jump: Jump?
	// What the person answered each proposal. A proposal that just arrived in a conversation is `fresh`: it waits,
	// though the list of schedules has not heard of it yet.
	var answers: [String: Bool] = [:]
	var fresh: Set<String> = []
	// The runs of the schedule whose dialog is open, the newest first; nil while they load.
	var runs: [Run]?
	var runsError: String?
	var moreRuns = false

	@ObservationIgnored private unowned let app: AppModel
	@ObservationIgnored private var wanted = Times.month(of: Date())
	@ObservationIgnored private var request = 0
	@ObservationIgnored private var listing = 0
	@ObservationIgnored private var runsRequest = 0
	@ObservationIgnored private var jumps = 0
	@ObservationIgnored private var shown: String?
	// The day a "+2 more" asked for, until its month shows.
	@ObservationIgnored private var peeked: Date?

	init(app: AppModel) { self.app = app }

	func reset() {
		all = []
		data = [:]
		answers = [:]
		fresh = []
		runs = nil
		filter = .all
		month = Times.month(of: Date())
		wanted = month
	}

	func byId(_ id: String) -> Schedule? { all.first { $0.id == id } }

	func shows(_ settings: ScheduleSettings) -> Bool {
		switch filter {
		case .all: true
		case .none: settings.projectId == nil
		case .project(let id): settings.projectId == id
		}
	}

	// The schedules of the project on show, and those of them the agent proposed that still wait for an answer.
	var mine: [Schedule] { all.filter { ($0.settings ?? $0.proposal?.settings).map(shows) ?? false } }
	var waiting: [Schedule] { mine.filter { $0.info.map { status(of: $0) == .waiting } ?? false } }
	var waitingCount: Int { all.filter { $0.proposal != nil }.count }

	func next(_ schedule: Schedule) -> String {
		guard let settings = schedule.settings, settings.on else { return "Off" }
		return schedule.next.map { "Next \(Times.when($0))" } ?? "Project archived"
	}

	// ---- Reading ----

	func set(_ schedules: [Schedule]) {
		if schedules != all { all = schedules }
		// The list now knows every proposal, so it decides which ones still wait.
		if !fresh.isEmpty { fresh = [] }
	}

	func load() async {
		#if DEBUG
		if Fixture.active { return }
		#endif
		listing += 1
		let ticket = listing
		guard let schedules = try? await app.api.get("/schedules", as: [Schedule].self), ticket == listing else { return }
		set(schedules)
	}

	// Puts one schedule the Worker answered with into the list, or takes it out when it is gone. The month on show
	// keeps what it shows until the Worker says what changed, so nothing blinks; the other months are read again.
	func put(_ id: String, _ schedule: Schedule?) {
		if let index = all.firstIndex(where: { $0.id == id }) {
			if let schedule { all[index] = schedule } else { all.remove(at: index) }
		} else if let schedule {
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
		#if DEBUG
		if Fixture.active {
			data[target] = Fixture.calendar
			return turn(to: target)
		}
		#endif
		let start = Times.gridStart(target)
		request += 1
		let ticket = request
		do {
			async let schedules = app.api.get("/schedules", as: [Schedule].self)
			async let span = app.api.get("/schedules/calendar?from=\(Times.ms(start))&to=\(Times.ms(Times.add(start, days: Times.gridDays)))", as: CalendarData.self)
			let (list, answer) = try await (schedules, span)
			guard ticket == request else { return }
			if data[target] != answer { data[target] = answer }
			set(list)
			if wanted == target { turn(to: target) }
		} catch is SignedOut {
		} catch {
			if ticket == request, app.showingSchedules { app.toast(error.localizedDescription, failed: true) }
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
		if remember { UserDefaults.standard.set(mode.rawValue, forKey: "scheduleView") }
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
		for run in span.runs { add(run.schedule, run.at, run.state) }
		for (id, times) in span.planned { for at in times { add(id, at, "planned") } }
		return days.mapValues { $0.values.sorted { ($0.at, $0.name) < ($1.at, $1.name) } }
	}

	var running: Bool { data[month]?.runs.contains { $0.state == "running" } ?? false }

	// ---- What the agent proposed ----

	func status(of info: ProposalInfo) -> Status {
		if let started = answers[info.proposal] { return started ? .started : .dismissed }
		if fresh.contains(info.proposal) || byId(info.schedule)?.proposal?.id == info.proposal { return .waiting }
		return .gone
	}

	// A proposal in a conversation's log. `live` is set for one that arrived while the person watched.
	func proposed(_ proposal: String, live: Bool) {
		guard live else { return }
		fresh.insert(proposal)
		Task { await load() }
	}

	// The conversation's log says what the person answered, on this Mac or elsewhere.
	func settle(_ proposal: String, started: Bool, live: Bool) {
		guard answers[proposal] != started else { return }
		answers[proposal] = started
		if live { Task { await load() } }
	}

	// The answer shows at once, and is taken back if the Worker refuses it.
	func answer(_ info: ProposalInfo, start: Bool) async {
		struct Answer: Decodable { let schedule: Schedule? }
		answers[info.proposal] = start
		do {
			let data = try await app.api.call("POST", "/schedules/\(info.schedule)/\(start ? "start" : "dismiss")", ["proposal": info.proposal])
			put(info.schedule, try JSONDecoder().decode(Answer.self, from: data).schedule)
		} catch is SignedOut {
		} catch {
			answers[info.proposal] = nil
			app.toast(error.localizedDescription, failed: true)
			await load()
		}
	}

	// ---- Changing a schedule ----

	// POST /api/schedules creates a schedule and PUT /api/schedules/<id> replaces its settings.
	func save(_ id: String?, _ body: [String: Any]) async throws -> Schedule {
		let saved = try JSONDecoder().decode(Schedule.self, from: try await app.api.call(id == nil ? "POST" : "PUT", id.map { "/schedules/\($0)" } ?? "/schedules", body))
		put(saved.id, saved)
		return saved
	}

	// Switches a schedule on or off. The switch moves at once, and moves back if the Worker refuses.
	func setOn(_ id: String, _ on: Bool) async {
		guard let index = all.firstIndex(where: { $0.id == id }), var settings = all[index].settings else { return }
		let before = all[index]
		settings.on = on
		all[index].settings = settings
		if !on { all[index].next = nil }
		do { _ = try await save(id, settings.json) } catch is SignedOut {} catch {
			put(id, before)
			app.toast(error.localizedDescription, failed: true)
		}
	}

	func run(_ id: String) async {
		do {
			try await app.api.call("POST", "/schedules/\(id)/run")
			app.toast("Run started")
		} catch is SignedOut {
			return
		} catch {
			app.toast(error.localizedDescription, failed: true)
		}
		if app.showingSchedules { await refresh() }
		if shown == id { await loadRuns() }
	}

	func delete(_ id: String) async {
		let alert = NSAlert()
		alert.messageText = "Delete this schedule?"
		alert.informativeText = "It stops running, and its runs are deleted with their sessions. Sessions you wrote in are kept. This cannot be undone."
		alert.addButton(withTitle: "Delete Schedule").hasDestructiveAction = true
		alert.addButton(withTitle: "Cancel")
		guard alert.runModal() == .alertFirstButtonReturn else { return }
		do { try await app.api.call("DELETE", "/schedules/\(id)") } catch { return app.toast(error.localizedDescription, failed: true) }
		app.dialog = nil
		app.sessions.removeAll { $0.run && $0.scheduleId == id }
		put(id, nil)
		app.toast("Schedule deleted")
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
		#if DEBUG
		if Fixture.active {
			runs = Fixture.runs.filter { $0.schedule == id }
			return
		}
		#endif
		runsRequest += 1
		let ticket = runsRequest
		do {
			let page = try await app.api.get("/schedules/\(id)/runs\(before.map { "?before=\(Int($0))" } ?? "")", as: [Run].self)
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

// ---- The calendar, in place of the open session ----

struct CalendarColumn: View {
	@Environment(AppModel.self) private var app
	// The room the month has, which decides what a day can hold.
	@State private var width: CGFloat = 852
	@State private var filtering = false

	var body: some View {
		let schedules = app.schedules!
		// A month grid cannot hold names in narrow columns, so there the calendar is always the list.
		let narrow = width < 644
		let mode = narrow ? Schedules.Mode.list : schedules.mode
		let entries = schedules.entries()
		let waiting = schedules.waiting
		VStack(spacing: 0) {
			HStack {
				Text("schedules").font(.jost(16.5, 600)).tracking(-0.25)
				Spacer(minLength: 0)
			}
			.padding(.leading, 28).padding(.trailing, 12)
			.frame(height: 54)
			.titleStrip()
			.background(Th.bg)
			.overlay(alignment: .bottom) { Rectangle().fill(Th.line).frame(height: 1) }

			// The bar stays in view, so the month can be changed from anywhere in it.
			bar(schedules, narrow: narrow, mode: mode)
				.frame(maxWidth: 1280)
				.padding(.horizontal, 28).padding(.top, 20).padding(.bottom, 16)
				.frame(maxWidth: .infinity)

			ScrollViewReader { scroller in
				ScrollView {
					VStack(alignment: .leading, spacing: 0) {
						Color.clear.frame(height: 0).id("top")
						if schedules.data[schedules.month] != nil && schedules.all.isEmpty {
							Text("Nothing is scheduled yet. Ask the agent in any session, such as “every weekday at 9, close issues older than two months”, or make a schedule here.")
								.font(.jost(14)).lineSpacing(3).foregroundStyle(Th.ink2)
								.frame(maxWidth: 520, alignment: .leading)
								.fixedSize(horizontal: false, vertical: true)
								.padding(.bottom, 16)
						}
						if !waiting.isEmpty {
							ListLabel(text: "Waiting for you", first: true)
							ForEach(waiting) { schedule in
								if let info = schedule.info { ProposalCard(info: info, place: narrow ? .list : .calendar).padding(.bottom, 10) }
							}
							Color.clear.frame(height: 10)
						}
						if mode == .month { MonthGrid(entries: entries, width: width) } else { Agenda(entries: entries) }
						ScheduleList()
					}
					.frame(maxWidth: 1280, alignment: .leading)
					.padding(.horizontal, 28).padding(.bottom, 40)
					// The room the window gives, whatever the month drawn for the last width still takes.
					.frame(minWidth: 0, maxWidth: .infinity)
					.onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = max(0, min($0 - 56, 1280)) }
				}
				.onChange(of: schedules.jump) { _, jump in
					guard let jump else { return }
					// The list lays out over a pass or two, so the jump repeats once it has settled.
					go(jump, scroller)
					Task {
						try? await Task.sleep(for: .milliseconds(50))
						if schedules.jump == jump { go(jump, scroller) }
					}
				}
			}
		}
		.background(Th.bg)
		// While the calendar is open it keeps up: often while a run is going, otherwise every half minute.
		.task {
			var ticks = 0
			while !Task.isCancelled {
				try? await Task.sleep(for: .seconds(5))
				ticks += 1
				guard NSApp.isActive, app.dialog != .scheduleEditor else { continue }
				if schedules.running || ticks % 6 == 0 { await schedules.refresh() }
			}
		}
	}

	private func go(_ jump: Schedules.Jump, _ scroller: ScrollViewProxy) {
		let day = jump.day.flatMap { day in app.schedules.entries().keys.sorted().first { $0 >= day } }
		if let day { scroller.scrollTo(day, anchor: .top) } else { scroller.scrollTo("top", anchor: .top) }
	}

	// The bar takes two lines where one does not fit, as the page's does on a phone. In a narrow window the list is
	// the only view, so the choice between month and list is left out.
	private func bar(_ schedules: Schedules, narrow: Bool, mode: Schedules.Mode) -> some View {
		ViewThatFits(in: .horizontal) {
			HStack(spacing: 4) {
				turns(schedules)
				Spacer(minLength: 8)
				filterChip(schedules, .trailing)
				if !narrow { modes(schedules, mode).padding(.horizontal, 8) }
				newButton
			}
			VStack(spacing: 8) {
				HStack(spacing: 4) {
					turns(schedules)
					Spacer(minLength: 8)
					if !narrow { modes(schedules, mode) }
				}
				HStack(spacing: 4) {
					filterChip(schedules, .leading).padding(.leading, -8)
					Spacer(minLength: 8)
					newButton
				}
			}
		}
	}

	private func modes(_ schedules: Schedules, _ mode: Schedules.Mode) -> some View {
		Segmented(options: [(Schedules.Mode.month, "Month"), (Schedules.Mode.list, "List")], selection: mode) { schedules.pick($0) }
	}

	@ViewBuilder private func turns(_ schedules: Schedules) -> some View {
		IconButton(icon: "chevron-left", hint: "Previous month") { schedules.step(-1) }
		Chip(title: "Today") { schedules.today() }
		IconButton(icon: "chevron-right", hint: "Next month") { schedules.step(1) }
		Text(Times.monthTitle(schedules.month)).font(.jost(26, 700)).tracking(-0.91).lineLimit(1).fixedSize()
			.padding(.leading, 10)
			.accessibilityAddTraits(.isHeader)
	}

	// A long project name is cut short. The chip keeps to the side its neighbor is on.
	private func filterChip(_ schedules: Schedules, _ side: Alignment) -> some View {
		Chip(title: filterName(schedules.filter), icon: "folder", trailing: "chevron-down") { filtering.toggle() }
			.popover(isPresented: $filtering, arrowEdge: .bottom) {
				FilterMenu { filtering = false }.environment(app).popoverPaper()
			}
			.help("Show the schedules of one project")
			.frame(maxWidth: 220, alignment: side)
	}

	private var newButton: some View {
		PlainButton(title: "New schedule", icon: "plus") { app.dialog = .scheduleEditor }.fixedSize()
	}

	private func filterName(_ filter: Schedules.Filter) -> String {
		switch filter {
		case .all: "All projects"
		case .none: "No project"
		case .project(let id): app.projectName(id) ?? "Project"
		}
	}
}

// Which project's schedules show. Archived projects are offered only while they still have schedules.
private struct FilterMenu: View {
	@Environment(AppModel.self) private var app
	let close: () -> Void

	var body: some View {
		let schedules = app.schedules!
		let used = Set(schedules.all.compactMap { ($0.settings ?? $0.proposal?.settings)?.projectId })
		let projects = app.projects.filter { !$0.archived || used.contains($0.id) }
		let choices: [(filter: Schedules.Filter, name: String)] = [(.all, "All projects")] + projects.map { (.project($0.id), $0.name) } + [(.none, "No project")]
		VStack(alignment: .leading, spacing: 0) {
			MenuLabel(text: "Show schedules of")
			ScrollView {
				VStack(alignment: .leading, spacing: 0) {
					ForEach(choices.indices, id: \.self) { index in
						let chosen = choices[index].filter == schedules.filter
						PaperRow {
							schedules.filter = choices[index].filter
							close()
						} label: { hover in
							Text(choices[index].name).font(.jost(14, chosen ? 600 : 400)).lineLimit(1).truncationMode(.tail)
							Spacer(minLength: 8)
							// The chosen option is marked by the person's blue circle.
							Circle().fill(hover ? Th.bg : Th.blueMark).frame(width: 10, height: 10).opacity(chosen ? 1 : 0)
						}
						.accessibilityAddTraits(chosen ? .isSelected : [])
					}
				}
			}
			.frame(maxHeight: 340)
			.fixedSize(horizontal: false, vertical: true)
		}
	}
}

private struct IconButton: View {
	let icon: String
	let hint: String
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			Icon(name: icon).foregroundStyle(hover ? Th.ink : Th.ink2).frame(width: 32, height: 32)
				.background(hover ? Th.fill : .clear)
				.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.help(hint)
		.accessibilityLabel(hint)
	}
}

// How a run went, as a small square: an outline until it happens, solid once it did, red when it failed or was
// stopped, and a dash when it was skipped. A run going now is the agent's changing shape, on every mark's one clock.
struct RunMark: View {
	let state: String

	var body: some View {
		Group {
			switch state {
			case "running": Morph(size: 10)
			case "planned": Rectangle().strokeBorder(Th.ink, lineWidth: 1.5).frame(width: 8, height: 8)
			case "failed", "stopped": Rectangle().fill(Th.red).frame(width: 8, height: 8)
			case "skipped": Rectangle().fill(Th.ink3).frame(width: 8, height: 2)
			default: Rectangle().fill(Th.ink).frame(width: 8, height: 8)
			}
		}
		.frame(width: 10, height: 10)
		.accessibilityHidden(true)
	}
}

// ---- The month ----

private struct MonthGrid: View {
	@Environment(AppModel.self) private var app
	let entries: [Date: [Schedules.Entry]]
	let width: CGFloat

	var body: some View {
		let month = app.schedules.month
		let start = Times.gridStart(month)
		let today = Times.dayStart(Date())
		let cell = max(0, width / 7)
		VStack(alignment: .leading, spacing: 0) {
			HStack(spacing: 0) {
				ForEach(0 ..< 7, id: \.self) { index in
					Text(Times.weekday(Times.add(start, days: index))).font(.jost(12.5, 600))
						.padding(.horizontal, 8).padding(.bottom, 6)
						.frame(width: cell, alignment: .leading)
				}
			}
			VStack(spacing: 0) {
				ForEach(0 ..< Times.gridDays / 7, id: \.self) { week in
					HStack(spacing: 0) {
						ForEach(0 ..< 7, id: \.self) { index in
							let date = Times.add(start, days: week * 7 + index)
							// In narrow columns a run's name matters more than its time, which its place in the day's order still tells.
							DayCell(date: date, entries: entries[date] ?? [], out: Times.month(of: date) != month, today: date == today, timed: width > 1040)
								.frame(width: cell, height: 104, alignment: .topLeading)
								.overlay(alignment: .trailing) { Th.line.frame(width: 1) }
								.overlay(alignment: .bottom) { Th.line.frame(height: 1) }
						}
					}
				}
			}
			.overlay(alignment: .top) { Th.line.frame(height: 1) }
			.overlay(alignment: .leading) { Th.line.frame(width: 1) }
		}
	}
}

private struct DayCell: View {
	@Environment(AppModel.self) private var app
	let date: Date
	let entries: [Schedules.Entry]
	let out: Bool
	let today: Bool
	let timed: Bool

	var body: some View {
		// Three rows: three entries, or two and the count of the rest.
		let room = entries.count > 3 ? 2 : 3
		VStack(alignment: .leading, spacing: 1) {
			Text("\(Times.calendar.component(.day, from: date))")
				.font(.jost(12.5, out ? 400 : 600))
				.foregroundStyle(today ? Th.bg : out ? Th.ink3 : Th.ink)
				.padding(.horizontal, 4).frame(minWidth: 22, minHeight: 22)
				.background(today ? Th.ink : .clear)
				.padding(.bottom, 1)
				.accessibilityLabel(Times.long(date))
			ForEach(entries.prefix(room)) { EntryButton(entry: $0, timed: timed) }
			if entries.count > room {
				QuietButton(title: "+\(entries.count - room) more") { app.schedules.peek(date) }
			}
		}
		.padding(4)
	}
}

// One schedule's runs of a day, in the month or in the list. It opens the schedule.
private struct EntryButton: View {
	@Environment(AppModel.self) private var app
	let entry: Schedules.Entry
	var listed = false
	var timed = true
	@State private var hover = false

	var body: some View {
		let state = entry.state
		let name = Schedules.stateNames[state] ?? state
		let count = entry.states.count > 1 ? "×\(entry.states.count)" : ""
		Button { app.dialog = .schedule(entry.schedule) } label: {
			HStack(spacing: listed ? 10 : 6) {
				RunMark(state: state)
				if timed {
					Text(Times.clock(entry.at)).font(.jost(listed ? 13 : 11.5)).foregroundStyle(Th.ink3).fixedSize()
						.frame(width: listed ? 38 : nil, alignment: .leading)
				}
				Text(entry.name).font(.jost(listed ? 14 : 12.5)).lineLimit(1).truncationMode(.tail)
					.foregroundStyle(state == "skipped" && !listed ? Th.ink3 : Th.ink)
				if !count.isEmpty { Text(count).font(.jost(listed ? 13 : 11.5)).foregroundStyle(Th.ink3).fixedSize() }
				Spacer(minLength: 0)
				if listed {
					Text([app.projectName(entry.projectId), name].compactMap { $0 }.joined(separator: " · "))
						.font(.jost(12.5)).foregroundStyle(Th.ink3).lineLimit(1).layoutPriority(1)
				}
			}
			.padding(.horizontal, 4).frame(height: listed ? 38 : 22)
			.background(hover ? Th.fill : .clear)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.help([Times.clock(entry.at), [entry.name, count].filter { !$0.isEmpty }.joined(separator: " "), name].joined(separator: " · "))
	}
}

// A quiet line that opens more: a day's other runs, the days already over, or earlier runs.
private struct QuietButton: View {
	let title: String
	var plus = false
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			HStack(spacing: 10) {
				if plus { Icon(name: "plus", size: 14).frame(width: 10) }
				Text(title).font(.jost(plus ? 14 : 12))
				Spacer(minLength: 0)
			}
			.foregroundStyle(Th.ink2)
			.padding(.horizontal, 4).frame(height: plus ? 38 : 22)
			.background(hover ? Th.fill : .clear)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
	}
}

// ---- The list ----

// This month's list starts today, so nothing has to scroll to get there. The days already over fold into one row.
private struct Agenda: View {
	@Environment(AppModel.self) private var app
	let entries: [Date: [Schedules.Entry]]

	var body: some View {
		let schedules = app.schedules!
		let today = Times.dayStart(Date())
		let folds = schedules.month == Times.month(of: today) && !schedules.earlier
		let all = entries.keys.filter { Times.month(of: $0) == schedules.month }.sorted()
		let days = folds ? all.filter { $0 >= today } : all
		let folded = all.count - days.count
		VStack(alignment: .leading, spacing: 0) {
			if folded > 0 {
				QuietButton(title: "Earlier this month", plus: true) { schedules.earlier = true }
			}
			ForEach(days, id: \.self) { day in
				HStack(spacing: 10) {
					Text(Times.day(day).lowercased()).font(.jost(12.5, 600))
					if day == today { Text("today").font(.jost(11.5)).foregroundStyle(Th.bg).padding(.horizontal, 6).padding(.vertical, 1).background(Th.ink) }
				}
				.padding(.horizontal, 2).padding(.top, day == days.first && folded == 0 ? 8 : 16).padding(.bottom, 4)
				.id(day)
				let rows = entries[day] ?? []
				ForEach(Array(rows.enumerated()), id: \.element.id) { index, entry in
					if index > 0 { Th.line.frame(height: 1) }
					EntryButton(entry: entry, listed: true)
				}
			}
			if days.isEmpty {
				Note(text: schedules.data[schedules.month] == nil ? " " : folded > 0 ? "Nothing else runs this month." : "Nothing runs this month.")
			}
		}
	}
}

// ---- The schedules under the calendar ----

private struct ScheduleList: View {
	@Environment(AppModel.self) private var app

	var body: some View {
		let rows = app.schedules.mine.filter { $0.settings != nil }
		if !rows.isEmpty {
			VStack(alignment: .leading, spacing: 0) {
				ListLabel(text: "Schedules")
				ForEach(Array(rows.enumerated()), id: \.element.id) { index, schedule in
					if index > 0 { Th.line.frame(height: 1) }
					ScheduleRow(schedule: schedule)
				}
			}
			.padding(.top, 12)
		}
	}
}

private struct ScheduleRow: View {
	@Environment(AppModel.self) private var app
	let schedule: Schedule
	@State private var hover = false

	var body: some View {
		if let settings = schedule.settings {
			HStack(spacing: 4) {
				Button { app.dialog = .schedule(schedule.id) } label: {
					HStack(spacing: 16) {
						VStack(alignment: .leading, spacing: 1) {
							Text(settings.name).font(.jost(15, 550)).lineLimit(1).truncationMode(.tail)
							Text([settings.when, app.projectName(settings.projectId)].compactMap { $0 }.joined(separator: " · "))
								.font(.jost(12.5)).foregroundStyle(Th.ink3).lineLimit(1).truncationMode(.tail)
						}
						Spacer(minLength: 0)
						Text(app.schedules.next(schedule)).font(.jost(12.5)).foregroundStyle(Th.ink3).fixedSize()
					}
					.padding(.horizontal, 4).padding(.vertical, 6).frame(minHeight: 50)
					.background(hover ? Th.fill : .clear)
					.contentShape(Rectangle())
				}
				.buttonStyle(.plain)
				.onHover { hover = $0 }
				Button { Task { await app.schedules.setOn(schedule.id, !settings.on) } } label: {
					OnSwitch(on: settings.on).frame(width: 44, height: 44).contentShape(Rectangle())
				}
				.buttonStyle(.plain)
				.accessibilityLabel("Run \(settings.name) on its schedule")
				.accessibilityValue(settings.on ? "On" : "Off")
				.accessibilityAddTraits(.isToggle)
			}
		}
	}
}

// ---- What the agent proposed ----

// One card: what the agent asks for, the message each run would start with, and the person's answer. Its last row is
// the two answers, then the one they gave, in the same space. In the calendar it lies flat, its answers beside it, so
// the month stays in view.
struct ProposalCard: View {
	enum Place { case conversation, calendar, list, schedule }
	@Environment(AppModel.self) private var app
	let info: ProposalInfo
	var place = Place.conversation
	@State private var whole = false

	var body: some View {
		let flat = place == .calendar
		let layout = flat ? AnyLayout(HStackLayout(alignment: .center, spacing: 20)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
		layout {
			VStack(alignment: .leading, spacing: 2) {
				Text(info.change ? "change proposed" : "schedule proposed").font(.jost(12.5, 600)).foregroundStyle(Th.ink2)
				Text(info.name).font(.geist(16, 600)).fixedSize(horizontal: false, vertical: true)
				Text(info.when).font(.jost(13.5)).foregroundStyle(Th.ink2)
				prompt
					.padding(.leading, 12).padding(.vertical, 2)
					.overlay(alignment: .leading) { Th.line.frame(width: 2) }
					.padding(.top, 8)
			}
			.frame(maxWidth: .infinity, alignment: .leading)
			foot.frame(minHeight: 34)
		}
		.padding(.horizontal, 16).padding(.top, flat ? 12 : 14).padding(.bottom, 12)
		.background(Th.surface)
		.edge()
	}

	// In the calendar the message shows its first two lines, and opens to the rest. Elsewhere a long one scrolls.
	@ViewBuilder private var prompt: some View {
		let text = Text(info.prompt).font(.geist(14)).lineSpacing(5).foregroundStyle(Th.ink2)
		if place == .calendar || place == .list {
			text.lineLimit(whole ? nil : 2).fixedSize(horizontal: false, vertical: true)
				.frame(maxWidth: .infinity, alignment: .leading)
				.contentShape(Rectangle())
				.onTapGesture { whole = true }
		} else {
			ScrollView {
				text.textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
			}
			.frame(maxHeight: 172)
			.fixedSize(horizontal: false, vertical: true)
		}
	}

	@ViewBuilder private var foot: some View {
		let schedules = app.schedules!
		let status = schedules.status(of: info)
		// A started schedule opens from its card in a conversation, at the card's far edge.
		let opens = status == .started && place == .conversation && schedules.byId(info.schedule)?.settings != nil
		HStack(spacing: 8) {
			switch status {
			case .waiting:
				PrimaryButton(title: info.change ? "Apply change" : "Start schedule") { Task { await schedules.answer(info, start: true) } }
				PlainButton(title: "Dismiss", kind: .ghost) { Task { await schedules.answer(info, start: false) } }
			case .started:
				let schedule = schedules.byId(info.schedule)
				let next = info.change ? nil : schedule?.next.map { " · next run \(Times.when($0))" }
				// The person's own answer, in their blue.
				HStack(spacing: 6) {
					Circle().fill(Th.blueMark).frame(width: 7, height: 7)
					Text((info.change ? "Applied" : "Started") + (next ?? ""))
						.font(.jost(12.5, 500)).foregroundStyle(Th.blueMark)
				}
				if opens {
					Spacer(minLength: 8)
					Chip(title: "Open schedule", icon: "calendar") { app.dialog = .schedule(info.schedule) }
				}
			case .dismissed:
				Text("Dismissed").font(.jost(13.5)).foregroundStyle(Th.ink3)
			case .gone:
				Text("No longer waiting").font(.jost(13.5)).foregroundStyle(Th.ink3)
			}
			if place != .calendar && !opens { Spacer(minLength: 0) }
		}
	}
}

// ---- One schedule, and its runs ----

struct ScheduleSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dialogRoom) private var room
	let id: String
	@State private var editing = false
	@State private var starting = false

	var body: some View {
		let schedule = app.schedules.byId(id)
		ZStack {
			if let schedule, let settings = schedule.settings {
				sheet(schedule, settings)
					.opacity(editing ? 0 : 1)
					.allowsHitTesting(!editing)
					.disabled(editing)
					.accessibilityHidden(editing)
				if editing {
					ScheduleEditor(schedule: schedule, project: nil, model: app.model, effort: app.effort, close: closeEditor) { _ in closeEditor() }
						.transition(.opacity.combined(with: .offset(y: 10)))
				}
			}
		}
		// A schedule deleted elsewhere takes its dialog along.
		.onChange(of: schedule?.settings == nil) { _, gone in if gone { app.dialog = nil } }
		.task(id: id) {
			await app.schedules.openRuns(id)
			// The runs keep up while one is going.
			while !Task.isCancelled {
				try? await Task.sleep(for: .seconds(5))
				if app.schedules.runs?.contains(where: { $0.state == "running" }) == true { await app.schedules.loadRuns() }
			}
		}
		.onDisappear { app.schedules.closeRuns(id) }
	}

	private func closeEditor() {
		withAnimation(Th.ease(0.2)) { editing = false }
	}

	private func sheet(_ schedule: Schedule, _ settings: ScheduleSettings) -> some View {
		let schedules = app.schedules!
		let model = MODELS.first { $0.value == settings.model }?.label ?? settings.model
		let effort = EFFORTS.first { $0.value == settings.effort }?.name ?? settings.effort
		// The timezone is named only when the schedule keeps another one than the person is in.
		let facts = [settings.when, Times.elsewhere(settings.timezone) ? Times.zoneName(settings.timezone) : nil, app.projectName(settings.projectId), model, effort]
		return DialogCard {
			VStack(alignment: .leading, spacing: 0) {
				HStack(alignment: .top, spacing: 16) {
					VStack(alignment: .leading, spacing: 6) {
						// A schedule's name keeps its case and wraps whole rather than being cut.
						Text(settings.name).font(.jost(22, 700)).tracking(-0.66).fixedSize(horizontal: false, vertical: true)
						Text(facts.compactMap { $0 }.joined(separator: " · ")).font(.jost(14)).foregroundStyle(Th.ink2)
							.fixedSize(horizontal: false, vertical: true)
					}
					.frame(maxWidth: .infinity, alignment: .leading)
					CloseButton { app.dialog = nil }.offset(x: 2, y: -4)
				}
				.padding(.leading, 24).padding(.trailing, 14).padding(.top, 26).padding(.bottom, 12)

				HStack(spacing: 4) {
					SwitchChip(on: settings.on, title: settings.on && schedule.next != nil ? "Next run \(Times.when(schedule.next ?? 0))" : schedules.next(schedule)) {
						Task { await schedules.setOn(id, !settings.on) }
					}
					Spacer(minLength: 8)
					Chip(title: "Run now", icon: "play") {
						starting = true
						Task {
							await schedules.run(id)
							starting = false
						}
					}
					.disabled(starting)
					Chip(title: "Edit", icon: "pencil") { withAnimation(Th.ease(0.2)) { editing = true } }
					DangerChip(title: "Delete", icon: "trash") { Task { await schedules.delete(id) } }
				}
				.padding(.horizontal, 16).padding(.bottom, 12)

				ScrollView {
					VStack(alignment: .leading, spacing: 0) {
						if let info = schedule.info, schedules.status(of: info) == .waiting {
							ProposalCard(info: info, place: .schedule).padding(.bottom, 8)
						}
						ListLabel(text: "Prompt", first: true)
						ScrollView {
							Text(settings.prompt).font(.geist(14)).lineSpacing(5).foregroundStyle(Th.ink2)
								.textSelection(.enabled)
								.frame(maxWidth: .infinity, alignment: .leading)
						}
						.frame(maxHeight: 172)
						.fixedSize(horizontal: false, vertical: true)
						.padding(.horizontal, 2)
						ListLabel(text: "Runs")
						runs(schedules).frame(minHeight: 116, alignment: .top)
					}
					.padding(.horizontal, 24).padding(.bottom, 24)
				}
				.frame(maxHeight: max(180, min(520, room - 170)))
				.fixedSize(horizontal: false, vertical: true)
			}
		}
	}

	@ViewBuilder private func runs(_ schedules: Schedules) -> some View {
		VStack(alignment: .leading, spacing: 0) {
			if let runs = schedules.runs {
				ForEach(Array(runs.enumerated()), id: \.element.id) { index, run in
					if index > 0 { Th.line.frame(height: 1) }
					RunRow(run: run)
				}
				if runs.isEmpty { Note(text: "No runs yet.") }
				if schedules.moreRuns, let last = runs.last {
					Th.line.frame(height: 1)
					QuietButton(title: "Earlier runs", plus: true) { Task { await schedules.loadRuns(before: last.at) } }
				}
			} else if let error = schedules.runsError {
				Note(text: error)
			} else {
				Pending(text: "Loading runs…")
			}
		}
	}
}

// One run: when it was due, and how it went. A run whose session is kept opens it.
private struct RunRow: View {
	@Environment(AppModel.self) private var app
	let run: Run
	@State private var hover = false

	var body: some View {
		let took = run.state != "running" ? run.startedAt.flatMap { start in run.endedAt.map { $0 - start } }.flatMap { $0 >= 1000 ? Words.duration($0) : nil } : nil
		let detail = [Schedules.stateNames[run.state] ?? run.state, run.reason ?? took].compactMap { $0 }.joined(separator: " · ")
		let row = HStack(spacing: 10) {
			RunMark(state: run.state)
			Text(Times.when(run.at)).font(.jost(14)).fixedSize()
			Spacer(minLength: 8)
			Text(detail).font(.jost(12.5)).foregroundStyle(Th.ink3).lineLimit(1).truncationMode(.tail)
			if run.session != nil { Icon(name: "chevron-right", size: 14).foregroundStyle(Th.ink3) }
		}
		.padding(.horizontal, 4).frame(minHeight: 38)
		.help(detail)
		if let session = run.session {
			Button {
				app.dialog = nil
				Task { await app.openRun(session) }
			} label: {
				row.background(hover ? Th.fill : .clear).contentShape(Rectangle())
			}
			.buttonStyle(.plain)
			.onHover { hover = $0 }
		} else {
			row
		}
	}
}

// The switch that turns a schedule on, with what that means beside it.
private struct SwitchChip: View {
	let on: Bool
	let title: String
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			HStack(spacing: 10) {
				OnSwitch(on: on)
				Text(title).font(.jost(13.5, 500)).lineLimit(1)
			}
			.padding(.horizontal, 8).frame(height: 30)
			.background(hover ? Th.fill : .clear)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.accessibilityValue(on ? "On" : "Off")
		.accessibilityAddTraits(.isToggle)
	}
}

// The page's .chip-danger.
private struct DangerChip: View {
	let title: String
	let icon: String
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			HStack(spacing: 6) {
				Icon(name: icon, size: 15)
				Text(title).font(.jost(13.5, 500))
			}
			.foregroundStyle(Th.danger)
			.padding(.horizontal, 8).frame(height: 30)
			.background(hover ? Th.dangerSoft : .clear)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
	}
}

// ---- Making or changing a schedule ----

// The form on its own, as New schedule opens it.
struct ScheduleEditorSheet: View {
	@Environment(AppModel.self) private var app

	// A schedule made while one project's schedules show starts in that project.
	private var project: String? {
		if case .project(let id) = app.schedules.filter { return id }
		return nil
	}

	var body: some View {
		ScheduleEditor(schedule: nil, project: project, model: app.model, effort: app.effort, close: { app.dialog = nil }) { _ in app.dialog = nil }
	}
}

private struct ScheduleEditor: View {
	enum Kind { case days, hours, month }
	@Environment(AppModel.self) private var app
	@Environment(\.dialogRoom) private var room
	let schedule: Schedule?
	let close: () -> Void
	let done: (Schedule) -> Void
	@State private var name: String
	@State private var prompt: String
	@State private var projectId: String
	@State private var kind: Kind
	@State private var days: Set<String>
	@State private var hours: Int
	@State private var monthDay: String
	@State private var at: String
	@State private var model: String
	@State private var effort: String
	@State private var error: String?
	@State private var saving = false
	@FocusState private var naming: Bool

	// `project`, `model`, and `effort` are what a new schedule starts with.
	init(schedule: Schedule?, project: String?, model: String, effort: String, close: @escaping () -> Void, done: @escaping (Schedule) -> Void) {
		self.schedule = schedule
		self.close = close
		self.done = done
		let settings = schedule?.settings
		let rule = settings?.repeat
		_name = State(initialValue: settings?.name ?? "")
		_prompt = State(initialValue: settings?.prompt ?? "")
		_projectId = State(initialValue: (settings == nil ? project : settings?.projectId) ?? "")
		_kind = State(initialValue: rule?.hours != nil ? .hours : rule?.monthDay != nil ? .month : .days)
		_days = State(initialValue: Set(rule?.days ?? ["mon", "tue", "wed", "thu", "fri"]))
		_hours = State(initialValue: rule?.hours ?? 6)
		_monthDay = State(initialValue: String(rule?.monthDay ?? 1))
		_at = State(initialValue: rule?.at ?? "09:00")
		_model = State(initialValue: settings?.model ?? model)
		_effort = State(initialValue: settings?.effort ?? effort)
	}

	var body: some View {
		let zone = schedule?.settings?.timezone ?? Times.zone
		DialogCard {
			VStack(alignment: .leading, spacing: 0) {
				HStack(alignment: .top, spacing: 16) {
					DialogTitle(title: schedule == nil ? "New schedule" : "Edit schedule")
					CloseButton(action: close).offset(x: 2, y: -4)
				}
				.padding(.leading, 24).padding(.trailing, 14).padding(.top, 26).padding(.bottom, 14)

				ScrollView {
					VStack(alignment: .leading, spacing: 14) {
						HStack(alignment: .top, spacing: 12) {
							labeled("Name") {
								Field(placeholder: "Close stale issues", text: $name)
									.focused($naming)
									.onChange(of: name) { if name.count > 64 { name = String(name.prefix(64)) } }
							}
							labeled("Project") { Select(options: projects, selection: projectId) { projectId = $0 } }.frame(width: 200)
						}
						VStack(alignment: .leading, spacing: 6) {
							FieldLabel(text: "Prompt")
							PromptField(placeholder: "What each run should do, where, and what to reply with", text: $prompt)
							Text("Each run is a new session that starts with this message. It sees nothing of earlier runs.")
								.font(.jost(12.5)).foregroundStyle(Th.ink3).fixedSize(horizontal: false, vertical: true)
						}
						labeled("Repeats") {
							Segmented(options: [(Kind.days, "Days"), (Kind.hours, "Hours"), (Kind.month, "Monthly")], selection: kind) { kind = $0 }
						}
						// The three ways to repeat share one row, so choosing another moves nothing.
						VStack(alignment: .leading, spacing: 6) {
							HStack(alignment: .top, spacing: 12) {
								switch kind {
								case .days: labeled("On") { Weekdays(days: $days) }
								case .hours: labeled("Every") { Select(options: Times.hourSteps.map { ("\($0)", $0 == 1 ? "Hour" : "\($0) hours") }, selection: "\(hours)") { hours = Int($0) ?? 6 } }
								case .month: labeled("Day of the month") { Field(placeholder: "1", text: $monthDay) }
								}
								labeled(kind == .hours ? "First run of the day" : "At") { Field(placeholder: "09:00", text: $at) }.frame(width: 200)
							}
							Text("Times are on a 24-hour clock in \(Times.elsewhere(zone) ? Times.zoneName(zone) : "your timezone"). A schedule runs once an hour at most.")
								.font(.jost(12.5)).foregroundStyle(Th.ink3).fixedSize(horizontal: false, vertical: true)
						}
						HStack(alignment: .top, spacing: 12) {
							labeled("Model") { Select(options: MODELS.map { ($0.value, $0.label) }, selection: model) { model = $0 } }
							labeled("Effort") { Select(options: EFFORTS.map { ($0.value, $0.name) }, selection: effort) { effort = $0 } }
						}
					}
					.padding(.horizontal, 24).padding(.top, 2).padding(.bottom, 20)
				}
				.frame(maxHeight: max(180, room - 170))
				.fixedSize(horizontal: false, vertical: true)

				VStack(alignment: .leading, spacing: 10) {
					FieldError(text: error)
					HStack(spacing: 8) {
						Spacer(minLength: 0)
						PlainButton(title: "Cancel", kind: .ghost, action: close)
						RedButton(title: schedule == nil ? "Create schedule" : "Save changes", action: submit)
							.disabled(saving)
							.keyboardShortcut(.defaultAction)
					}
				}
				.padding(.horizontal, 24).padding(.bottom, 20)
			}
		}
		.onExitCommand(perform: close)
		.onAppear { naming = true }
	}

	// A schedule keeps its project in the list even after the project was archived.
	private var projects: [(String, String)] {
		[("", "No project")] + app.projects.filter { !$0.archived || $0.id == schedule?.settings?.projectId }.map { ($0.id, $0.name) }
	}

	private func labeled<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
		VStack(alignment: .leading, spacing: 6) {
			FieldLabel(text: label)
			content()
		}
		.frame(maxWidth: .infinity, alignment: .leading)
	}

	private func submit() {
		let named = name.trimmingCharacters(in: .whitespacesAndNewlines)
		if named.isEmpty { return error = "Give the schedule a name." }
		if prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return error = "Write what each run should do." }
		guard let time = Times.time(at) else { return error = "Enter the time on a 24-hour clock, such as 09:00." }
		let rule: Repeat
		switch kind {
		case .days:
			if days.isEmpty { return error = "Choose at least one day." }
			rule = Repeat(days: Times.weekdays.filter(days.contains), at: time)
		case .hours:
			rule = Repeat(hours: hours, at: time)
		case .month:
			guard let day = Int(monthDay.trimmingCharacters(in: .whitespaces)), (1 ... 31).contains(day) else { return error = "Enter a day of the month from 1 to 31." }
			rule = Repeat(monthDay: day, at: time)
		}
		at = time
		let body: [String: Any] = [
			"name": named, "prompt": prompt, "repeat": rule.json, "timezone": schedule?.settings?.timezone ?? Times.zone,
			"projectId": projectId.isEmpty ? NSNull() as Any : projectId as Any, "model": model, "effort": effort, "on": schedule?.settings?.on ?? true,
		]
		saving = true
		error = nil
		Task {
			do {
				let saved = try await app.schedules.save(schedule?.id, body)
				app.toast(schedule == nil ? "Schedule created" : "Schedule saved")
				done(saved)
			} catch is SignedOut {
			} catch {
				self.error = error.localizedDescription
			}
			saving = false
		}
	}
}

// The days a schedule runs on, each a square that turns black when chosen, in the order of the person's week.
private struct Weekdays: View {
	@Binding var days: Set<String>

	var body: some View {
		HStack(spacing: 0) {
			ForEach(Times.week, id: \.self) { day in
				let on = days.contains(day)
				Button {
					if on { days.remove(day) } else { days.insert(day) }
				} label: {
					Text((Times.dayNames[day] ?? day).prefix(3)).font(.jost(12.5, 500))
						.foregroundStyle(on ? Th.bg : Th.ink2)
						.frame(maxWidth: .infinity).frame(height: 40)
						.background(on ? Th.ink : .clear)
						.contentShape(Rectangle())
				}
				.buttonStyle(.plain)
				.accessibilityLabel(Times.dayNames[day] ?? day)
				.accessibilityAddTraits(on ? .isSelected : [])
			}
		}
		.background(Th.surface)
		.edge()
		.animation(Th.ease(0.15), value: days)
	}
}

// A message of several lines, with the look of Field.
private struct PromptField: View {
	let placeholder: String
	@Binding var text: String
	@FocusState private var focused: Bool

	var body: some View {
		TextEditor(text: $text)
			.font(.geist(14.5)).lineSpacing(4).foregroundStyle(Th.ink)
			.scrollContentBackground(.hidden)
			.focused($focused)
			.padding(.horizontal, 7).padding(.vertical, 9)
			.frame(height: 132)
			.background(alignment: .topLeading) {
				if text.isEmpty { Text(placeholder).font(.geist(14.5)).foregroundStyle(Th.ink3).padding(.horizontal, 12).padding(.vertical, 9) }
			}
			.background(Th.surface)
			.overlay(Rectangle().strokeBorder(focused ? Th.blueMark : Th.ink, lineWidth: 2).allowsHitTesting(false))
			.overlay(alignment: .bottom) { if focused { Th.blueMark.frame(height: 3).offset(y: 3) } }
			.onChange(of: text) { if text.count > 20_000 { text = String(text.prefix(20_000)) } }
	}
}
