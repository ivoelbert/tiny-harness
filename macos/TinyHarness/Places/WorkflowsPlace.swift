// Workflows in the window's main column: the tab with what needs the person, the workflows they have, and what those
// did lately, and one workflow's page with its map and runs. The agent writes the steps, so nothing here edits them:
// a change is something the person tells the agent. Core/Workflows.swift holds the rules.
import SwiftUI

struct WorkflowsPlace: View {
	@Environment(AppModel.self) private var app

	var body: some View {
		let workflows = app.workflows!
		ScrollViewReader { page in ScrollView {
			VStack(alignment: .leading, spacing: 0) {
				if let all = workflows.all {
					if all.isEmpty { WorkflowStory { WorkflowMaker(closes: false).id("maker") } } else {
						if workflows.describing { WorkflowMaker(closes: true).id("maker").padding(.bottom, 30) }
						lists(workflows)
					}
				} else if let failed = workflows.failed {
					Problem(text: failed).padding(.bottom, 12)
					Button("Try again") { Task { await workflows.load() } }.buttonStyle(.paper(.plain))
				}
			}
			.frame(maxWidth: 844, alignment: .leading)
			.padding(.horizontal, Th.gutter).padding(.top, Th.phone ? 12 : 20).padding(.bottom, 48)
			.frame(maxWidth: .infinity)
			// What opens the box also brings it into view.
			.onChange(of: workflows.wanted) { withAnimation(Th.ease(0.25)) { page.scrollTo("maker", anchor: workflows.all?.isEmpty == true ? .bottom : .center) } }
		} }
		.onPaper()
		.paperBar()
		.navigationTitle("Workflows")
		.toolbar {
			ToolbarItem(placement: .primaryAction) {
				Button { workflows.describe() } label: { Label("New Workflow", systemImage: "plus") }
					.help("Describe a new workflow")
					.accessibilityIdentifier("new-workflow")
			}
		}
		.task { await workflows.load() }
	}

	@ViewBuilder private func lists(_ workflows: Workflows) -> some View {
		let needs = workflows.needs, ready = workflows.ready, lately = workflows.lately
		if !needs.isEmpty {
			SectionLabel(text: "Needs you").padding(.bottom, 8)
			VStack(spacing: 8) { ForEach(needs) { NeedRow(need: $0) } }.padding(.bottom, 30)
		}
		if !ready.isEmpty {
			SectionLabel(text: "Your workflows").padding(.bottom, 6)
			PaperList(items: ready) { WorkflowRow(workflow: $0) }.padding(.bottom, 30)
		}
		if !lately.isEmpty {
			SectionLabel(text: "Lately").padding(.bottom, 6)
			ForEach(lately, id: \.day) { day, runs in
				Text(Times.calendar.isDateInToday(day) ? "Today" : Times.day(day)).font(.ui(13, .semibold)).padding(.horizontal, 8).padding(.top, 6).padding(.bottom, 2)
				ForEach(runs) { LateRow(workflow: $0.workflow, run: $0.run) }
			}
		}
	}
}

// Where the person says what a new workflow should do. The agent draws it in a session of its own.
private struct WorkflowMaker: View {
	@Environment(AppModel.self) private var app
	// Over the list it can be put away. Someone without a workflow always has it.
	let closes: Bool
	@FocusState private var writing: Bool
	@State private var choosing = false

