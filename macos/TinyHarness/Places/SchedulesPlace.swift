// The calendar of schedules, in the window's main column, so Back returns from a run to the month. The calendar is
// paper: black on paper, with the primaries only where they already mean something (docs/design.md, "The calendar").
// The choice of view, the project shown, and New Schedule are in the window's toolbar, as in the Mac's Calendar.
// Core/Schedules.swift holds the schedules, the month, and what each day shows.
import SwiftUI

struct SchedulesPlace: View {
	@Environment(AppModel.self) private var app
	// The room the month has, which decides what a day can hold.
	@State private var width: CGFloat = 852

	var body: some View {
		let schedules = app.schedules!
		// A month cannot hold names in narrow columns, so there the calendar is always the list.
		let narrow = width < 644
		let mode = narrow ? Schedules.Mode.list : schedules.mode
		let entries = schedules.entries()
		let waiting = schedules.waiting
		VStack(spacing: 0) {
			// The bar stays in view, so the month can be changed from anywhere in it.
			HStack(spacing: 4) {
				Button { schedules.step(-1) } label: { Icon(name: "chevron-left") }
					.buttonStyle(.mark).help("Previous month").accessibilityLabel("Previous month")
				Button("Today") { schedules.today() }.buttonStyle(.chip)
				Button { schedules.step(1) } label: { Icon(name: "chevron-right") }
					.buttonStyle(.mark).help("Next month").accessibilityLabel("Next month")
				Text(Times.monthTitle(schedules.month)).font(.jost(Th.phone ? 22 : 26, 700)).tracking(-0.91).lineLimit(1).fixedSize()
					.padding(.leading, 10)
					.accessibilityAddTraits(.isHeader)
					.accessibilityIdentifier("month")
				Spacer(minLength: 0)
			}
			.padding(.leading, -8)
			.frame(maxWidth: 1280)
			.padding(.horizontal, Th.gutter).padding(.top, 12).padding(.bottom, 14)
			.frame(maxWidth: .infinity)

			ScrollViewReader { scroller in
				ScrollView {
					VStack(alignment: .leading, spacing: 0) {
						Color.clear.frame(height: 0).id("top")
						if let error = schedules.loadError { Problem(text: error).padding(.bottom, 16) }
						if schedules.data[schedules.month] != nil && schedules.all.isEmpty {
							Text("Nothing is scheduled yet. Ask the agent in any session, such as “every weekday at 9, close issues older than two months”, or make a schedule here.")
								.font(.ui(13)).lineSpacing(3).foregroundStyle(Th.ink2)
								.frame(maxWidth: 520, alignment: .leading)
								.fixedSize(horizontal: false, vertical: true)
								.padding(.bottom, 16)
						}
						if !waiting.isEmpty {
							SectionLabel(text: "Waiting for you").padding(.bottom, 6)
							ForEach(waiting) { schedule in
								if let info = schedule.info { ProposalCard(info: info, place: narrow ? .list : .calendar).padding(.bottom, 10) }
							}
							Color.clear.frame(height: 10)
						}
						if mode == .month { MonthGrid(entries: entries, width: width) } else { Agenda(entries: entries) }
						ScheduleList()
					}
					.frame(maxWidth: 1280, alignment: .leading)
					.padding(.horizontal, Th.gutter).padding(.bottom, 40)
					// The room the window gives, whatever the month drawn for the last width still takes.
					.frame(minWidth: 0, maxWidth: .infinity)
					.onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = max(0, min($0 - 2 * Th.gutter, 1280)) }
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
		.onPaper()
		// The bar stays put, so nothing scrolls under the toolbar and it needs no band of its own.
		.barless()
		.navigationTitle("Schedules")
		.navigationSubtitle(app.name(of: schedules.filter))
		.toolbar {
			ToolbarItemGroup(placement: .primaryAction) {
				if !narrow {
					Picker("View", selection: Binding { mode } set: { schedules.pick($0) }) {
						Text("Month").tag(Schedules.Mode.month)
						Text("List").tag(Schedules.Mode.list)
					}
					.pickerStyle(.segmented)
					.help("Show the month, or a list of its days")
				}
				// Archived projects are offered only while they still have schedules.
				let used = Set(schedules.all.compactMap { ($0.settings ?? $0.proposal?.settings)?.projectId })
				FilterMenu(app: app, filter: Binding { schedules.filter } set: { schedules.filter = $0 }, things: "schedules", projects: app.projects.filter { !$0.archived || used.contains($0.id) })
				Button { app.sheet = .scheduleEditor } label: { Label("New Schedule", systemImage: "calendar.badge.plus") }
					.help("New schedule")
			}
		}
		// While the calendar is open it keeps up: often while a run is going, otherwise every half minute.
		.task {
			var ticks = 0
			while !Task.isCancelled {
				try? await Task.sleep(for: .seconds(5))
				ticks += 1
				guard Platform.isActive(), app.sheet != .scheduleEditor else { continue }
				if schedules.running || ticks % 6 == 0 { await schedules.refresh() }
			}
		}
	}

	private func go(_ jump: Schedules.Jump, _ scroller: ScrollViewProxy) {
		let day = jump.day.flatMap { day in app.schedules.entries().keys.sorted().first { $0 >= day } }
		if let day { scroller.scrollTo(day, anchor: .top) } else { scroller.scrollTo("top", anchor: .top) }
	}
}

extension AppModel {
	func name(of filter: Schedules.Filter) -> String {
		switch filter {
		case .all: "All projects"
		case .none: "No project"
		case .project(let id): projectName(id) ?? "Project"
		}
	}
}

// Which project's schedules or artifacts show.
struct FilterMenu: View {
	let app: AppModel
	@Binding var filter: Schedules.Filter
	let things: String
	let projects: [Project]
	var none = true

	var body: some View {
		Menu {
			Picker("Show \(things) of", selection: $filter) {
				Text("All Projects").tag(Schedules.Filter.all)
				ForEach(projects) { Text($0.name).tag(Schedules.Filter.project($0.id)) }
				if none || filter == .none { Text("No Project").tag(Schedules.Filter.none) }
			}
			.pickerStyle(.inline)
		} label: {
			Label("Project", systemImage: filter == .all ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
		}
		.help("Show the \(things) of one project")
	}
}

// ---- The month ----

// Always six weeks, so the page keeps its place from month to month.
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
					Text(Times.weekday(Times.add(start, days: index))).font(.ui(11.5, .semibold))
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
		.accessibilityIdentifier("month-grid")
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
				.font(.ui(11.5, out ? .regular : .semibold))
				.foregroundStyle(today ? Th.bg : out ? Th.ink3 : Th.ink)
				.padding(.horizontal, 4).frame(minWidth: 22, minHeight: 22)
				.background(today ? Th.ink : .clear)
				.padding(.bottom, 1)
				.accessibilityLabel(Times.long(date))
			ForEach(entries.prefix(room)) { EntryButton(entry: $0, timed: timed) }
			if entries.count > room {
				Button("+\(entries.count - room) more") { app.schedules.peek(date) }
					.buttonStyle(MoreStyle(tall: false))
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

	var body: some View {
		let state = entry.state
		let name = Schedules.stateNames[state] ?? state
		let count = entry.states.count > 1 ? "×\(entry.states.count)" : ""
		Button { app.openSchedule(entry.schedule) } label: {
			HStack(spacing: listed ? 10 : 6) {
				RunMark(state: state)
				if timed {
					Text(Times.clock(entry.at)).font(.ui(listed ? 12 : 11)).foregroundStyle(Th.ink3).fixedSize()
						.frame(width: listed ? 38 : nil, alignment: .leading)
				}
				Text(entry.name).font(.ui(listed ? 13 : 11.5)).lineLimit(1).truncationMode(.tail)
					.foregroundStyle(state == "skipped" && !listed ? Th.ink3 : Th.ink)
				if !count.isEmpty { Text(count).font(.ui(listed ? 12 : 11)).foregroundStyle(Th.ink3).fixedSize() }
				Spacer(minLength: 0)
				if listed {
					Text([app.projectName(entry.projectId), name].compactMap { $0 }.joined(separator: " · "))
						.font(.ui(11.5)).foregroundStyle(Th.ink3).lineLimit(1).layoutPriority(1)
				}
			}
			.padding(.horizontal, 4).frame(height: listed ? Th.listRow : 22)
		}
		.buttonStyle(.row)
		.help([Times.clock(entry.at), [entry.name, count].filter { !$0.isEmpty }.joined(separator: " "), name].joined(separator: " · "))
		.accessibilityLabel("\(entry.name), \(Times.clock(entry.at)), \(name)")
	}
}

// A quiet line that opens more: a day's other runs, or the days already over.
private struct MoreStyle: ButtonStyle {
	let tall: Bool

	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			HStack(spacing: 10) {
				if tall { Icon(name: "plus", size: 14).frame(width: 10) }
				label.font(.ui(tall ? 13 : 11))
				Spacer(minLength: 0)
			}
			.foregroundStyle(state.lit || state.down ? Th.ink : Th.ink2)
			.padding(.horizontal, 4).frame(height: tall ? Th.listRow : 22)
			.background(state.down ? Th.fillStrong : state.lit ? Th.fill : .clear)
		}
		.makeBody(configuration: configuration)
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
				Button("Earlier this month") { schedules.earlier = true }.buttonStyle(MoreStyle(tall: true))
			}
			ForEach(days, id: \.self) { day in
				HStack(spacing: 10) {
					Text(Times.day(day).sentence).font(.ui(11.5, .semibold))
					if day == today { Text("today").font(.ui(11)).foregroundStyle(Th.bg).padding(.horizontal, 6).padding(.vertical, 1).background(Th.ink) }
				}
				.padding(.horizontal, 2).padding(.top, day == days.first && folded == 0 ? 8 : 16).padding(.bottom, 4)
				.id(day)
				PaperList(items: entries[day] ?? []) { EntryButton(entry: $0, listed: true) }
			}
			if days.isEmpty {
				Text(schedules.data[schedules.month] == nil ? " " : folded > 0 ? "Nothing else runs this month." : "Nothing runs this month.")
					.font(.ui(12.5)).foregroundStyle(Th.ink3).padding(.horizontal, 4).padding(.vertical, 14)
			}
		}
		.accessibilityIdentifier("agenda")
	}
}

