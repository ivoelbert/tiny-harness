// Projects, as the page's library, project editor, and repository picker (public/projects.js): the directory of
// projects, one project's page with its sessions, creating a project or changing its name, repository, and starting
// branch, archiving and restoring it, and choosing a GitHub repository. The page opens the editor over the library
// and the picker over the editor and hides the dialogs underneath. Here a dialog opened from another is drawn over it
// in the same stack, and the one beneath stays, invisible, so it keeps its place and what was typed into it.
import SwiftUI

// ---- The directory and a project's page ----

struct ProjectsSheet: View {
	@Environment(AppModel.self) private var app
	let projectId: String?
	// The project whose page is shown, or nil for the directory. Moving between them stays inside this sheet, so the
	// card changes in place instead of fading out and in again as another dialog.
	@State private var browsing: String?
	// The editor opened from here; a nil project inside it creates one.
	@State private var editing: Editing?
	@State private var saving = false

	private struct Editing: Equatable { let projectId: String? }

	init(projectId: String?) {
		self.projectId = projectId
		_browsing = State(initialValue: projectId)
	}

	private var shown: Project? { browsing.flatMap { id in app.projects.first { $0.id == id } } }

	var body: some View {
		ZStack {
			library
				.opacity(editing == nil ? 1 : 0)
				.allowsHitTesting(editing == nil)
				.disabled(editing != nil)
				.accessibilityHidden(editing != nil)
			if let editing {
				ProjectEditor(project: editing.projectId.flatMap { id in app.projects.first { $0.id == id } }, close: closeEditor) { saved in
					// As on the page, saving goes back to the project's page, or to the directory once it is archived.
					browsing = saved.archived ? nil : saved.id
					closeEditor()
				}
				.transition(.opacity.combined(with: .offset(y: 10)))
			}
		}
		.onChange(of: projectId) { browsing = projectId }
	}

	@ViewBuilder private var library: some View {
		let project = shown
		DialogCard {
			VStack(alignment: .leading, spacing: 0) {
				if let project {
					head(project)
				} else {
					directoryHead
					// The rule stays put while the list scrolls under it.
					Th.line.frame(height: 1).padding(.horizontal, 24).padding(.top, 2)
				}
				ScrollView {
					VStack(alignment: .leading, spacing: 0) {
						if let project { sessions(project) } else { directory }
					}
					.padding(.horizontal, 24).padding(.top, project == nil ? 0 : 4).padding(.bottom, 24)
				}
				.frame(maxHeight: 420)
				.fixedSize(horizontal: false, vertical: true)
				// Another page of the sheet starts at the top of its list.
				.id(project?.id ?? "")
			}
		}
	}

	// The directory's heading, with New project and Close on the same line.
	private var directoryHead: some View {
		HStack(spacing: 8) {
			Text("projects").font(.jost(30, 700)).tracking(-0.9)
			Spacer(minLength: 16)
			RedButton(title: "New project", icon: "plus") { openEditor(nil) }
			CloseButton { app.dialog = nil }
		}
		.padding(.leading, 24).padding(.trailing, 14).padding(.top, 30).padding(.bottom, 16)
	}

	@ViewBuilder private var directory: some View {
		if app.projects.isEmpty {
			Text("Group related sessions and give them their own repository and connections.")
				.font(.jost(14)).lineSpacing(3).foregroundStyle(Th.ink2)
				.fixedSize(horizontal: false, vertical: true)
				.padding(.top, 16)
		}
		ForEach([false, true], id: \.self) { archived in
			let group = app.projects.filter { $0.archived == archived }
			if !group.isEmpty {
				if archived { ListLabel(text: "Archived", first: !app.projects.contains { !$0.archived }) }
				ForEach(Array(group.enumerated()), id: \.element.id) { index, project in
					let count = app.sessions.filter { $0.projectId == project.id && !$0.run && $0.parentId == nil }.count
					LibraryRow(icon: "folder", title: project.name, detail: Words.plural(count, "session"), chevron: true, divided: index > 0) {
						browse(project.id)
					}
				}
			}
		}
	}

