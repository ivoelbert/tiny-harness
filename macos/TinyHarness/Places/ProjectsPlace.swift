// The directory of projects. A project with sessions is a card with the few most worth a look, and the others are short
// rows. Each opens its page (ProjectPage.swift). Creating and changing a project is a sheet
// (Sheets/ProjectEditorSheet.swift).
import SwiftUI

// A list on paper: rows that act, with a hairline between neighbors.
struct PaperList<Item: Identifiable, Row: View>: View {
	let items: [Item]
	@ViewBuilder let row: (Item) -> Row

	var body: some View {
		VStack(spacing: 0) {
			ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
				if index > 0 { Th.line.frame(height: 1) }
				row(item)
			}
		}
	}
}

// Columns of one width, as many as fit, whose rows are as tall as their tallest. LazyVGrid leaves a short card short.
struct PaperGrid: Layout {
	let minimum: CGFloat
	var most = 2
	var spacing: CGFloat = 16
	var rowSpacing: CGFloat = 16

	private func columns(_ width: CGFloat) -> (count: Int, width: CGFloat) {
		let count = max(1, min(most, Int((width + spacing) / (minimum + spacing))))
		return (count, (width - spacing * CGFloat(count - 1)) / CGFloat(count))
	}

	private func heights(_ subviews: Subviews, _ columns: (count: Int, width: CGFloat)) -> [CGFloat] {
		stride(from: 0, to: subviews.count, by: columns.count).map { start in
			subviews[start ..< min(start + columns.count, subviews.count)].map { $0.sizeThatFits(ProposedViewSize(width: columns.width, height: nil)).height }.max() ?? 0
		}
	}

	func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
		let width = proposal.width ?? minimum
		let rows = heights(subviews, columns(width))
		return CGSize(width: width, height: rows.reduce(0, +) + rowSpacing * CGFloat(max(0, rows.count - 1)))
	}

	func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
		let columns = columns(bounds.width)
		var y = bounds.minY
		for (row, height) in heights(subviews, columns).enumerated() {
			for column in 0 ..< columns.count where row * columns.count + column < subviews.count {
				subviews[row * columns.count + column].place(at: CGPoint(x: bounds.minX + CGFloat(column) * (columns.width + spacing), y: y),
					proposal: ProposedViewSize(width: columns.width, height: height))
			}
			y += height + rowSpacing
		}
	}
}

struct ProjectsPlace: View {
	@Environment(AppModel.self) private var app

	var body: some View {
		let groups = app.projects.filter { !$0.archived }.map(app.group)
		let used = groups.filter { !$0.isEmpty }
		let quiet = groups.filter(\.isEmpty).compactMap(\.project)
		let archived = app.projects.filter(\.archived)
		ScrollView {
			VStack(alignment: .leading, spacing: 0) {
				HStack(spacing: 16) {
					Headline(text: "projects", size: Th.phone ? 28 : 40)
					Spacer(minLength: 0)
					Button { app.sheet = .projectEditor(nil) } label: {
						HStack(spacing: 8) {
							Icon(name: "plus", size: 16, weight: 2.2)
							Text("New project")
						}
					}
					.buttonStyle(.paper(.plain))
					.accessibilityIdentifier("new-project")
				}
				.padding(.bottom, Th.phone ? 16 : 20)
				if app.projects.isEmpty {
					Text("Group related sessions and give them their own repository and connections.")
						.font(.ui(14)).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
				}
				if !used.isEmpty {
					PaperGrid(minimum: 340) { ForEach(used) { group in if let project = group.project { ProjectCard(project: project, group: group) } } }
				}
				if !quiet.isEmpty {
					if !used.isEmpty { SectionLabel(text: "No sessions yet").padding(.top, 32).padding(.bottom, 8) }
					rows(quiet)
				}
				if !archived.isEmpty {
					SectionLabel(text: "Archived").padding(.top, used.isEmpty && quiet.isEmpty ? 0 : 32).padding(.bottom, 8)
					rows(archived)
				}
			}
			.frame(maxWidth: ProjectColumns.widest, alignment: .leading)
			.padding(.horizontal, Th.gutter).padding(.top, Th.phone ? 12 : 28).padding(.bottom, Th.phone ? 32 : 64)
			.frame(maxWidth: .infinity)
		}
		.onPaper()
		.paperBar()
		.navigationTitle("Projects")
		.navigationSubtitle("")
	}

