// Find, as the page's finder (public/projects.js, find): every project and session by name (⌘K), a project for a new
// session, another project for the new session being written, or another project to move a session to.
import SwiftUI

struct FinderSheet: View {
	@Environment(AppModel.self) private var app
	let mode: FinderMode
	@State private var query = ""
	@State private var chosen = 0
	@FocusState private var focused: Bool

	private enum Item: Identifiable {
		case project(Project?)
		case session(SessionRow)
		var id: String {
			switch self {
			case .project(let project): "p:\(project?.id ?? "")"
			case .session(let row): "s:\(row.id)"
			}
		}
	}

	private var starting: Bool { mode == .new || mode == .change }
	private var moving: SessionRow? { mode == .move ? app.sessions.first { $0.id == app.moving } : nil }
	private var placeholder: String { mode == .move ? "Move to project…" : starting ? "Choose a project" : "Find projects and sessions" }

	private var results: (projects: [Project?], sessions: [SessionRow]) {
		let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
		let matches = { (text: String) in needle.isEmpty || text.lowercased().contains(needle) }
		var projects: [Project?] = app.projects.filter { p in
			matches(p.name) && (mode == .all || !p.archived) && !(mode == .move && p.id == moving?.projectId)
		}
		if mode != .all, matches("No project"), !(mode == .move && moving?.projectId == nil) { projects.append(nil) }
		if starting {
			let current = app.current.projectId
			projects.sort { a, b in (a?.id == current ? 1 : 0) > (b?.id == current ? 1 : 0) }
		}
		guard mode == .all else { return (projects, []) }
		let sessions = app.sessions.filter { row in
			!row.run && matches("\(app.projects.first { $0.id == row.projectId }?.name ?? "") \(Words.title(row.title))")
		}
		return (projects, sessions)
	}

	var body: some View {
		let (projects, sessions) = results
		let items = projects.map(Item.project) + sessions.map(Item.session)
		DialogCard {
			VStack(alignment: .leading, spacing: 0) {
				HStack(spacing: 10) {
					Icon(name: "search", size: 18).foregroundStyle(Th.ink3)
					TextField("", text: $query, prompt: Text(placeholder).foregroundStyle(Th.ink3))
						.textFieldStyle(.plain).font(.jost(17))
						.autocorrectionDisabled()
						.focused($focused)
						.onSubmit { if items.indices.contains(chosen) { pick(items[chosen]) } }
						.onKeyPress(.downArrow) { move(1, items.count); return .handled }
						.onKeyPress(.upArrow) { move(-1, items.count); return .handled }
					CloseButton { app.dialog = nil }
				}
				.padding(.leading, 18).padding(.trailing, 14).padding(.top, 26).padding(.bottom, 8)
				if mode == .move {
					Text("The session keeps its files and original connections.")
						.font(.jost(14)).foregroundStyle(Th.ink2).padding(.horizontal, 18).padding(.bottom, 8)
				}
				ScrollViewReader { scroller in
					ScrollView {
						VStack(alignment: .leading, spacing: 0) {
							if !projects.isEmpty { group(starting ? "New session in" : "Projects") }
							ForEach(Array(projects.enumerated()), id: \.offset) { index, project in
								ChoiceRow(selected: chosen == index) { pick(.project(project)) } label: {
									Icon(name: project == nil ? "terminal" : "folder").foregroundStyle(chosen == index ? Th.bg : Th.ink2)
									Text(project?.name ?? "No project").font(.jost(14.5, 500)).lineLimit(1).truncationMode(.tail)
									Spacer(minLength: 12)
									Text(detail(project)).font(.jost(12.5)).foregroundStyle(chosen == index ? Th.bg.opacity(0.75) : Th.ink3)
										.lineLimit(1).truncationMode(.middle)
								}
								.id(index)
								.onHover { if $0 { chosen = index } }
							}
							if !sessions.isEmpty { group("Sessions") }
							ForEach(Array(sessions.enumerated()), id: \.element.id) { offset, row in
								let index = projects.count + offset
								ChoiceRow(selected: chosen == index) { pick(.session(row)) } label: {
									Text(Words.title(row.title)).font(.jost(14.5, 500)).lineLimit(1).truncationMode(.tail)
									Spacer(minLength: 12)
									Text(app.projects.first { $0.id == row.projectId }?.name ?? "").font(.jost(12.5))
										.foregroundStyle(chosen == index ? Th.bg.opacity(0.75) : Th.ink3).lineLimit(1)
								}
								.id(index)
								.onHover { if $0 { chosen = index } }
							}
							if items.isEmpty {
								Text("No matches. Try another name.").font(.jost(14)).foregroundStyle(Th.ink3)
									.padding(.horizontal, 10).padding(.vertical, 14)
							}
						}
						.padding(.horizontal, 18).padding(.bottom, 14)
					}
					.frame(maxHeight: 420)
					.fixedSize(horizontal: false, vertical: true)
					.onChange(of: chosen) { scroller.scrollTo(chosen) }
				}
				if starting {
					Rectangle().fill(Th.line).frame(height: 1)
					ChoiceRow(selected: false) { app.newProject(named: String(query.trimmingCharacters(in: .whitespaces).prefix(64)), carry: mode == .change) } label: {
						Icon(name: "plus")
						Text("New project").font(.jost(14.5, 500))
					}
					.padding(.horizontal, 8).padding(.vertical, 6)
				}
			}
		}
		.onAppear { focused = true }
		.onChange(of: query) { chosen = 0 }
	}

	private func group(_ title: String) -> some View {
		Text(title).font(.jost(12.5, 600)).foregroundStyle(Th.ink3)
			.padding(.horizontal, 10).padding(.top, 12).padding(.bottom, 4)
	}

	private func detail(_ project: Project?) -> String {
		guard let project else { return "" }
		if project.archived { return "Archived" }
		if starting && app.hasBlankDraft(project.id) { return "Draft" }
		return project.repo
	}

	private func move(_ by: Int, _ count: Int) {
		guard count > 0 else { return }
		chosen = (chosen + by + count) % count
	}

	private func pick(_ item: Item) {
		app.dialog = nil
		switch item {
		case .session(let row): app.open(row.id)
		case .project(let project):
			if let moving { Task { await app.move(moving.id, to: project?.id) } }
			else if starting { app.fresh(project?.id, carry: mode == .change) }
			else if let project { app.dialog = .project(project.id) }
		}
	}
}