	var body: some View {
		@Bindable var workflows = app.workflows!
		let projects = app.projects.filter { !$0.archived }, project = projects.first { $0.id == workflows.target }
		let empty = workflows.idea.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
		VStack(alignment: .leading, spacing: 8) {
			TextField("What should happen, and when?", text: $workflows.idea, prompt: Text("What should happen, and when?").foregroundStyle(Th.ink3), axis: .vertical)
				.textFieldStyle(.plain).font(.text()).lineLimit(2 ... 10)
				.focused($writing)
				.onSubmit { Task { await workflows.make() } }
				.padding(.trailing, 9)
				.accessibilityIdentifier("describe-workflow")
			HStack(spacing: 4) {
				if !projects.isEmpty {
					Button { choosing.toggle() } label: {
						HStack(spacing: 6) {
							Icon(name: "folder")
							Text(project?.name ?? "No project").lineLimit(1)
							Icon(name: "chevron-down", size: 14).foregroundStyle(Th.ink3)
						}
					}
					.buttonStyle(.chip(active: choosing))
					.accessibilityLabel("Project: \(project?.name ?? "none")")
					.accessibilityIdentifier("workflow-project")
					.popover(isPresented: $choosing, attachmentAnchor: .chipStart, arrowEdge: .chipMenu) {
						ProjectChoices(projects: projects, chosen: project?.id) { workflows.target = $0; choosing = false; write() }.paperMenu()
					}
				}
				Spacer(minLength: 0)
				if closes {
					Button { workflows.describing = false } label: { Icon(name: "x") }
						.buttonStyle(.mark(size: Th.row)).help("Close (Esc)").accessibilityLabel("Close")
				}
				Button { Task { await workflows.make() } } label: { Icon(name: "arrow-up", size: 16, weight: 2.4) }
					.buttonStyle(ActStyle(stop: false))
					.disabled(empty || workflows.beginning)
					.help("Send (Return)").accessibilityLabel("Send")
					.accessibilityIdentifier("make-workflow")
			}
			.padding(.leading, -8)
		}
		.padding(.top, 14).padding(.trailing, 9).padding(.bottom, 9).padding(.leading, 18)
		.card(corner: Th.composerCorner, line: writing ? Th.blueMark.opacity(0.55) : Th.fillStrong)
		.background {
			RoundedRectangle(cornerRadius: Th.composerCorner, style: .continuous).fill(Th.surface)
				.shadow(color: .black.opacity(0.07), radius: 14, y: 5).shadow(color: .black.opacity(0.04), radius: 2, y: 1)
		}
		.animation(Th.ease(0.2), value: writing)
		.onKeyPress(.escape) {
			guard closes else { return .ignored }
			workflows.describing = false
			return .handled
		}
		.onAppear { if closes { write() } }
		.onChange(of: workflows.wanted) { write() }
	}

	// A moment later, when the field is there to take the keyboard.
	private func write() {
		DispatchQueue.main.async {
			writing = true
			#if os(macOS)
			// A Mac selects all of a field that gets the keyboard, and the next letter would replace the words.
			DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
				guard writing, let editor = NSApp.keyWindow?.firstResponder as? NSTextView else { return }
				editor.setSelectedRange(NSRange(location: (editor.string as NSString).length, length: 0))
			}
			#endif
		}
	}
}

private struct ProjectChoices: View {
	let projects: [Project]
	let chosen: String?
	let choose: (String?) -> Void

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			MenuLabel(text: "Where it works")
			// Only a long list scrolls, since that would cut the ring around the row with the keyboard.
			if projects.count < 8 { rows } else { ScrollView { rows.padding(3) }.frame(height: Th.row * 8.5) }
		}
	}

	private var rows: some View {
		VStack(spacing: 0) {
			ForEach(projects) { row($0.name, $0.id) }
			row("No project", nil)
		}
	}

	private func row(_ name: String, _ id: String?) -> some View {
		Button { choose(id) } label: {
			HStack(spacing: 6) {
				Text(name).font(.ui(13)).lineLimit(1)
				Spacer(minLength: 0)
				ChosenMark().opacity(id == chosen ? 1 : 0)
			}
		}
		.buttonStyle(.menuRow)
		.accessibilityAddTraits(id == chosen ? .isSelected : [])
	}
}

private extension AppModel {
	// A run opens its session, or its workflow when the session is gone.
	func openRun(_ run: Run, of workflow: Schedule) {
		if let session = run.session { Task { await openRun(session) } } else { showWorkflow(workflow.id, run: run.id) }
	}
}