// ---- The schedules under the calendar ----

private struct ScheduleList: View {
	@Environment(AppModel.self) private var app

	var body: some View {
		let rows = app.schedules.mine.filter { $0.settings != nil }
		if !rows.isEmpty {
			VStack(alignment: .leading, spacing: 0) {
				SectionLabel(text: "Schedules").padding(.bottom, 6)
				PaperList(items: rows) { schedule in
					if let settings = schedule.settings {
						HStack(spacing: 4) {
							Button { app.openSchedule(schedule.id) } label: {
								HStack(spacing: 16) {
									VStack(alignment: .leading, spacing: 1) {
										Text(settings.name).font(.ui(14, .medium)).lineLimit(1).truncationMode(.tail)
										Text([settings.when, app.projectName(settings.projectId), schedule.isWorkflow ? "Workflow" : nil, schedule.owner?.name ?? (settings.shared == true ? "Shared" : nil)].compactMap { $0 }.joined(separator: " · "))
											.font(.ui(11.5)).foregroundStyle(Th.ink3).lineLimit(1).truncationMode(.tail)
									}
									Spacer(minLength: 0)
									Text(app.schedules.next(schedule)).font(.ui(11.5)).foregroundStyle(Th.ink3).fixedSize()
								}
								.padding(.horizontal, 4).padding(.vertical, 6).frame(minHeight: 50)
							}
							.buttonStyle(.row)
							.accessibilityIdentifier("schedule-\(schedule.id)")
							// Blue when on: the person turned it on.
							if schedule.owner != nil {
								PersonMark(person: schedule.owner, size: 20).padding(.horizontal, 8)
							} else if schedule.elapsed != true {
								Toggle(isOn: Binding { settings.on } set: { on in Task { await app.schedules.setOn(schedule.id, on) } }) { EmptyView() }
									.toggleStyle(.paper)
									.accessibilityLabel("Run \(settings.name) on its schedule")
							}
						}
					}
				}
			}
			.padding(.top, 28)
		}
	}
}

