// Projects in the window: the directory of them, and one project's page with its sessions. Both are paper. Creating
// and changing a project is a sheet (Sheets/ProjectEditorSheet.swift).
import SwiftUI

// A page of paper in the window's main column: its content in the conversation's column, scrolling under the toolbar.
struct PaperPage<Content: View>: View {
	@ViewBuilder let content: () -> Content

	var body: some View {
		ScrollView {
			VStack(alignment: .leading, spacing: 0) { content() }
				.frame(maxWidth: Th.column, alignment: .leading)
				.padding(.horizontal, Th.gutter).padding(.top, Th.phone ? 12 : 28).padding(.bottom, 32)
				.frame(maxWidth: .infinity)
		}
		.onPaper()
		.paperBar()
	}
}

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

// ---- The directory ----

struct ProjectsPlace: View {
	@Environment(AppModel.self) private var app

	var body: some View {
		let active = app.projects.filter { !$0.archived }
		let archived = app.projects.filter(\.archived)
		PaperPage {
			HStack(alignment: .firstTextBaseline) {
				Headline(text: "projects", size: Th.phone ? 26 : 40)
				Spacer(minLength: 16)
				// The one red action here: it makes something.
				Button { app.sheet = .projectEditor(nil) } label: {
					HStack(spacing: 8) {
						Icon(name: "plus", size: 16, weight: 2.2)
						Text("New project")
					}
				}
				.buttonStyle(.paper(.act))
				.accessibilityIdentifier("new-project")
			}
			.padding(.bottom, 20)
			if app.projects.isEmpty {
				Text("Group related sessions and give them their own repository and connections.")
					.font(.ui(14)).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
			}
			if !active.isEmpty { list(active) }
			if !archived.isEmpty {
				SectionLabel(text: "Archived").padding(.top, active.isEmpty ? 0 : 28).padding(.bottom, 6)
				list(archived)
			}
		}
		.navigationTitle("Projects")
		.navigationSubtitle("")
	}

	private func list(_ projects: [Project]) -> some View {
		PaperList(items: projects) { project in
			Button { app.show(.project(project.id)) } label: {
				HStack(spacing: 12) {
					Icon(name: "folder", size: 18).foregroundStyle(Th.ink2)
					VStack(alignment: .leading, spacing: 1) {
						Text(project.name).font(.ui(15, .medium)).lineLimit(1)
						if let owner = project.owner { Text("\(owner.name)’s").font(.ui(11.5)).foregroundStyle(Th.ink3).lineLimit(1) }
						if !project.repo.isEmpty { Text(project.repo).font(.mono(11.5)).foregroundStyle(Th.ink3).lineLimit(1).truncationMode(.middle) }
					}
					Spacer(minLength: 12)
					Text(Words.plural(app.sessions(in: project).count, "session")).font(.ui(12)).foregroundStyle(Th.ink3)
					Icon(name: "chevron-right", size: 14).foregroundStyle(Th.ink3)
				}
				.padding(.horizontal, 10).frame(minHeight: 52)
			}
			.buttonStyle(.row)
			.accessibilityIdentifier("project-\(project.id)")
		}
		.overlay(alignment: .top) { Th.line.frame(height: 1) }
		.overlay(alignment: .bottom) { Th.line.frame(height: 1) }
	}
}

// ---- One project ----

