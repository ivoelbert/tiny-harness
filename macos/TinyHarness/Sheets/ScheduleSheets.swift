// One schedule with its runs, and the form that makes or changes a schedule. Core/Schedules.swift holds the
// schedules and the form's rules (ScheduleForm).
import SwiftUI

// ---- One schedule, and its runs ----

struct ScheduleSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let id: String
	@State private var editing = false
	@State private var starting = false

	var body: some View {
		let schedules = app.schedules!
		let schedule = schedules.byId(id)
		Group {
			if let schedule, let settings = schedule.settings { page(schedule, settings) } else { Color.clear.frame(width: 520, height: 200) }
		}
		.toolbar {
			// A coworker's schedule is theirs to change.
			if schedule?.owner == nil {
				ToolbarItem(placement: .sheetAside) { Button("Delete…", role: .destructive) { Task { await schedules.delete(id) } } }
				ToolbarItem(placement: .cancellationAction) { Button("Edit…") { editing = true } }
			}
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
		.sheet(isPresented: $editing) {
			SheetStack { ScheduleEditor(schedule: schedule, form: ScheduleForm(app: app, schedule: schedule)) }
		}
		// A schedule deleted here or elsewhere takes its sheet along.
		.onChange(of: schedule?.settings == nil) { _, gone in if gone { dismiss() } }
		.task(id: id) {
			await schedules.openRuns(id)
			// The runs keep up while one is going.
			while !Task.isCancelled {
				try? await Task.sleep(for: .seconds(5))
				if schedules.runs?.contains(where: { $0.state == "running" }) == true { await schedules.loadRuns() }
			}
		}
		.onDisappear { schedules.closeRuns(id) }
	}

	private func page(_ schedule: Schedule, _ settings: ScheduleSettings) -> some View {
		let schedules = app.schedules!
		let meta = app.meta(settings.model, settings.effort)
		// The timezone is named only when the schedule keeps another one than the person is in.
		let mine = schedule.owner == nil
		let team = app.projects.first { $0.id == settings.projectId && $0.isTeam }
		// Why the next run would not start, which only its owner can change.
		let plan = app.provider(for: settings.model)?.plan
		let problem = !mine ? nil : plan.map { app.me?[$0]?.state == "connected" ? nil : "\(app.planName($0)) not connected" } ?? "Model unavailable"
		let facts = [schedule.owner.map { "\($0.name)’s" }, settings.when, Times.elsewhere(settings.timezone) ? Times.zoneName(settings.timezone) : nil, app.projectName(settings.projectId), meta, problem]
		return SheetPage(title: settings.name, lede: facts.compactMap { $0 }.joined(separator: " · "), width: 520) {
			Section {
				if mine, let team {
					Toggle(isOn: Binding { settings.shared == true } set: { on in Task { await schedules.setShared(id, on) } }) {
						Text("Share with \(team.name)")
						Text(settings.shared == true ? "Members can see this schedule and open its runs." : "Only you can see this schedule and its runs.")
					}
					.accessibilityIdentifier("schedule-shared")
				}
				if mine && schedule.elapsed != true {
					Toggle("Run on its schedule", isOn: Binding { settings.on } set: { on in Task { await schedules.setOn(id, on) } })
				}
				LabeledContent(settings.on && (schedule.next != nil || schedule.waits == true) ? "Next run" : "Runs", value: settings.on && schedule.next != nil ? Times.when(schedule.next ?? 0) : schedules.next(schedule)) 
				if mine {
					LabeledContent("Start a run now") {
						Button("Run Now") {
							starting = true
							Task {
								await schedules.run(id)
								starting = false
							}
						}
						.disabled(starting)
					}
				}
			}
			// What the agent asked to change, which the person answers here too.
			if let info = schedule.info, schedules.status(of: info) == .waiting {
				Section(info.remove ? "Deletion Proposed" : info.change ? "Change Proposed" : "Schedule Proposed") {
					// The sheet already shows what would be deleted.
					if !info.remove {
						LabeledContent("When", value: info.when)
						LabeledContent("Model", value: info.meta(in: app))
						Text(info.prompt).foregroundStyle(.secondary).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
					}
					LabeledContent("") {
						HStack {
							Button("Dismiss") { Task { await schedules.answer(info, start: false) } }
							Button(info.remove ? "Delete Schedule…" : info.change ? "Apply Change" : "Start Schedule", role: info.remove ? .destructive : nil) { Task { await schedules.answer(info, start: true) } }
						}
					}
				}
			}
			Section {
				DisclosureGroup("Prompt") {
					Text(settings.prompt).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
				}
			}
			Section("Runs") { runs(schedules) }
		}
	}

	@ViewBuilder private func runs(_ schedules: Schedules) -> some View {
		if let runs = schedules.runs {
			ForEach(runs) { RunRow(run: $0) }
			if runs.isEmpty { Text("No runs yet.").foregroundStyle(.secondary) }
			if schedules.moreRuns, let last = runs.last {
				Button("Earlier Runs") { Task { await schedules.loadRuns(before: last.at) } }.sheetLink()
			}
		} else if let error = schedules.runsError {
			SheetError(text: error)
		} else {
			ProgressView().controlSize(.small).frame(maxWidth: .infinity)
		}
	}
}