// What a run is at, when that needs a word: working, waiting for the person, or stopped halfway.
private struct OutcomeMark: View {
	@Environment(AppModel.self) private var app
	let workflow: Schedule
	let run: Run

	var body: some View {
		if run.waits != nil { if app.workflows.asks(workflow, run) { RunMark(state: "waiting") } }
		else if ["running", "failed", "stopped"].contains(run.state) { RunMark(state: run.state) }
	}
}

private struct NeedRow: View {
	@Environment(AppModel.self) private var app
	let need: Workflows.Need

	var body: some View {
		HStack(spacing: 14) {
			RunMark(state: need.failed ? "failed" : "waiting")
			VStack(alignment: .leading, spacing: 1) {
				Text(need.title).font(.ui(14, .semibold)).fixedSize(horizontal: false, vertical: true)
				Text(need.detail).font(.ui(12.5)).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
			}
			Spacer(minLength: 0)
			Button(need.action) { if let run = need.run { app.openRun(run, of: need.workflow) } else { app.showWorkflow(need.workflow.id) } }
				.buttonStyle(.paper(.plain)).fixedSize()
				.accessibilityLabel("\(need.action): \(need.title)")
		}
		.padding(.leading, 16).padding(.trailing, 12).padding(.vertical, 12)
		.card()
		.accessibilityElement(children: .contain)
	}
}

private struct WorkflowRow: View {
	@Environment(AppModel.self) private var app
	let workflow: Schedule

	var body: some View {
		if let settings = workflow.settings {
			HStack(spacing: 4) {
				Button { app.showWorkflow(workflow.id) } label: {
					HStack(spacing: 13) {
						WhoMark(who: settings.starts?.who ?? "you")
						VStack(alignment: .leading, spacing: 1) {
							Text(settings.name).font(.ui(14, .medium)).lineLimit(1)
							Text([settings.starts?.text, app.projectName(settings.projectId), workflow.owner?.name ?? (settings.shared == true ? "Shared" : nil)].compactMap { $0 }.joined(separator: " · "))
								.font(.ui(11.5)).foregroundStyle(Th.ink3).lineLimit(1)
						}
						.layoutPriority(1)
						Spacer(minLength: 0)
						// A phone's row has room for the name, and what it did last is under Lately.
						let last = settings.on ? workflow.runs?.first.map { app.workflows.outcome(workflow, $0) } : "Off"
						if !Th.phone, let last { Text(last).font(.ui(11.5)).foregroundStyle(Th.ink3).lineLimit(1) }
					}
					.padding(.horizontal, 4).padding(.vertical, 6).frame(minHeight: 56)
				}
				.buttonStyle(.row)
				.accessibilityIdentifier("workflow-\(workflow.id)")
				if workflow.owner != nil {
					PersonMark(person: workflow.owner, size: 20).padding(.horizontal, 8)
				} else if workflow.startsItself {
					WorkflowSwitch(workflow: workflow, on: settings.on)
				}
			}
		}
	}
}

// Whether it starts by itself. Blue when on: the person turned it on.
private struct WorkflowSwitch: View {
	@Environment(AppModel.self) private var app
	let workflow: Schedule
	let on: Bool
	var words = false

	var body: some View {
		Toggle(isOn: Binding { on } set: { on in Task { await app.schedules.setOn(workflow.id, on) } }) {
			if words { Text(on ? "On" : "Off").foregroundStyle(Th.ink2) }
		}
		.toggleStyle(.paper)
		.accessibilityLabel("Let \(workflow.name) start by itself")
		.help(on ? "Starts by itself" : "Doesn’t start by itself")
	}
}

private struct LateRow: View {
	@Environment(AppModel.self) private var app
	let workflow: Schedule
	let run: Run