// ---- What the agent proposed ----

// One card, because the person acts on it: what the agent asks for, the message each run would
// start with, and the person's answer. Its last row is the two answers, then the one they gave, in the same space.
// In the calendar it lies flat, its answers beside it, so the month stays in view.
struct ProposalCard: View {
	enum Place { case conversation, calendar, list }
	@Environment(AppModel.self) private var app
	let info: ProposalInfo
	var place = Place.conversation
	// Whose agent asks, when the conversation is a coworker's. The answer is theirs.
	var host: Person?
	@State private var whole = false
	// The steps of a workflow whose details show.
	@State private var open: Set<String> = []

	var body: some View {
		let flat = place == .calendar
		let layout = flat ? AnyLayout(HStackLayout(alignment: .center, spacing: 20)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
		layout {
			VStack(alignment: .leading, spacing: 2) {
				Text(info.remove ? "Deletion proposed" : info.change ? "Change proposed" : "\(info.thing.sentence) proposed").font(.ui(11.5, .semibold)).foregroundStyle(Th.ink2)
				Text(info.name).font(.ui(15, .semibold)).fixedSize(horizontal: false, vertical: true)
				Text(facts.filter { !$0.isEmpty }.joined(separator: " · "))
					.font(.ui(12.5)).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
				if let steps = info.steps {
					if !info.remove {
						WorkflowMap(steps: steps, starts: info.starts, marks: info.marks, open: $open).padding(.top, 12)
						MapDetails(steps: steps, open: $open).padding(.leading, -8).padding(.top, 8)
					}
				} else {
					prompt
						.padding(.leading, 12).padding(.vertical, 2)
						.overlay(alignment: .leading) { Th.line.frame(width: 2) }
						.padding(.top, 8)
				}
			}
			.frame(maxWidth: .infinity, alignment: .leading)
			VStack(alignment: .leading, spacing: 10) {
				if let team, app.schedules.status(of: info) == .waiting {
					// Private unless the person says otherwise, right where they answer.
					Toggle(isOn: Binding { app.schedules.shares(info) } set: { app.schedules.share(info, $0) }) {
						Text(app.schedules.shares(info) ? "Shared with \(team.name)" : "Private").lineLimit(1)
					}
					.toggleStyle(.paper).padding(.leading, -8)
					.help(app.schedules.shares(info) ? "Members can see this \(info.thing) and open its runs" : "Only you can see this \(info.thing) and its runs")
					.accessibilityIdentifier("share-\(info.proposal)")
				}
				foot.frame(minHeight: 34)
			}
		}
		.padding(.horizontal, 16).padding(.top, flat ? 12 : 14).padding(.bottom, 12)
		.card()
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("proposal-\(info.proposal)")
	}

	// A workflow's map says when it starts, so its line says what is new and whose plan it uses.
	private var facts: [String] {
		guard info.steps != nil, !info.remove else { return [info.when, info.meta(in: app)] }
		let count = info.marks.count
		return [info.change && count > 0 ? "\(count == 1 ? "1 step is" : "\(count) steps are") new or different" : "", "Runs as \(host?.name ?? "you") with \(info.meta(in: app))"]
	}

	// The project whose people the schedule could be shared with.
	private var team: Project? { host == nil && !info.remove ? app.projects.first { $0.id == info.projectId && $0.isTeam } : nil }

	// In the calendar the message shows its first two lines, and a button under it shows the rest. In a conversation
	// a long one scrolls.
	@ViewBuilder private var prompt: some View {
		if place == .conversation {
			ScrollView {
				ProseText(text: Prose.plain(info.prompt, font: Fonts.text(Th.text), color: Th.Native.ink2, height: Th.messageLine))
					.frame(maxWidth: .infinity, alignment: .leading)
			}
			.frame(maxHeight: 172)
			.fixedSize(horizontal: false, vertical: true)
		} else {
			VStack(alignment: .leading, spacing: 4) {
				Text(info.prompt).font(.text(Th.text)).lineSpacing(4).foregroundStyle(Th.ink2)
					.lineLimit(whole ? nil : 2).fixedSize(horizontal: false, vertical: true)
					.frame(maxWidth: .infinity, alignment: .leading)
				if !whole && info.prompt.count > 140 {
					Button("Show all") { whole = true }.buttonStyle(.paperLink).font(.ui(11.5))
				}
			}
		}
	}

	@ViewBuilder private var foot: some View {
		let schedules = app.schedules!
		let status = schedules.status(of: info)
		// A started schedule opens from its card in a conversation, at the card's far edge.
		let opens = status == .started && place == .conversation && schedules.byId(info.schedule)?.settings != nil
		HStack(spacing: 8) {
			switch status {
			case .waiting where host != nil, .gone where host != nil:
				Text("\(host?.name ?? "") can answer this").font(.ui(12.5)).foregroundStyle(Th.ink3)
			case .waiting:
				// The one red action of the calendar: it waits for an answer.
				Button(info.remove ? "Delete \(info.thing)…" : info.change ? "Apply change" : "Start \(info.thing)") { Task { await schedules.answer(info, start: true) } }
					.buttonStyle(.paper(info.remove ? .danger : .act))
				Button("Dismiss") { Task { await schedules.answer(info, start: false) } }
					.buttonStyle(.paper(.quiet))
			case .started:
				let next = info.change ? nil : schedules.byId(info.schedule)?.next.map { " · next run \(Times.when($0))" }
				// The person's own answer, in their blue.
				HStack(spacing: 6) {
					Circle().fill(Th.blueMark).frame(width: 7, height: 7)
					Text((info.remove ? "Deleted" : info.change ? "Applied" : "Started") + (next ?? "")).font(.ui(11.5, .medium)).foregroundStyle(Th.blueMark)
				}
				if opens {
					Spacer(minLength: 8)
					Button { app.openSchedule(info.schedule) } label: {
						HStack(spacing: 6) {
							Icon(name: info.steps == nil ? "calendar" : "workflow", size: 16)
							Text("Open \(info.thing)")
						}
					}
					.buttonStyle(.chip)
				}
			case .dismissed:
				Text("Dismissed").font(.ui(12.5)).foregroundStyle(Th.ink3)
			case .gone:
				Text("No longer waiting").font(.ui(12.5)).foregroundStyle(Th.ink3)
			}
			if place != .calendar && !opens { Spacer(minLength: 0) }
		}
	}
}