// One run: when it was due, and how it went. A run whose session is kept opens it.
private struct RunRow: View {
	@Environment(AppModel.self) private var app
	let run: Run

	var body: some View {
		let took = run.state != "running" ? run.startedAt.flatMap { start in run.endedAt.map { $0 - start } }.flatMap { $0 >= 1000 ? Words.duration($0) : nil } : nil
		let detail = [Schedules.stateNames[run.state] ?? run.state, run.reason ?? took].compactMap { $0 }.joined(separator: " · ")
		LabeledContent {
			HStack(spacing: 8) {
				Text(detail).lineLimit(1).truncationMode(.tail).help(detail)
				if let session = run.session {
					Button("Open") {
						app.sheet = nil
						Task { await app.openRun(session) }
					}
					.controlSize(.small)
					.accessibilityLabel("Open the run of \(Times.when(run.at))")
				}
			}
		} label: {
			HStack(spacing: 8) {
				RunMark(state: run.state)
				Text(Times.when(run.at))
			}
		}
	}
}

// ---- Making or changing a schedule ----

// The form on its own, as New Schedule opens it. A schedule made while one project's schedules show starts in that
// project.
struct ScheduleEditorSheet: View {
	@Environment(AppModel.self) private var app

	private var project: String? {
		if case .project(let id) = app.schedules.filter { return id }
		return nil
	}

	var body: some View {
		ScheduleEditor(schedule: nil, form: ScheduleForm(app: app, project: project))
	}
}