	var body: some View {
		Button { app.openRun(run, of: workflow) } label: {
			HStack(spacing: 12) {
				Text(Times.clock(run.at)).font(.ui(12)).monospacedDigit().foregroundStyle(Th.ink3).frame(width: 38, alignment: .leading)
				OutcomeMark(workflow: workflow, run: run)
				// A phone's row says under the outcome what the run was for.
				let layout = Th.phone ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 10))
				layout {
					Text(app.workflows.outcome(workflow, run)).font(.ui(13.5, .medium)).lineLimit(1).layoutPriority(1)
					if let title = run.title ?? (Th.phone ? workflow.name : nil) { Text(title).font(.ui(13)).foregroundStyle(Th.ink2).lineLimit(1) }
				}
				Spacer(minLength: 0)
				if !Th.phone { Text(workflow.name).font(.ui(12)).foregroundStyle(Th.ink3).lineLimit(1).frame(maxWidth: 180, alignment: .trailing) }
			}
			.padding(.horizontal, 8).padding(.vertical, 5).frame(minHeight: Th.phone ? 50 : 40)
		}
		.buttonStyle(.row(corner: Th.control))
	}
}

// ---- One workflow ----

struct WorkflowPlace: View {
	@Environment(AppModel.self) private var app
	let id: String
	@State private var width: CGFloat = 852
	// The steps whose details show.
	@State private var open: Set<String> = []

	var body: some View {
		let workflow = app.workflows.byId(id)
		// The runs stand beside the map where there is room for both.
		let beside = width >= 900
		ScrollViewReader { scroller in
			ScrollView {
				Group {
					if let workflow {
						VStack(alignment: .leading, spacing: 0) {
							head(workflow)
							if beside {
								HStack(alignment: .top, spacing: 40) {
									map(workflow)
									RunList(workflow: workflow) {}.frame(width: 272)
								}
							} else {
								map(workflow)
								RunList(workflow: workflow) { withAnimation(Th.ease(0.3)) { scroller.scrollTo("map", anchor: .top) } }.padding(.top, 28)
							}
						}
					} else if app.workflows.all != nil {
						VStack(alignment: .leading, spacing: 12) {
							Problem(text: "This workflow is gone.")
							Button("Show all workflows") { app.show(.workflows) }.buttonStyle(.paper(.plain))
						}
						.frame(maxWidth: 520, alignment: .leading)
					}
				}
				.frame(maxWidth: 1144, alignment: .leading)
				.padding(.horizontal, Th.gutter).padding(.top, Th.phone ? 12 : 20).padding(.bottom, 48)
				.frame(minWidth: 0, maxWidth: .infinity)
				.onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = max(0, min($0 - 2 * Th.gutter, 1144)) }
			}
			.dismissingKeyboard()
		}
		.onPaper()
		.paperBar()
		.navigationTitle(workflow?.name ?? "Workflow")
		.navigationSubtitle(app.projectName((workflow?.settings ?? workflow?.proposal?.settings)?.projectId) ?? "Workflow")
		.toolbar {
			if let workflow, let settings = workflow.settings, workflow.owner == nil {
				ToolbarItem(placement: .primaryAction) {
					let team = app.projects.first { $0.id == settings.projectId && $0.isTeam }
					Menu {
						if let team {
							Toggle("Share with \(team.name)", isOn: Binding { settings.shared == true } set: { on in Task { await app.schedules.setShared(id, on) } })
							Divider()
						}
						Button("Delete Workflow…", role: .destructive) { Task { await app.schedules.delete(id) } }
					} label: { Label("Workflow", systemImage: "ellipsis") }
						.menuIndicator(.hidden)
						.help("Workflow options")
				}
			}
		}
	}

	private func head(_ workflow: Schedule) -> some View {
		let shown = (workflow.settings ?? workflow.proposal?.settings)!
		let layout = Th.phone ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(alignment: .center, spacing: 16))
		return layout {
			VStack(alignment: .leading, spacing: 5) {
				Headline(text: shown.name, size: Th.phone ? 28 : 38)
				Text(["Runs as \(workflow.owner?.name ?? "you") with \(app.meta(shown.model, shown.effort))", app.projectName(shown.projectId), workflow.owner == nil && shown.shared == true ? "Shared" : nil].compactMap { $0 }.joined(separator: " · "))
					.font(.ui(13)).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
			}
			.frame(maxWidth: .infinity, alignment: .leading)
			if let settings = workflow.settings, workflow.owner == nil {
				HStack(spacing: 8) {
					if workflow.startsItself { WorkflowSwitch(workflow: workflow, on: settings.on, words: true) }
					if Th.phone { Spacer(minLength: 0) }
					Button(settings.repeat.event == nil ? "Run now" : "Try it") { Task { await app.workflows.run(id) } }
						.buttonStyle(.paper(.plain))
						.disabled(app.workflows.starting.contains(id))
						.help(settings.repeat.event == nil ? "Start a run now" : "Runs it on the last one")
						.accessibilityIdentifier("run-workflow")
				}
				.padding(.leading, Th.phone ? -8 : 0)
			}
		}
		.padding(.bottom, 20)
	}

	private func map(_ workflow: Schedule) -> some View {
		VStack(alignment: .leading, spacing: 0) {
			// A change waits above the map it would replace, and a new workflow is the card itself.
			if let info = workflow.info, app.schedules.status(of: info) == .waiting { ProposalCard(info: info, place: .list, host: workflow.owner).padding(.bottom, 22) }
			if let settings = workflow.settings, let steps = settings.steps {
				let run = app.workflows.shownRun(of: workflow)
				MapHead(workflow: workflow, steps: steps, run: run, open: $open).padding(.bottom, 14).id("map")
				WorkflowMap(steps: steps, starts: settings.starts, counts: workflow.counts ?? [:], run: run.flatMap { app.workflows.fits(workflow, $0) ? $0 : nil }, open: $open)
				if workflow.owner == nil { AskField(id: id).padding(.top, 26) }
			}
		}
		.frame(maxWidth: .infinity, alignment: .leading)
	}
}