	private func head(_ project: Project) -> some View {
		VStack(alignment: .leading, spacing: 0) {
			HStack(alignment: .top, spacing: 16) {
				VStack(alignment: .leading, spacing: 0) {
					Chip(title: "projects", icon: "chevron-left", dim: true) { browse(nil) }
						.padding(.leading, -8).padding(.top, -6).padding(.bottom, 10)
					// A project's name keeps its case and wraps whole rather than being cut.
					Text(project.name).font(.jost(30, 700)).tracking(-0.9)
						.fixedSize(horizontal: false, vertical: true)
						.textSelection(.enabled)
					if !project.repo.isEmpty {
						HStack(spacing: 8) {
							GitHubMark()
							Text(project.repo).lineLimit(1).truncationMode(.tail)
							Icon(name: "branch")
							Text(project.branch).lineLimit(1).truncationMode(.tail)
						}
						.font(.jost(14)).foregroundStyle(Th.ink2)
						.padding(.top, 6)
						.help("\(project.repo) · \(project.branch)")
					}
				}
				.frame(maxWidth: .infinity, alignment: .leading)
				CloseButton { app.dialog = nil }.offset(x: 2, y: -4)
			}
			.padding(.leading, 24).padding(.trailing, 14).padding(.top, 30).padding(.bottom, 16)
			HStack(spacing: 8) {
				RedButton(title: project.archived ? "Restore project" : "New session", icon: project.archived ? nil : "plus") { start(project) }
					.disabled(saving)
				Spacer(minLength: 0)
				Chip(title: "Schedules", icon: "calendar") { app.showSchedules(.project(project.id)) }
				Chip(title: "Connections", icon: "plug") { app.dialog = .connections(project.id) }
				if !project.archived { Chip(title: "Settings", icon: "settings") { openEditor(project.id) } }
			}
			.padding(.horizontal, 24).padding(.bottom, 16)
		}
	}

	@ViewBuilder private func sessions(_ project: Project) -> some View {
		let rows = app.sessions.filter { $0.projectId == project.id && !$0.run && $0.parentId == nil }
		ListLabel(text: "Sessions", first: true)
		ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
			LibraryRow(title: Words.title(row.title), detail: app.hasDraft(row.id) ? "Draft" : day(row.updatedAt), running: row.running, divided: index > 0) {
				app.dialog = nil
				app.open(row.id)
			}
		}
		if rows.isEmpty { Note(text: "No sessions yet.") }
	}

	private func day(_ ms: Double) -> String {
		Date(timeIntervalSince1970: ms / 1000).formatted(.dateTime.month(.abbreviated).day())
	}

	private func browse(_ id: String?) { browsing = id }

	private func openEditor(_ id: String?) {
		withAnimation(Th.ease(0.2)) { editing = Editing(projectId: id) }
	}

	private func closeEditor() {
		withAnimation(Th.ease(0.2)) { editing = nil }
	}

	private func start(_ project: Project) {
		if project.archived { return restore(project) }
		app.dialog = nil
		app.fresh(project.id, carry: false)
	}

	// Restoring sends the project back as it was, only no longer archived. A failure here has no form to stand under.
	private func restore(_ project: Project) {
		saving = true
		let data = project.fields.merging(["archived": false]) { $1 }
		Task {
			do {
				let saved = try await app.saveProject(project, data)
				browsing = saved.id
			} catch is SignedOut {
			} catch {
				app.toast(error.localizedDescription, failed: true)
			}
			saving = false
		}
	}
}

// ---- Creating a project, or its settings ----

// The editor on its own, as Find's New project opens it. A project created here opens a new session in it at once,
// since a new session was what the person was choosing a project for.
struct ProjectEditorSheet: View {
	@Environment(AppModel.self) private var app
	let projectId: String?

	var body: some View {
		let project = projectId.flatMap { id in app.projects.first { $0.id == id } }
		ProjectEditor(project: project, name: projectId == nil ? app.newProjectName ?? "" : "", close: { app.dialog = nil }) { saved in
			app.dialog = nil
			if projectId == nil { app.fresh(saved.id, carry: app.newProjectCarry) }
		}
		// The name Find passed is used once; the editor keeps its own copy.
		.onAppear { app.newProjectName = nil }
	}
}

private struct ProjectEditor: View {
	@Environment(AppModel.self) private var app
	let project: Project?
	let close: () -> Void
	let done: (Project) -> Void
	@State private var name: String
	@State private var repo: String
	@State private var branch: String
	@State private var accountCheckout: Bool
	@State private var error: String?
	@State private var saving = false
	@State private var picking = false
	@FocusState private var naming: Bool