private struct ScheduleEditor: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let schedule: Schedule?
	@State var form: ScheduleForm
	@State private var connection: Sheet?
	@State private var error: String?
	@State private var saving = false
	@FocusState private var naming: Bool

	// A schedule keeps its project in the list even after the project was archived.
	private var projects: [Project] { app.projects.filter { !$0.archived || $0.id == schedule?.settings?.projectId } }

	var body: some View {
		SheetPage(title: schedule == nil ? "New Schedule" : "Edit Schedule", width: 520) {
			Section {
				SheetField("Name", text: $form.name, prompt: "Close stale issues", focus: $naming)
					.accessibilityIdentifier("schedule-name")
				Picker("Project", selection: $form.projectId) {
					Text("No Project").tag("")
					ForEach(projects) { Text($0.name).tag($0.id) }
				}
				if let team = form.team {
					Toggle(isOn: $form.shared) {
						Text("Share with \(team.name)")
						Text(form.shared ? "Members can see this schedule and open its runs." : "Only you can see this schedule and its runs.")
					}
					.accessibilityIdentifier("schedule-share")
				}
			}
			Section {
				TextEditor(text: $form.prompt)
					.font(.body)
					.frame(height: 96)
					.scrollContentBackground(.hidden)
					.overlay(alignment: .topLeading) {
						if form.prompt.isEmpty {
							Text("What each run should do, where, and what to reply with").foregroundStyle(.tertiary).padding(.leading, 5).allowsHitTesting(false)
						}
					}
					.accessibilityLabel("Prompt")
					.accessibilityIdentifier("schedule-prompt")
			} header: {
				Text("Prompt")
			} footer: {
				SheetNote(text: "Each run is a new session that starts with this message. It sees nothing of earlier runs.")
			}
			Section {
				Picker("When", selection: $form.kind) {
					Text("Once").tag(ScheduleForm.Kind.once)
					Text("Days").tag(ScheduleForm.Kind.days)
					Text("Hours").tag(ScheduleForm.Kind.hours)
					Text("Monthly").tag(ScheduleForm.Kind.month)
					Text("Event").tag(ScheduleForm.Kind.event)
				}
				.pickerStyle(.segmented)
				switch form.kind {
				case .once:
					DatePicker("Date", selection: $form.date, displayedComponents: .date)
						.environment(\.timeZone, TimeZone(identifier: form.timezone) ?? .current)
				case .days:
					// In the order of the person's week. A phone's row is the seven days and nothing else, each two
					// letters wide, so none is broken across lines.
					let days = HStack(spacing: Th.phone ? 2 : 4) {
						ForEach(Times.week, id: \.self) { day in
							Toggle(isOn: Binding { form.days.contains(day) } set: { on in
								if on { form.days.insert(day) } else { form.days.remove(day) }
							}) {
								Text((Times.dayNames[day] ?? day).prefix(Th.phone ? 2 : 3)).lineLimit(1).minimumScaleFactor(0.7).frame(maxWidth: Th.phone ? .infinity : nil)
							}
							.toggleStyle(.button)
							.font(Th.phone ? .subheadline : nil)
							.controlSize(Th.phone ? .small : .regular)
							.accessibilityLabel(Times.dayNames[day] ?? day)
						}
					}
					if Th.phone { days } else { LabeledContent("On") { days } }
				case .hours:
					Picker("Every", selection: $form.hours) {
						ForEach(Times.hourSteps, id: \.self) { Text($0 == 1 ? "Hour" : "\($0) hours").tag($0) }
					}
				case .month:
					SheetField("Day of the month", text: $form.monthDay, prompt: "1")
				case .event:
					Picker("Runs when", selection: $form.event) {
						ForEach(Times.events, id: \.0) { Text($0.1).tag($0.0) }
					}
					SheetField("Repository", text: $form.repo, prompt: "owner/repo").typedExactly()
					if form.event == "workflow_failed" {
						SheetField("Workflow", text: $form.workflow, prompt: "Any").typedExactly()
						SheetField("Branch", text: $form.branch, prompt: "Any").typedExactly()
					}
					if form.event == "issue_labeled" { SheetField("Label", text: $form.label, prompt: "agent").typedExactly() }
				}
				if form.kind != .event {
					SheetField(form.kind == .hours ? "First run of the day" : "At", text: $form.at, prompt: "09:00")
						.accessibilityIdentifier("schedule-at")
				}
			} footer: {
				SheetNote(text: form.kind == .event ? "Only people who can write to the repository start runs. You must be an admin."
					: "Times are on a 24-hour clock in \(Times.elsewhere(form.timezone) ? Times.zoneName(form.timezone) : "your timezone").")
			}
			Section {
				let models = app.newSessionModels
				let provider = app.provider(for: form.model)
				Picker("Model", selection: $form.model) {
					if provider == nil {
						Text(form.model.isEmpty ? "No models available" : "\(form.model) (unavailable)").tag(form.model).disabled(true)
					}
					ForEach(models, id: \.value) { Text($0.label).tag($0.value) }
				}
				if let provider, !provider.efforts.isEmpty {
					Picker("Effort", selection: $form.effort) {
						ForEach(provider.efforts, id: \.self) { Text(effortOption($0).name).tag($0) }
					}
				}
				if let plan = provider?.plan, app.me?[plan]?.state != "connected" {
					let action = app.me?[plan]?.state == "ended" ? "Reconnect" : "Connect"
					Button("\(action) \(app.planName(plan))…") { connection = .plan(plan) }
				}
			}
			if let error { Section { SheetError(text: error) } }
		}
		.toolbar {
			ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
			ToolbarItem(placement: .confirmationAction) { Button(schedule == nil ? "Create" : schedule?.elapsed == true ? "Reschedule" : "Save", action: submit).disabled(saving || form.model.isEmpty) }
		}
		.sheet(item: $connection) { SheetView(sheet: $0) }
		.onAppear { naming = true }
		.onChange(of: form.name) { if form.name.count > 64 { form.name = String(form.name.prefix(64)) } }
	}

	private func submit() {
		guard !saving else { return }
		let body: [String: Any]
		do { body = try form.body() } catch { return self.error = error.localizedDescription }
		saving = true
		error = nil
		Task {
			do {
				_ = try await app.schedules.save(schedule?.id, body)
				dismiss()
			} catch is SignedOut {
			} catch {
				self.error = error.localizedDescription
			}
			saving = false
		}
	}
}