	// Their words stand on the page's edge, and the fill of a row a little outside it.
	private func rows(_ projects: [Project]) -> some View {
		PaperGrid(minimum: 340, rowSpacing: 2) {
			ForEach(projects) { project in
				ProjectLink(project: project, emblem: 32, corner: 10) {
					Text(project.name).font(.ui(14, .medium))
				}
				.overlay(alignment: .trailing) { if !project.archived { StartIn(project: project).padding(.trailing, 8) } }
			}
		}
		.padding(.horizontal, -8)
	}
}

// A project's emblem and name, which open its page.
private struct ProjectLink<Name: View>: View {
	@Environment(AppModel.self) private var app
	let project: Project
	let emblem: CGFloat
	let corner: CGFloat
	var people: [Person] = []
	@ViewBuilder let name: () -> Name

	var body: some View {
		let about = [project.owner.map { "\($0.name)’s" }, project.repo.isEmpty ? nil : project.repo].compactMap { $0 }.joined(separator: " · ")
		Button { app.showProject(project.id) } label: {
			HStack(spacing: 12) {
				ProjectMark(project: project, size: emblem)
				VStack(alignment: .leading, spacing: 1) {
					name().lineLimit(1)
					if !about.isEmpty { Text(about).font(.ui(12)).foregroundStyle(Th.ink3).lineLimit(1).truncationMode(.middle) }
				}
				Spacer(minLength: 0)
				if !people.isEmpty { PeopleMarks(others: people) }
			}
			.padding(.leading, 8).padding(.trailing, Th.chip + 16)
			.frame(minHeight: emblem + 20)
		}
		.buttonStyle(.row(corner: corner))
		.accessibilityIdentifier("project-\(project.id)")
	}
}

private struct StartIn: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	let project: Project

	var body: some View {
		Button { shell.newSession(app, in: project.id) } label: { Icon(name: "compose", size: 17) }
			.buttonStyle(.mark)
			.help("New session in \(project.name)")
			.accessibilityLabel("New session in \(project.name)")
			.accessibilityIdentifier("new-session-\(project.id)")
	}
}

private struct ProjectCard: View {
	@Environment(AppModel.self) private var app
	let project: Project
	let group: SessionGroup

	var body: some View {
		VStack(alignment: .leading, spacing: 4) {
			ProjectLink(project: project, emblem: 44, corner: 9, people: app.others(in: project)) {
				Text(project.name).font(.jost(22, 700)).tracking(-0.55)
			}
			.overlay(alignment: .trailing) { StartIn(project: project).padding(.trailing, 8) }
			VStack(spacing: 0) {
				ForEach(group.glance(3)) { family in SessionLink(row: family.session, work: family.work(folded: true)) }
			}
		}
		.padding(8)
		.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
		.card()
		.accessibilityElement(children: .contain)
	}
}

// A session where there is room to read it: its mark, its name, when it was last written in, and whose it is.
struct SessionLink: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow
	let work: SessionRow.Work?
	// Room at the end for the button that folds its threads.
	var folds = false

	var body: some View {
		Button { app.open(row.id) } label: {
			HStack(spacing: 10) {
				WorkMark(work: work)
				Text(Words.title(row.title)).font(.ui(13.5)).fontWeight(work == .unread ? .semibold : nil).lineLimit(1)
				Spacer(minLength: 12)
				Text(Times.brief(row.updatedAt)).font(.ui(12)).monospacedDigit().foregroundStyle(Th.ink3).fixedSize()
				MuteMark(row: row)
				OriginMark(row: row)
				AudienceMark(row: row, size: 16)
			}
			.padding(.leading, 10).padding(.trailing, folds ? Th.chip + 14 : 10).frame(minHeight: Th.listRow)
		}
		.buttonStyle(.row(corner: Th.control))
		.contextMenu { SessionActions(app: app, row: row) }
		.help(row.help)
		.accessibilityIdentifier("open-\(row.id)")
	}
}