	init(project: Project?, name: String = "", close: @escaping () -> Void, done: @escaping (Project) -> Void) {
		self.project = project
		self.close = close
		self.done = done
		_name = State(initialValue: project?.name ?? String(name.prefix(64)))
		_repo = State(initialValue: project?.repo ?? "")
		_branch = State(initialValue: project?.branch ?? "main")
		_accountCheckout = State(initialValue: project?.accountCheckout ?? false)
	}

	var body: some View {
		ZStack {
			form
				.opacity(picking ? 0 : 1)
				.allowsHitTesting(!picking)
				.disabled(picking)
				.accessibilityHidden(picking)
			if picking {
				RepoPicker(github: app.servers.first { $0.name == "github" }, pick: choose, close: closePicker)
					.transition(.opacity.combined(with: .offset(y: 10)))
			}
		}
		.onAppear { naming = true }
	}

	private var form: some View {
		DialogCard(small: true) {
			VStack(alignment: .leading, spacing: 0) {
				HStack(alignment: .top, spacing: 16) {
					DialogTitle(title: project == nil ? "New project" : "Project settings")
					CloseButton(action: close).offset(x: 2, y: -4)
				}
				.padding(.leading, 24).padding(.trailing, 14).padding(.top, 30).padding(.bottom, 16)

				VStack(alignment: .leading, spacing: 16) {
					VStack(alignment: .leading, spacing: 6) {
						FieldLabel(text: "Project name")
						Field(placeholder: "", text: $name)
							.focused($naming)
							.onSubmit(submit)
							.onKeyPress(.escape) { close(); return .handled }
							.onChange(of: name) { if name.count > 64 { name = String(name.prefix(64)) } }
					}
					VStack(alignment: .leading, spacing: 6) {
						FieldLabel(text: "Repository", hint: "optional")
						HStack(spacing: 8) {
							RepoButton(repo: repo, action: openPicker)
							if !repo.isEmpty { RemoveButton(action: removeRepo) }
						}
					}
					// The branch of an existing project can change; a new one starts on the repository's default.
					if project != nil && !repo.isEmpty {
						VStack(alignment: .leading, spacing: 6) {
							FieldLabel(text: "Starting branch")
							Field(placeholder: "", text: $branch, mono: true)
								.onSubmit(submit)
								.onKeyPress(.escape) { close(); return .handled }
								.onChange(of: branch) { if branch.count > 200 { branch = String(branch.prefix(200)) } }
						}
					}
					if !repo.isEmpty {
						Text(project != nil ? "Changes apply to new sessions only." : "New sessions start on \(branch)\(accountCheckout ? " using your GitHub account" : "").")
							.font(.jost(12.5)).foregroundStyle(Th.ink3)
							.fixedSize(horizontal: false, vertical: true)
							.padding(.top, -4)
					}
				}
				.padding(.horizontal, 24).padding(.top, 4).padding(.bottom, 22)

				VStack(alignment: .leading, spacing: 10) {
					FieldError(text: error)
					HStack(spacing: 8) {
						if project != nil {
							PlainButton(title: "Archive", kind: .danger, action: archive).disabled(saving)
						}
						Spacer(minLength: 0)
						PlainButton(title: "Cancel", kind: .ghost, action: close)
						RedButton(title: project == nil ? "Create project" : "Save changes", action: submit)
							.disabled(saving)
							.keyboardShortcut(.defaultAction)
					}
				}
				.padding(.horizontal, 24).padding(.bottom, 20)
			}
		}
		.onExitCommand(perform: close)
	}

	private func openPicker() {
		withAnimation(Th.ease(0.2)) { picking = true }
	}

	// Closing the picker returns to the name, so the editor has focus again and Esc closes it next.
	private func closePicker() {
		withAnimation(Th.ease(0.2)) { picking = false }
		naming = true
	}