// What the map shows: how it went lately, or the one run it is lit for.
private struct MapHead: View {
	@Environment(AppModel.self) private var app
	let workflow: Schedule
	let steps: [FlowStep]
	let run: Run?
	@Binding var open: Set<String>

	var body: some View {
		HStack(spacing: 6) {
			if let run {
				let asks = app.workflows.asks(workflow, run)
				VStack(alignment: .leading, spacing: 1) {
					Text(run.title ?? Times.when(run.at)).font(.ui(13, .semibold)).foregroundStyle(Th.ink)
					Text([asks ? run.waits : app.workflows.outcome(workflow, run), app.workflows.fits(workflow, run) ? nil : "The steps were different then."].compactMap { $0 }.joined(separator: " · "))
				}
				.fixedSize(horizontal: false, vertical: true)
				Spacer(minLength: 0)
				if let session = run.session { Button(asks ? "Answer" : "Open run") { Task { await app.openRun(session) } }.buttonStyle(.paper(.quiet)).fixedSize() }
				Button { app.workflows.pick(nil, of: workflow.id) } label: { Icon(name: "x", size: 14) }
					.buttonStyle(.mark).help("Show all runs").accessibilityLabel("Show all runs")
			} else {
				let total = workflow.total ?? 0
				Text(total == 0 ? "It hasn’t run in the last 30 days." : "\(Words.plural(total, "run")) in the last 30 days.\(workflow.counts?.isEmpty == false ? " The numbers say how many went each way." : "")")
					.fixedSize(horizontal: false, vertical: true)
				Spacer(minLength: 0)
				MapDetails(steps: steps, open: $open).fixedSize()
			}
		}
		.font(.ui(13)).foregroundStyle(Th.ink2)
		.padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 6).frame(minHeight: 46)
		.background(Th.side, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
	}
}

// A click lights the way that run went, and another lets go of it.
private struct RunList: View {
	@Environment(AppModel.self) private var app
	let workflow: Schedule
	let picked: () -> Void
	// Nil until they chose. Before the first run, and when there is a problem, what arrived says more.
	@State private var chosen: Bool?

