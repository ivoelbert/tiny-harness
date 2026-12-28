// One project's page, which is a new session in it: the name and where its sessions start, the composer, the sessions
// and artifacts that are there, and what the project has set up. Session/SessionPlace.swift shows it until the first
// message is sent.
import SwiftUI

// The name across the page, and under it the work with the setup beside it, or below where the two don't fit.
struct ProjectColumns: Layout {
	static let facts: CGFloat = 264
	static let gap: CGFloat = 48
	static let widest = Th.column + gap + facts

	private struct Plan { var width, main, facts, gap: CGFloat; var beside: Bool }

	private func plan(_ width: CGFloat) -> Plan {
		guard width >= 700 else { return Plan(width: min(width, Th.column), main: min(width, Th.column), facts: min(width, Th.column), gap: 30, beside: false) }
		let narrow = width < 860
		let facts = narrow ? 224 : Self.facts, gap: CGFloat = narrow ? 32 : Self.gap
		let main = min(Th.column, width - gap - facts)
		return Plan(width: main + gap + facts, main: main, facts: facts, gap: gap, beside: true)
	}

	private func height(_ view: LayoutSubview, _ width: CGFloat) -> CGFloat { view.sizeThatFits(ProposedViewSize(width: width, height: nil)).height }

	func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
		let plan = plan(proposal.width ?? Self.widest)
		let head = height(subviews[0], plan.width), main = height(subviews[1], plan.main), facts = height(subviews[2], plan.facts)
		return CGSize(width: plan.width, height: head + (plan.beside ? max(main, facts) : main + plan.gap + facts))
	}

	func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
		let plan = plan(proposal.width ?? Self.widest)
		let head = height(subviews[0], plan.width)
		subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(width: plan.width, height: nil))
		let top = CGPoint(x: bounds.minX, y: bounds.minY + head)
		subviews[1].place(at: top, proposal: ProposedViewSize(width: plan.main, height: nil))
		let facts = plan.beside ? CGPoint(x: top.x + plan.main + plan.gap, y: top.y) : CGPoint(x: top.x, y: top.y + height(subviews[1], plan.main) + plan.gap)
		subviews[2].place(at: facts, proposal: ProposedViewSize(width: plan.facts, height: nil))
	}
}

struct ProjectPage: View {
	@Environment(AppModel.self) private var app
	let project: Project
	let session: SessionModel
	@Binding var typing: Bool

	var body: some View {
		ScrollView {
			ProjectColumns {
				ProjectHead(project: project, session: session).padding(.bottom, Th.phone ? 18 : 24)
				VStack(alignment: .leading, spacing: 0) {
					if !project.archived { write }
					ProjectSessions(project: project)
				}
				ProjectFacts(project: project)
			}
			.padding(.horizontal, Th.gutter).padding(.top, Th.phone ? 12 : 28).padding(.bottom, Th.phone ? 32 : 64)
			.frame(maxWidth: .infinity)
		}
		.dismissingKeyboard()
		.scrollEdgeEffectStyle(.hard, for: .top)
		.task(id: project.id) {
			async let setup: Void = app.loadSetup(of: project.id)
			async let artifacts: Void = app.artifacts.load()
			_ = await (setup, artifacts)
		}
		// Secrets and channels change in a sheet over the page.
		.onChange(of: app.sheet) { if app.sheet == nil { Task { await app.loadSetup(of: project.id) } } }
		.accessibilityIdentifier("project-page")
	}

	@ViewBuilder private var write: some View {
		if let error = session.checkoutError { CheckoutError(session: session, text: error).padding(.bottom, 12) }
		if session.models.isEmpty {
			Text("No models are available for this account.").font(.ui(13)).foregroundStyle(Th.ink2)
		} else {
			Composer(session: session, focused: $typing, flush: true)
		}
	}
}

private struct ProjectHead: View {
	@Environment(AppModel.self) private var app
	let project: Project
	let session: SessionModel
	@State private var restoring = false