	private func choose(_ item: Repo, _ account: Bool) {
		repo = item.repo
		branch = item.branch
		accountCheckout = account
		if name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
			name = String((item.repo.split(separator: "/").last ?? "").prefix(64))
		}
		closePicker()
	}

	private func removeRepo() {
		repo = ""
		branch = "main"
		accountCheckout = false
	}

	// The Worker checks every field and words what is wrong (parseProject in src/projects.ts), so the form sends what
	// it has and shows that answer under the fields.
	private func submit() {
		guard !saving else { return }
		save(["name": name, "repo": repo, "accountCheckout": accountCheckout, "branch": branch.trimmingCharacters(in: .whitespacesAndNewlines)])
	}

	// Archiving keeps the project as it was saved, not what is in the form.
	private func archive() {
		guard let project, !saving else { return }
		save(project.fields.merging(["archived": true]) { $1 })
	}

	private func save(_ data: [String: Any]) {
		saving = true
		Task {
			do {
				let saved = try await app.saveProject(project, data)
				done(saved)
			} catch is SignedOut {
			} catch {
				self.error = error.localizedDescription
			}
			saving = false
		}
	}
}

private struct RepoButton: View {
	let repo: String
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			HStack(spacing: 8) {
				GitHubMark()
				Text(repo.isEmpty ? "Choose from GitHub" : repo).font(.jost(14.5)).lineLimit(1).truncationMode(.tail)
					.frame(maxWidth: .infinity, alignment: .leading)
				Icon(name: "chevron-down", size: 14).foregroundStyle(Th.ink3)
			}
			.foregroundStyle(Th.ink)
			// As tall as the fields above and below it.
			.padding(.horizontal, 12).frame(height: 40)
			.background(hover ? Th.fill : Th.surface)
			.edge()
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.help(repo.isEmpty ? "Choose from GitHub" : repo)
	}
}

private struct RemoveButton: View {
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			Icon(name: "x").foregroundStyle(hover ? Th.ink : Th.ink2)
				.frame(width: 32, height: 32)
				.background(hover ? Th.fill : .clear)
				.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.help("Remove repository")
	}
}

// ---- Choosing a GitHub repository ----

// A repository as GET /api/repositories lists it (repositories in src/checkout.ts).
private struct Repo: Decodable {
	let repo: String
	let branch: String
	let isPrivate: Bool

	init(from decoder: Decoder) throws {
		let c = try decoder.container(keyedBy: CodingKeys.self)
		repo = try c.decode(String.self, forKey: .repo)
		branch = try c.decodeIfPresent(String.self, forKey: .branch) ?? "main"
		isPrivate = try c.decodeIfPresent(Bool.self, forKey: .isPrivate) ?? false
	}

	private enum CodingKeys: String, CodingKey { case repo, branch, isPrivate = "private" }
}

// The person's own repositories, a page at a time, filtered as they type; public repositories by name on request; and,
// without a GitHub sign-in, a way to connect one. Signing in happens here, so the picker simply turns into the list.
private struct RepoPicker: View {
	@Environment(AppModel.self) private var app
	let pick: (Repo, Bool) -> Void
	let close: () -> Void
	private let ready: Bool
	@State private var query = ""
	@State private var connected: Bool
	@State private var mine: [Repo] = []
	// The next page of the person's repositories, or nil once there is none.
	@State private var next: Int?
	// Public repositories found by name, shown instead of the person's own until the search changes.
	@State private var found: Found?
	@State private var loading: Bool
	@State private var paging = false
	@State private var failure: Failure?
	@State private var connectError: String?
	@State private var connecting = false
	// Each request is numbered, so an answer that arrives after the search changed is dropped.
	@State private var request = 0
	@State private var chosen = 0
	@FocusState private var focused: Bool

	private struct RepoPage: Decodable { let repos: [Repo]; let more: Bool }
	private struct Found { let repos: [Repo]; let search: String; let more: Int? }
	private struct Failure { let message: String; let page: Int; let search: String }
	private enum Action { case pick(Repo, Bool), load(Int, String), connect, connections }
	private struct Choice {
		let title: String
		var detail = ""
		var icon: String?
		let action: Action
		var connects: Bool { if case .connect = action { return true }; return false }
	}
	private enum Line { case label(String), note(String), pending(String), error(String), choice(Choice) }
	private struct Entry { let line: Line; let index: Int? }

	private static let unreserved = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")