	var body: some View {
		let arrivals = chosen ?? (workflow.trouble != nil || app.workflows.runs(of: workflow).isEmpty)
		VStack(alignment: .leading, spacing: 0) {
			// One that waits for a service shows its runs, or everything the service sent it and why some started none.
			if let arrived = workflow.arrived, workflow.settings != nil {
				Picker("Show", selection: Binding { arrivals } set: { chosen = $0 }) {
					Text("Runs").tag(false)
					Text(workflow.trouble == nil ? "Arrived" : "Arrived, with a problem").tag(true)
				}
				.pickerStyle(.segmented).labelsHidden().padding(.bottom, 10)
				.accessibilityIdentifier("runs-or-arrived")
				if arrivals { ArrivedList(workflow: workflow, arrived: arrived, picked: picked) } else { list }
			} else { list }
		}
	}

	@ViewBuilder private var list: some View {
		let workflows = app.workflows!, runs = workflows.runs(of: workflow), shown = workflows.shownRun(of: workflow)?.id
		if workflow.settings != nil {
			VStack(alignment: .leading, spacing: 0) {
				if workflow.arrived == nil { SectionLabel(text: "Runs").padding(.horizontal, 10).padding(.bottom, 8) }
				if runs.isEmpty { Text("No runs yet.").font(.ui(12.5)).foregroundStyle(Th.ink3).padding(.horizontal, 10) }
				ForEach(runs) { run in
					Button {
						workflows.pick(run.id == shown ? nil : run.id, of: workflow.id)
						if run.id != shown { picked() }
					} label: {
						VStack(alignment: .leading, spacing: 1) {
							HStack(spacing: 8) {
								OutcomeMark(workflow: workflow, run: run)
								Text(run.title ?? Times.when(run.at)).font(.ui(13, .medium)).lineLimit(1)
							}
							Text([run.title == nil ? nil : Times.when(run.at), workflows.outcome(workflow, run)].compactMap { $0 }.joined(separator: " · ")).font(.ui(12)).foregroundStyle(Th.ink2).lineLimit(1)
						}
						.padding(.horizontal, 10).padding(.vertical, 9)
					}
					.buttonStyle(.row(active: run.id == shown, corner: Th.control))
					.accessibilityAddTraits(run.id == shown ? .isSelected : [])
				}
				if workflows.hasEarlier(workflow) {
					Button("Earlier runs") { Task { await workflows.loadEarlier(workflow) } }.buttonStyle(.chip).padding(.top, 4).padding(.leading, 2)
				}
			}
		}
	}
}

// What a service sent, the newest first. One that started a run lights it on the map, and another opens to what it said.
private struct ArrivedList: View {
	@Environment(AppModel.self) private var app
	let workflow: Schedule
	let arrived: [Arrival]
	let picked: () -> Void
	@State private var open: Int?
	@State private var payload: String?