	var body: some View {
		let emblem: CGFloat = Th.phone ? 56 : 84
		let ready = project.archived || app.waiting(for: session).isEmpty ? [] : app.readySteps(for: session)
		VStack(alignment: .leading, spacing: 0) {
			HStack(spacing: Th.phone ? 14 : 20) {
				if app.manages(project) && !project.archived {
					Button { app.sheet = .projectEditor(project.id) } label: { ProjectMark(project: project, size: emblem, grounded: false) }
						.buttonStyle(EmblemStyle(size: emblem, covered: project.icon != nil))
						.help("Change the icon")
						.accessibilityLabel("Change the icon")
						.accessibilityIdentifier("project-emblem")
				} else {
					ProjectMark(project: project, size: emblem)
				}
				VStack(alignment: .leading, spacing: Th.phone ? 4 : 8) {
					// A project's name keeps its case, and wraps whole rather than being cut.
					Text(project.name).font(.jost(Th.phone ? 30 : 46, 700)).tracking(Th.phone ? -1.05 : -1.8).lineHeight(.exact(points: Th.phone ? 32 : 48))
						.textRenderer(WholeLetters(room: Th.phone ? 10 : 16))
						.fixedSize(horizontal: false, vertical: true)
						.accessibilityAddTraits(.isHeader)
					if let setup = session.setup, !setup.repo.isEmpty { StartingPoint(setup: setup, fixed: project.archived) }
				}
			}
			if project.archived {
				HStack(spacing: 16) {
					Text("This project is archived. Its sessions stay here to read.").font(.ui(13)).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
					Spacer(minLength: 0)
					// Only its owner can bring it back.
					if project.owner == nil {
						Button("Restore project", action: restore)
							.buttonStyle(.paper(.act, busy: restoring)).fixedSize().disabled(restoring)
							.accessibilityIdentifier("restore-project")
					}
				}
				.padding(.vertical, 14).padding(.horizontal, 16).card().padding(.top, 24)
			} else if session.planUnavailable && !session.models.isEmpty {
				PlanGone(session: session).padding(.top, 16)
			} else if !ready.isEmpty {
				ReadyCard(session: session, steps: ready).padding(.top, 24)
			}
		}
		.frame(maxWidth: .infinity, alignment: .leading)
	}

	// Restoring sends the project back as it was, only no longer archived.
	private func restore() {
		restoring = true
		Task {
			do { _ = try await app.saveProject(project, project.fields.merging(["archived": false]) { $1 }) } catch { app.report(error) }
			restoring = false
		}
	}
}

// Where the session starts, which opens the starting point to change the branch.
private struct StartingPoint: View {
	@Environment(AppModel.self) private var app
	let setup: (repo: String, branch: String)
	let fixed: Bool

	var body: some View {
		Group {
			if fixed { words.font(.ui(12.5, .medium)).lineLimit(1).foregroundStyle(Th.ink2).frame(height: Th.chip) } else {
				Button { app.sheet = .settings } label: { words }
					.buttonStyle(.chip(tone: Th.ink2))
					.padding(.leading, -8)
					.accessibilityIdentifier("starting-point")
			}
		}
		.help("Starting point: \(setup.repo) · \(setup.branch)")
	}

	private var words: some View {
		HStack(spacing: 6) {
			Image("github").renderingMode(.template).resizable().frame(width: 14, height: 14)
			Text(setup.repo).truncationMode(.middle)
			if !setup.branch.isEmpty {
				Icon(name: "branch", size: 14).foregroundStyle(Th.ink3).padding(.leading, 4)
				Text(setup.branch).font(.ui(12.5, .semibold)).truncationMode(.middle)
			}
			if !fixed { Icon(name: "chevron-down", size: 13).foregroundStyle(Th.ink3) }
		}
	}
}

// ---- What is there ----

private struct ProjectSessions: View {
	@Environment(AppModel.self) private var app
	let project: Project

	var body: some View {
		let group = app.group(of: project)
		let artifacts = (app.artifacts.all ?? []).filter { $0.projectId == project.id }
		let room = Th.phone ? 2 : 3
		VStack(alignment: .leading, spacing: 30) {
			if !group.isEmpty {
				VStack(alignment: .leading, spacing: 6) {
					SectionLabel(text: "Sessions")
					VStack(spacing: 0) {
						// Older sessions fold away only behind newer ones.
						rows(group.families.isEmpty ? group.older : group.families)
						if !group.families.isEmpty && !group.older.isEmpty { older(group) }
					}
					.padding(.horizontal, -10)
				}
			}
			if !artifacts.isEmpty {
				VStack(alignment: .leading, spacing: 10) {
					HStack {
						SectionLabel(text: "Artifacts")
						Spacer(minLength: 0)
						if artifacts.count > room {
							Button("Show all") {
								app.artifacts.filter = .project(project.id)
								app.show(.artifacts)
							}
							.font(.ui(12)).buttonStyle(.paperLink)
						}
					}
					PaperGrid(minimum: 120, most: room) { ForEach(artifacts.prefix(room)) { ArtifactTile(artifact: $0, filed: true) } }
				}
			}
		}
		.frame(maxWidth: .infinity, alignment: .leading)
		.padding(.top, project.archived || (group.isEmpty && artifacts.isEmpty) ? 0 : 30)
	}