	init(github: Server?, pick: @escaping (Repo, Bool) -> Void, close: @escaping () -> Void) {
		let signedIn = github?.oauth.signedIn ?? false
		self.pick = pick
		self.close = close
		ready = github?.builtin?.ready ?? false
		_connected = State(initialValue: signedIn)
		_next = State(initialValue: signedIn ? 1 : nil)
		// Signed in, the first page is on its way from the first frame, so the words for no account never flash.
		_loading = State(initialValue: signedIn)
	}

	// What the list shows, in the page's order (render in public/projects.js).
	private var lines: [Line] {
		if loading { return [.pending("Loading repositories…")] }
		if let failure {
			return [
				.note(failure.message),
				.choice(Choice(title: "Try again", action: .load(failure.page, failure.search))),
				.choice(Choice(title: "Account connections", icon: "plug", action: .connections)),
			]
		}
		let connect = Choice(title: "Connect GitHub", icon: "github", action: .connect)
		if let connectError { return [.error(connectError), .choice(connect)] }
		let search = found?.search ?? ""
		let items = found?.repos ?? mine
		let more: Int? = found != nil ? found!.more : next
		let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
		var lines: [Line] = []
		if connected || !search.isEmpty {
			lines.append(.label(search.isEmpty ? "Your repositories" : "Public repositories"))
			let shown = search.isEmpty && !needle.isEmpty ? items.filter { $0.repo.lowercased().contains(needle) } : items
			for item in shown {
				// The person's own repositories are cloned with their GitHub sign-in; public ones need none.
				lines.append(.choice(Choice(title: item.repo, detail: item.branch, icon: item.isPrivate ? "padlock" : "github", action: .pick(item, search.isEmpty))))
			}
			if shown.isEmpty { lines.append(.note(more != nil ? "No matches on these pages." : "No repositories found.")) }
			if let more { lines.append(.choice(Choice(title: "Load more", icon: "plus", action: .load(more, search)))) }
		} else {
			lines.append(.note(ready
				? "Search public repositories by name, or connect GitHub to browse yours. Sessions without a project can also use this connection."
				: "Search public repositories by name. Private repositories require GitHub sign-in on this deployment."))
			if ready { lines.append(.choice(connect)) }
		}
		if !needle.isEmpty && search.isEmpty {
			let lookup = Line.choice(Choice(title: "Search public repositories", icon: "search", action: .load(1, needle)))
			if connected { lines.append(lookup) } else { lines.insert(lookup, at: 0) }
		}
		return lines
	}

	private func numbered(_ lines: [Line]) -> [Entry] {
		var count = 0
		var entries: [Entry] = []
		for line in lines {
			if case .choice = line {
				entries.append(Entry(line: line, index: count))
				count += 1
			} else {
				entries.append(Entry(line: line, index: nil))
			}
		}
		return entries
	}

	var body: some View {
		let entries = numbered(lines)
		let choices = entries.compactMap { entry -> Choice? in
			if case .choice(let choice) = entry.line { return choice }
			return nil
		}
		DialogCard {
			ScrollViewReader { scroller in
				VStack(alignment: .leading, spacing: 0) {
					HStack(spacing: 10) {
						Field(placeholder: "Find a GitHub repository", text: $query)
							.focused($focused)
							.onSubmit { if choices.indices.contains(chosen) { run(choices[chosen]) } }
							.onKeyPress(.downArrow) { step(1, choices.count, scroller); return .handled }
							.onKeyPress(.upArrow) { step(-1, choices.count, scroller); return .handled }
							// Esc closes only the picker; the editor under it stays open.
							.onKeyPress(.escape) { close(); return .handled }
						CloseButton(action: close)
					}
					.padding(.leading, 18).padding(.trailing, 14).padding(.top, 26).padding(.bottom, 8)
					ScrollView {
						VStack(alignment: .leading, spacing: 0) {
							Color.clear.frame(height: 0).id(-1)
							ForEach(Array(entries.enumerated()), id: \.offset) { offset, entry in
								row(entry, first: offset == 0)
							}
						}
						.padding(.horizontal, 18).padding(.bottom, 14)
					}
					// The picker keeps one height while it loads, finds nothing, or lists a page.
					.frame(minHeight: 230, maxHeight: 420)
					.fixedSize(horizontal: false, vertical: true)
				}
				.onChange(of: query) {
					if query.count > 140 { query = String(query.prefix(140)); return }
					filter()
					scroller.scrollTo(-1, anchor: .top)
				}
			}
		}
		.onExitCommand(perform: close)
		.onAppear {
			focused = true
			if connected { load(1, "") }
		}
		.onDisappear { request += 1 }
	}