	var body: some View {
		let shown = app.workflows.shownRun(of: workflow)?.id
		VStack(alignment: .leading, spacing: 0) {
			if let trouble = workflow.trouble {
				HStack(alignment: .firstTextBaseline, spacing: 8) {
					RunMark(state: "failed")
					Text(trouble).font(.ui(13)).fixedSize(horizontal: false, vertical: true)
				}
				.padding(.horizontal, 10).padding(.bottom, 10)
			}
			if let event = workflow.settings?.repeat, event.event == "webhook" {
				VStack(alignment: .leading, spacing: 4) {
					Text("\(event.from ?? "The service") sends events to an address of this workflow.")
						.font(.ui(12.5)).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 6)
					HStack(spacing: 4) {
						CopyWebhook(id: workflow.id, secret: false)
						if event.secret == nil { CopyWebhook(id: workflow.id, secret: true) }
					}
				}
				.padding(.horizontal, 6).padding(.top, 10).padding(.bottom, 6)
				.frame(maxWidth: .infinity, alignment: .leading)
				.background(Th.side, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
				.padding(.bottom, 8)
			}
			if arrived.isEmpty { Text("Nothing has arrived yet.").font(.ui(12.5)).foregroundStyle(Th.ink3).padding(.horizontal, 10) }
			ForEach(arrived) { item in
				let active = item.run.map { $0 == shown } ?? (item.id == open)
				Button { choose(item, active) } label: {
					VStack(alignment: .leading, spacing: 1) {
						Text(item.title ?? Times.when(item.at)).font(.ui(13, .medium)).lineLimit(1)
						Text([item.title == nil ? nil : Times.when(item.at), item.run == nil ? item.reason ?? "Waits to start" : "Started a run"].compactMap { $0 }.joined(separator: " · "))
							.font(.ui(12)).foregroundStyle(Th.ink2).lineLimit(item.id == open ? nil : 1).multilineTextAlignment(.leading)
					}
					.frame(maxWidth: .infinity, alignment: .leading)
					.padding(.horizontal, 10).padding(.vertical, 9)
				}
				.buttonStyle(.row(active: active, corner: Th.control))
				.accessibilityAddTraits(active ? .isSelected : [])
				if item.id == open, let payload {
					ScrollView { Text(payload).font(.mono(11.5)).lineSpacing(3).foregroundStyle(Th.ink2).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading).padding(10) }
						.frame(maxHeight: 320).fixedSize(horizontal: false, vertical: true)
						.background(Th.side, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
						.padding(.top, 4).padding(.bottom, 8)
				}
			}
		}
	}

	private func choose(_ item: Arrival, _ active: Bool) {
		open = nil
		payload = nil
		if let run = item.run {
			app.workflows.pick(active ? nil : run, of: workflow.id)
			if !active { picked() }
			return
		}
		guard !active else { return }
		open = item.id
		Task {
			let said = await app.workflows.payload(item.id, of: workflow.id)
			if open == item.id { payload = said }
		}
	}
}

// The address or the secret stays in the Worker until someone asks for it, and says so for a moment once copied.
private struct CopyWebhook: View {
	@Environment(AppModel.self) private var app
	let id: String
	let secret: Bool
	@State private var copied = false

	var body: some View {
		Button {
			Task {
				guard let text = await app.workflows.webhook(of: id, secret: secret) else { return }
				Clipboard.copy(text)
				copied = true
				try? await Task.sleep(for: .seconds(1.6))
				copied = false
			}
		} label: {
			HStack(spacing: 6) {
				Icon(name: copied ? "check" : "copy", size: 14)
				Text(copied ? "Copied" : secret ? "Copy secret" : "Copy address")
			}
		}
		.buttonStyle(.chip).fixedSize()
	}
}

// Changing a workflow is telling the agent, which answers with a card in a session of its own.
private struct AskField: View {
	@Environment(AppModel.self) private var app
	let id: String
	@State private var words = ""
	@State private var sending = false

	private var text: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

	var body: some View {
		HStack(alignment: .bottom, spacing: 8) {
			TextField("Tell the agent what to change", text: $words, axis: .vertical)
				.textFieldStyle(.plain).font(.text()).lineLimit(1 ... 6)
				.onSubmit(send)
				.padding(.vertical, 6)
				.accessibilityIdentifier("change-workflow")
			Button(action: send) { Icon(name: "arrow-up", size: 16, weight: 2.4) }
				.buttonStyle(ActStyle(stop: false))
				.disabled(text.isEmpty || sending)
				.help("Send (Return)").accessibilityLabel("Send")
		}
		.padding(.leading, 16).padding(.trailing, 8).padding(.vertical, 6)
		.card(corner: Th.composerCorner)
	}

	private func send() {
		guard !text.isEmpty, !sending else { return }
		sending = true
		Task {
			if await app.workflows.ask(id, text) { words = "" }
			sending = false
		}
	}
}