	private func rows(_ families: [Family]) -> some View {
		// Every row leaves the room, so the times stay in one column.
		let folds = families.contains { !$0.threads.isEmpty }
		return ForEach(families) { family in
			let folded = app.isFolded(family)
			SessionLink(row: family.session, work: family.work(folded: !family.threads.isEmpty && folded), folds: folds)
				.overlay(alignment: .trailing) {
					if !family.threads.isEmpty {
						Button { app.fold(family.id, !folded) } label: { Icon(name: folded ? "chevron-right" : "chevron-down", size: 14) }
							.buttonStyle(.mark).padding(.trailing, 5)
							.help(folded ? "Show threads" : "Hide threads")
							.accessibilityLabel(folded ? "Show threads" : "Hide threads")
					}
				}
			if !folded {
				ForEach(family.threads) { SessionLink(row: $0, work: $0.work, folds: true).foregroundStyle(Th.ink2).padding(.leading, 20) }
			}
		}
	}

	@ViewBuilder private func older(_ group: SessionGroup) -> some View {
		let open = app.showsOlder(group)
		Button { if open { app.openOlder.remove(group.id) } else { app.openOlder.insert(group.id) } } label: {
			HStack(spacing: 10) {
				WorkMark(work: nil)
				Text("Older")
				Spacer(minLength: 0)
				Text("\(group.older.count)").font(.ui(12)).monospacedDigit()
				Icon(name: open ? "chevron-down" : "chevron-right", size: 14)
			}
			.font(.ui(13)).foregroundStyle(Th.ink3).padding(.horizontal, 10).frame(minHeight: Th.listRow)
		}
		.buttonStyle(.row(corner: Th.control))
		.accessibilityIdentifier("project-older")
		if open { rows(group.older) }
	}
}

// ---- What is set up ----

private struct ProjectFacts: View {
	@Environment(AppModel.self) private var app
	let project: Project

	private static let icons: [ProjectFact.Kind: String] = [.people: "people", .schedules: "calendar", .connections: "plug", .channels: "hash", .secrets: "padlock", .settings: "settings"]

	var body: some View {
		VStack(alignment: .leading, spacing: 6) {
			SectionLabel(text: "In this project")
			VStack(spacing: 0) {
				ForEach(app.facts(of: project)) { fact in
					Button { open(fact.kind) } label: { line(fact) }
						.buttonStyle(.row(corner: 10))
						.accessibilityElement(children: .ignore)
						.accessibilityLabel(fact.title).accessibilityValue(fact.value)
						.accessibilityAddTraits(.isButton)
						.accessibilityIdentifier("project-\(fact.kind.rawValue)")
				}
			}
			.padding(.horizontal, -10)
		}
		.frame(maxWidth: .infinity, alignment: .leading)
	}

	private func line(_ fact: ProjectFact) -> some View {
		HStack(alignment: .top, spacing: 11) {
			Icon(name: Self.icons[fact.kind] ?? "info", size: 16).foregroundStyle(Th.ink2).padding(.top, 2)
			VStack(alignment: .leading, spacing: 1) {
				Text(fact.title).font(.ui(13, .medium))
				// Its place is kept while the Worker answers, so no row moves.
				Text(fact.value.isEmpty ? " " : fact.value).font(.ui(12.5)).foregroundStyle(fact.empty ? Th.ink3 : Th.ink2)
			}
			.lineLimit(1)
			Spacer(minLength: 0)
			if fact.kind == .people && project.isTeam { PeopleMarks(others: app.others(in: project)) }
		}
		.padding(.horizontal, 10).frame(minHeight: 52)
		.help(fact.value)
	}

	private func open(_ kind: ProjectFact.Kind) {
		switch kind {
		case .people: app.sheet = .people(project.id)
		case .schedules: app.showSchedules(.project(project.id))
		case .connections: app.sheet = .connections(project.id)
		case .channels: app.sheet = .channels(project.id)
		case .secrets: app.sheet = .secrets(project.id)
		case .settings: app.sheet = .projectEditor(project.id)
		}
	}
}