struct ProjectPlace: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	let id: String
	@State private var restoring = false

	var body: some View {
		if let project = app.projects.first(where: { $0.id == id }) {
			let rows = app.sessions(in: project)
			PaperPage {
				// A project's name keeps its case, and wraps whole rather than being cut.
				Headline(text: project.name, size: Th.phone ? 26 : 40)
				if !project.repo.isEmpty {
					HStack(spacing: 8) {
						Image("github").renderingMode(.template).resizable().scaledToFit().frame(width: 15, height: 15)
						Text(project.repo).lineLimit(1).truncationMode(.middle)
						Icon(name: "branch", size: 15)
						Text(project.branch).lineLimit(1).truncationMode(.middle)
					}
					.font(.ui(13)).foregroundStyle(Th.ink2)
					.padding(.top, 2)
					.help("\(project.repo) · \(project.branch)")
				}
				// On a phone, keep Secrets and Settings beside New session so the four pages fit on the next line.
				ViewThatFits(in: .horizontal) {
					ForEach([true, false], id: \.self) { marked in
						HStack(spacing: 4) {
							act(project)
							Spacer(minLength: 12)
							pages(project, marked: marked)
							settings(project, marked: marked)
						}
					}
					VStack(alignment: .leading, spacing: 12) {
						HStack(spacing: 4) {
							act(project)
							Spacer(minLength: 0)
							settings(project)
						}
						ViewThatFits(in: .horizontal) {
							HStack(spacing: 4) { pages(project) }
							HStack(spacing: 4) { pages(project, marked: false) }
						}
						.padding(.leading, -8)
					}
				}
				.padding(.top, 20).padding(.bottom, 28)
				SectionLabel(text: "Sessions").padding(.bottom, 6)
				if rows.isEmpty {
					Text(project.archived ? "No sessions." : "No sessions yet.").font(.ui(13)).foregroundStyle(Th.ink3).padding(.vertical, 10)
				} else {
					PaperList(items: rows) { row in
						Button { app.open(row.id) } label: {
							HStack(spacing: 10) {
								WorkMark(work: row.work)
								Text(Words.title(row.title)).font(.ui(14)).fontWeight(row.work == .unread ? .semibold : nil).lineLimit(1)
								Spacer(minLength: 12)
								Text(day(row.updatedAt)).font(.ui(12)).foregroundStyle(Th.ink3)
								MuteMark(row: row)
								OriginMark(row: row)
								AudienceMark(row: row, size: 16)
							}
							.padding(.horizontal, 10).frame(minHeight: 42)
						}
						.buttonStyle(.row)
						.contextMenu { SessionActions(app: app, row: row) }
					}
					.overlay(alignment: .top) { Th.line.frame(height: 1) }
					.overlay(alignment: .bottom) { Th.line.frame(height: 1) }
				}
			}
			.navigationTitle(project.name)
			.navigationSubtitle(project.archived ? "Archived project" : "Project")
		} else {
			// The project was deleted elsewhere while its page was open.
			Color.clear.onPaper().navigationTitle("Projects").onAppear { app.show(.projects, history: false) }
		}
	}

	// The one red action of a project's page.
	@ViewBuilder private func act(_ project: Project) -> some View {
		if project.archived {
			if project.owner == nil {
				Button("Restore project") { restore(project) }
					.buttonStyle(.paper(.act, busy: restoring))
					.disabled(restoring)
			}
		} else {
			Button { shell.newSession(app, in: project.id) } label: {
				HStack(spacing: 8) {
					Icon(name: "plus", size: 16, weight: 2.2)
					Text("New session")
				}
			}
			.buttonStyle(.paper(.act))
			.accessibilityIdentifier("new-session-here")
		}
	}

	// Without their pictures, all of them fit on one line.
	@ViewBuilder private func pages(_ project: Project, marked: Bool = true) -> some View {
		chip("People", marked ? "people" : nil) { app.sheet = .people(project.id) }
		chip("Schedules", marked ? "calendar" : nil) { app.showSchedules(.project(project.id)) }
		chip("Connections", marked ? "plug" : nil) { app.sheet = .connections(project.id) }
		chip("Channels", marked ? "hash" : nil) { app.sheet = .channels(project.id) }
	}

	@ViewBuilder private func settings(_ project: Project, marked: Bool = true) -> some View {
		chip("Secrets", marked ? "padlock" : nil) { app.sheet = .secrets(project.id) }
		if !project.archived { chip("Settings", marked ? "settings" : nil) { app.sheet = .projectEditor(project.id) } }
	}

	private func chip(_ title: String, _ icon: String?, action: @escaping () -> Void) -> some View {
		Button(action: action) {
			HStack(spacing: 6) {
				if let icon { Icon(name: icon, size: 16) }
				Text(title).fixedSize()
			}
		}
		.buttonStyle(.chip)
	}

	private func day(_ ms: Double) -> String {
		Date(timeIntervalSince1970: ms / 1000).formatted(.dateTime.month(.abbreviated).day())
	}

	// Restoring sends the project back as it was, only no longer archived.
	private func restore(_ project: Project) {
		restoring = true
		Task {
			do { _ = try await app.saveProject(project, project.fields.merging(["archived": false]) { $1 }) } catch { app.report(error) }
			restoring = false
		}
	}
}