	@ViewBuilder private func row(_ entry: Entry, first: Bool) -> some View {
		switch entry.line {
		case .label(let text):
			ListLabel(text: text, first: first)
		case .note(let text):
			Note(text: text)
		case .pending(let text):
			Pending(text: text)
		case .error(let text):
			Text(text).font(.jost(13.5)).foregroundStyle(Th.danger)
				.fixedSize(horizontal: false, vertical: true)
				.padding(.top, 12).padding(.bottom, 6)
		case .choice(let choice):
			let index = entry.index ?? 0
			let selected = chosen == index
			ChoiceRow(selected: selected) { run(choice) } label: {
				if let icon = choice.icon {
					Group {
						if icon == "github" { GitHubMark() } else { Icon(name: icon) }
					}
					.foregroundStyle(selected ? Th.bg : Th.ink2)
				}
				Text(choice.title).font(.jost(14.5, 500)).lineLimit(1).truncationMode(.tail)
				Spacer(minLength: 12)
				if choice.connects && connecting { Spinner(size: 8) }
				if !choice.detail.isEmpty {
					Text(choice.detail).font(.jost(12.5))
						.foregroundStyle(selected ? Th.bg.opacity(0.75) : Th.ink3)
						.lineLimit(1).truncationMode(.tail)
				}
			}
			.disabled(paging || (choice.connects && connecting))
			.help(choice.title)
			.id(index)
			.onHover { if $0 { chosen = index } }
		}
	}

	private func step(_ by: Int, _ count: Int, _ scroller: ScrollViewProxy) {
		guard count > 0 else { return }
		chosen = (min(chosen, count - 1) + by + count) % count
		scroller.scrollTo(chosen)
	}

	private func run(_ choice: Choice) {
		guard !paging else { return }
		switch choice.action {
		case .pick(let repo, let account): pick(repo, account)
		case .load(let page, let search): load(page, search)
		case .connect: if !connecting { connect() }
		case .connections: app.dialog = .connections(nil)
		}
	}

	// Typing filters the pages already here and drops any search on its way, except while the first page loads.
	private func filter() {
		if next == 1 && mine.isEmpty { return }
		request += 1
		found = nil
		failure = nil
		connectError = nil
		loading = false
		paging = false
		chosen = 0
	}

	// A first page replaces the list; a later one keeps the list and its scroll and adds to it.
	private func load(_ page: Int, _ search: String) {
		request += 1
		let id = request
		failure = nil
		connectError = nil
		if page == 1 { loading = true } else { paging = true }
		let q = search.addingPercentEncoding(withAllowedCharacters: Self.unreserved) ?? ""
		Task {
			do {
				let data = try await app.api.get("/repositories?page=\(page)&q=\(q)", as: RepoPage.self)
				guard id == request else { return }
				loading = false
				paging = false
				let more = data.more ? page + 1 : nil
				if search.isEmpty {
					mine += data.repos
					next = more
					found = nil
				} else {
					found = Found(repos: data.repos, search: search, more: more)
				}
				if page == 1 { chosen = 0 }
			} catch {
				guard id == request else { return }
				loading = false
				paging = false
				if next == 1 { next = nil }
				failure = Failure(message: error.localizedDescription, page: page, search: search)
				chosen = 0
			}
		}
	}

	private func connect() {
		connecting = true
		connectError = nil
		Task {
			do {
				try await app.mcp.signIn("github", project: nil, region: nil)
			} catch is CancellationError {
			} catch is SignedOut {
			} catch {
				connecting = false
				connectError = error.localizedDescription
				return
			}
			connecting = false
			guard app.servers.first(where: { $0.name == "github" })?.oauth.signedIn == true else { return }
			connected = true
			mine = []
			found = nil
			next = 1
			load(1, "")
		}
	}
}

// ---- Shared pieces ----

// A row of the library, as the page's .menu-item there: black when hovered, a hairline between neighbors.
private struct LibraryRow: View {
	var icon: String?
	let title: String
	var detail = ""
	var running = false
	var chevron = false
	var divided = false
	let action: () -> Void
	@State private var hover = false

