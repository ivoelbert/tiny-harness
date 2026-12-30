// Workflows in the window's main column: the tab with what needs the person, the workflows they have, and what those
// did lately, and one workflow's page with its map and runs. The agent writes the steps, so nothing here edits them:
// a change is something the person tells the agent. Core/Workflows.swift holds the rules.
import SwiftUI

struct WorkflowsPlace: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell

	var body: some View {
		let workflows = app.workflows!
		ScrollView {
			VStack(alignment: .leading, spacing: 0) {
				if let all = workflows.all {
					if all.isEmpty { examples } else { lists(workflows) }
				} else if let failed = workflows.failed {
					Problem(text: failed).padding(.bottom, 12)
					Button("Try again") { Task { await workflows.load() } }.buttonStyle(.paper(.plain))
				}
			}
			.frame(maxWidth: 844, alignment: .leading)
			.padding(.horizontal, Th.gutter).padding(.top, Th.phone ? 12 : 20).padding(.bottom, 48)
			.frame(maxWidth: .infinity)
		}
		.onPaper()
		.paperBar()
		.navigationTitle("Workflows")
		.toolbar {
			ToolbarItem(placement: .primaryAction) {
				Button { write("Make a workflow: ") } label: { Label("New Workflow", systemImage: "plus") }
					.help("Ask the agent for a new workflow")
					.accessibilityIdentifier("new-workflow")
			}
		}
		.task { await workflows.load() }
	}

	private func write(_ text: String) {
		app.draftWorkflow(text)
		shell.writing += 1
	}

	private var examples: some View {
		VStack(alignment: .leading, spacing: 8) {
			Text("Work that always goes the same way. Say what should happen and when, and the agent draws it for you to approve. For example:")
				.font(.ui(13)).lineSpacing(3).foregroundStyle(Th.ink2)
				.frame(maxWidth: 520, alignment: .leading).fixedSize(horizontal: false, vertical: true)
				.padding(.bottom, 10)
			ForEach(Workflows.examples, id: \.self) { text in
				Button { write(text) } label: {
					Text(text).font(.ui(14)).lineSpacing(3).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
						.frame(maxWidth: .infinity, alignment: .leading)
						.padding(.horizontal, 16).padding(.vertical, 13)
				}
				.buttonStyle(StepStyle())
			}
		}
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

	var body: some View {
		let workflows = app.workflows!, runs = workflows.runs(of: workflow), shown = workflows.shownRun(of: workflow)?.id
		if workflow.settings != nil {
			VStack(alignment: .leading, spacing: 0) {
				SectionLabel(text: "Runs").padding(.horizontal, 10).padding(.bottom, 8)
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