	var body: some View {
		Button(action: action) {
			HStack(spacing: 10) {
				if running { Morph(size: 10) }
				if let icon { Icon(name: icon) }
				Text(title).font(icon == nil ? Font.jost(14) : Font.jost(15, 550)).lineLimit(1).truncationMode(.tail)
				Spacer(minLength: 12)
				if !detail.isEmpty {
					Text(detail).font(.jost(12.5)).foregroundStyle(hover ? Th.bg : Th.ink3).lineLimit(1).truncationMode(.tail)
				}
				if chevron { Icon(name: "chevron-right", size: 14) }
			}
			.foregroundStyle(hover ? Th.bg : Th.ink)
			.padding(.horizontal, 4).padding(.vertical, 6).frame(minHeight: 42)
			.background(hover ? Th.ink : .clear)
			.overlay(alignment: .top) { if divided { Th.line.frame(height: 1) } }
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.onHover { hover = $0 }
		.help(title)
	}
}

// A group's name in a list, lowercase as the harness writes its headings.
struct ListLabel: View {
	let text: String
	var first = false

	var body: some View {
		Text(text.lowercased()).font(.jost(12.5, 600)).foregroundStyle(Th.ink)
			.padding(.horizontal, 2).padding(.top, first ? 8 : 16).padding(.bottom, 4)
	}
}

// What a list says when it has nothing to show.
struct Note: View {
	let text: String

	var body: some View {
		Text(text).font(.jost(13.5)).foregroundStyle(Th.ink3)
			.fixedSize(horizontal: false, vertical: true)
			.padding(.horizontal, 4).padding(.vertical, 14)
	}
}

// A wait worth mentioning: the words fade in only after a fifth of a second, so a quick answer never shows them.
struct Pending: View {
	let text: String
	@State private var shown = false

	var body: some View {
		Note(text: text)
			.opacity(shown ? 1 : 0)
			.onAppear { withAnimation(Th.ease(0.2).delay(0.2)) { shown = true } }
	}
}

// The red primary action, with an icon where the page has one, dimmed while it cannot act.
struct RedButton: View {
	let title: String
	var icon: String?
	let action: () -> Void
	@State private var hover = false
	@Environment(\.isEnabled) private var enabled

	var body: some View {
		Button(action: action) {
			HStack(spacing: 8) {
				if let icon { Icon(name: icon, size: 16, weight: 2.2) }
				Text(title).font(.jost(14, 600))
			}
			.foregroundStyle(Th.white)
			.padding(.horizontal, 14).frame(height: 34)
			.background(hover && enabled ? Th.red.mix(with: Th.black, by: 0.14) : Th.red)
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		.opacity(enabled ? 1 : 0.5)
		.onHover { hover = $0 }
	}
}

// GitHub's mark, from the asset catalog, in the color of the words beside it.
private struct GitHubMark: View {
	var size: CGFloat = 15

	var body: some View {
		Image("github").renderingMode(.template).resizable().scaledToFit()
			.frame(width: size, height: size)
			.accessibilityHidden(true)
	}
}

// ---- Saving ----

extension Project {
	// The project as PUT /api/projects/:id takes it back whole, for archiving and restoring.
	var fields: [String: Any] { ["name": name, "repo": repo, "branch": branch, "archived": archived, "accountCheckout": accountCheckout] }
}

extension AppModel {
	// POST /api/projects creates a project and PUT /api/projects/:id replaces one. The Worker answers the project as
	// it saved it, which replaces the app's copy.
	func saveProject(_ project: Project?, _ data: [String: Any]) async throws -> Project {
		let answer = try await api.call(project == nil ? "POST" : "PUT", project.map { "/projects/\($0.id)" } ?? "/projects", data)
		let saved = try JSONDecoder().decode(Project.self, from: answer)
		if let index = projects.firstIndex(where: { $0.id == saved.id }) { projects[index] = saved } else { projects.append(saved) }
		// The new session being written in this project starts where the project now does, as the page's
		// projectHooks.updated does. An archived project takes no new sessions, so the window leaves it.
		projectSaved(saved)
		if current.id == nil && current.projectId == saved.id && saved.archived { open(nil) }
		return saved
	}
}
