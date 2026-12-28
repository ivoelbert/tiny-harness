// Projects: saving one, and a repository as the picker lists it.
import Foundation
import Observation

// A repository as GET /api/repositories lists it (repositories in src/checkout.ts).
struct Repo: Decodable {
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

extension Project {
	static let macDisclosure = "The agent can copy project files to a temporary Mac. Namespace bills by the minute while it runs."
	static let defaultMachine = "standard-3"
	static let machines: [(value: String, label: String)] = [
		("standard-1", "½ vCPU · 4 GiB"),
		("standard-2", "1 vCPU · 6 GiB"),
		(defaultMachine, "2 vCPU · 8 GiB (Default)"),
		("standard-4", "4 vCPU · 12 GiB"),
	]

	// The project as PUT /api/projects/:id takes it back whole, for archiving and restoring.
	var fields: [String: Any] {
		var data: [String: Any] = [
			"name": name, "repo": repo, "branch": branch, "archived": archived, "accountCheckout": accountCheckout,
			"defaultModel": defaultModel.map { $0 as Any } ?? NSNull(), "machine": machine,
		]
		data["mac"] = mac
		data["emblem"] = emblem
		return data
	}
}

extension AppModel {
	// POST /api/projects creates a project and PUT /api/projects/:id replaces one. The Worker answers the project as
	// it saved it, which replaces the app's copy.
	func saveProject(_ project: Project?, _ data: [String: Any]) async throws -> Project {
		// Leave an unchanged model in place even if its plan is no longer available. Only null clears it.
		var data = data
		if me?.mac != true { data["mac"] = nil }
		if let project, project.defaultModel == (data["defaultModel"] as? String) { data["defaultModel"] = nil }
		let answer = try await api.call(project == nil ? "POST" : "PUT", project.map { "/projects/\($0.id)" } ?? "/projects", data)
		// The icon just uploaded is there before the project shows it.
		if let image = (data["image"] as? String).flatMap({ Data(base64Encoded: $0) }), let saved = try? JSONDecoder().decode(Project.self, from: answer) { icons.keep(image, for: saved) }
		return try keep(answer, was: project)
	}

	// The default model is each person's own, so developers choose theirs too.
	func chooseModel(_ model: String?, in project: Project) async throws {
		guard model != project.defaultModel else { return }
		_ = try keep(await api.call("PATCH", "/projects/\(project.id)", ["defaultModel": model.map { $0 as Any } ?? NSNull()]), was: project)
	}

	private func keep(_ answer: Data, was project: Project?) throws -> Project {
		var saved = try JSONDecoder().decode(Project.self, from: answer)
		if let index = projects.firstIndex(where: { $0.id == saved.id }) {
			// Only the list of projects and an invitation's answer say who is still invited.
			saved.invites = projects[index].invites
			projects[index] = saved
		} else { projects.append(saved) }
		// The new session being written in this project starts where the project now does, as the page's
		// projectHooks.updated does. An archived project takes no new sessions, so the window leaves it.
		projectSaved(saved, modelChanged: project?.defaultModel != saved.defaultModel)
		if saved.archived { leave(saved.id) }
		return saved
	}

	// The person can't start sessions in this project any more, so its page gives way to the directory.
	private func leave(_ project: String) {
		guard current.id == nil && current.projectId == project else { return }
		let was = place
		open(nil, history: false)
		place = was == .session ? .projects : was
	}
}

// ---- The people in a project ----

extension AppModel {
	// Whether this person configures a project and manages its people. The Worker checks it again.
	func manages(_ project: Project) -> Bool {
		project.owner == nil || project.members.contains { $0.id == me?.id && $0.role == .admin }
	}

	// A role shows at once. A refusal puts back only that person's, as others may have changed meanwhile.
	func setRole(_ role: Role, of person: Person, in project: String) async throws {
		func show(_ role: Role?) {
			guard let index = projects.firstIndex(where: { $0.id == project }),
				let member = projects[index].members.firstIndex(where: { $0.id == person.id }) else { return }
			projects[index].members[member].role = role
		}
		show(role)
		do { try await api.call("PUT", "/projects/\(project)/members/\(person.id)", ["role": role.rawValue]) } catch {
			show(person.role)
			throw error
		}
	}

	// An admin invites someone by the address they sign in with. The invitation's link is theirs to send.
	func invite(_ email: String, as role: Role = .developer, to project: String) async throws -> ProjectInvite? {
		let email = email.trimmingCharacters(in: .whitespacesAndNewlines)
		let answer = try await api.call("POST", "/projects/\(project)/members", ["email": email, "role": role.rawValue])
		let saved = try JSONDecoder().decode(Project.self, from: answer)
		if let index = projects.firstIndex(where: { $0.id == saved.id }) { projects[index] = saved }
		return saved.invites.first { $0.email == email.lowercased() }
	}

	func invitationLink(_ invite: ProjectInvite) -> String { URL(string: "/join/\(invite.id)", relativeTo: api.base)!.absoluteString }

	func takeBack(_ invite: ProjectInvite, from project: String) async throws {
		try await api.call("DELETE", "/projects/\(project)/invites/\(invite.id)")
		if let index = projects.firstIndex(where: { $0.id == project }) { projects[index].invites.removeAll { $0.id == invite.id } }
	}

	// Joining opens a new session in the project, which shows what is left to connect there.
	func join(_ invitation: ProjectInvitation) async throws {
		let joined = try await api.object("POST", "/invitation/\(invitation.id)")
		me?.invitations.removeAll { $0.id == invitation.id }
		projects = try await api.get("/projects")
		if let project = joined["project"] as? String { fresh(project, carry: false) }
		// What is shared there, and who already wrote to them.
		refreshSessionsSoon()
	}

	func decline(_ invitation: ProjectInvitation) async throws {
		try await api.call("DELETE", "/invitation/\(invitation.id)")
		me?.invitations.removeAll { $0.id == invitation.id }
	}

	// An admin removes someone, or a member leaves. Answers whether it happened, because it asks first.
	func removePerson(_ person: Person, from project: Project) async throws -> Bool {
		let leaving = person.id == me?.id
		let sure = await Platform.confirm(Question(
			title: leaving ? "Leave \(project.name)?" : "Remove \(person.name)?",
			message: leaving
				? "Your sessions stay yours, private and outside the project. Work that is running stops, and your schedules in this project turn off."
				: "\(person.name) loses this project and everything shared in it. Their own sessions stay theirs, outside the project.",
			confirm: leaving ? "Leave Project" : "Remove"
		))
		guard sure else { return false }
		try await api.call("DELETE", "/projects/\(project.id)/members/\(person.id)")
		if leaving { await left(project.id) }
		else if let index = projects.firstIndex(where: { $0.id == project.id }) { projects[index].members.removeAll { $0.id == person.id } }
		return true
	}

	// The project goes with what coworkers shared in it. The person's own sessions stay, outside it.
	private func left(_ project: String) async {
		leave(project)
		projects.removeAll { $0.id == project }
		forget(Set(sessions.filter { $0.projectId == project && $0.owner != nil }.map(\.id)))
		unfile(project)
		mcp.byProject[project] = nil
		await refresh()
	}

	// Names the services a project uses, which everyone in it is asked to connect. Each person's default model is their own, so it stays out.
	func suggest(_ suggested: [Suggestion], in project: Project) async throws {
		var fields = project.fields
		fields["defaultModel"] = nil
		fields["suggested"] = suggested.map(\.json)
		_ = try await saveProject(project, fields)
	}

	// Whether a server of this person's can be named for everyone. GitHub needs no naming: a project with a repository
	// uses it. An address can hold a credential in its user, query, or fragment, which must not reach anyone else.
	func canDeclare(_ server: Server, in project: Project) -> Bool {
		guard manages(project), server.name != "github", !project.archived, let address = URLComponents(string: server.url), address.scheme == "https" else { return false }
		return address.user == nil && address.query == nil && address.fragment == nil && !project.suggested.contains { $0.name == server.name || $0.url == server.url }
	}

	func declare(_ servers: [Server], in project: Project) async throws {
		try await suggest(project.suggested + servers.map { Suggestion(title: $0.shownTitle, url: $0.url, name: $0.name) }, in: project)
	}

	// What a project's settings offer: its own services, the built-in ones, and those of the person's other projects.
	func offered(for project: Project?) -> [Suggestion] {
		let builtin = servers.filter { $0.builtin?.ready == true && $0.name != "github" }.map { Suggestion(title: $0.shownTitle, url: $0.url, name: $0.name) }
		var seen: Set<String> = []
		return ((project?.suggested ?? []) + builtin + projects.filter { !$0.archived }.flatMap(\.suggested)).filter { seen.insert($0.name).inserted }
	}
}

// Choosing a GitHub repository for a project, as the page's picker does (public/projects.js): the person's own
// repositories, a page at a time, filtered as they type; public repositories by name on request; and, without a
// GitHub sign-in, a way to connect one. Each platform draws `lines` in its own list.
@MainActor @Observable
final class RepoSearch {
	enum Action { case retry(Int, String), more(Int, String), search(String), connect, connections }
	enum Line: Identifiable {
		case label(String)
		case note(String)
		case pending(String)
		case error(String)
		// A repository to choose. `account` says it is cloned with the person's GitHub sign-in; public ones need none.
		case repo(Repo, account: Bool)
		case action(String, Action)

		var id: String {
			switch self {
			case .label(let text): "label \(text)"
			case .note(let text): "note \(text)"
			case .pending(let text): "pending \(text)"
			case .error(let text): "error \(text)"
			case .repo(let repo, _): "repo \(repo.repo)"
			case .action(let title, _): "action \(title)"
			}
		}
	}

	var query = "" { didSet { if query != oldValue { typed() } } }
	private(set) var connected: Bool
	private(set) var connecting = false
	// A later page is on its way. The list stays as it is meanwhile.
	private(set) var paging = false
	private var mine: [Repo] = []
	// The next page of the person's repositories, or nil once there is none.
	private var next: Int?
	// Public repositories found by name, shown instead of the person's own until the search changes.
	private var found: (repos: [Repo], search: String, more: Int?)?
	private var loading: Bool
	private var failure: (message: String, page: Int, search: String)?
	private var connectError: String?
	// Whether the deployment has GitHub sign-in set up at all.
	private let ready: Bool
	// Each request is numbered, so an answer that arrives after the search changed is dropped.
	@ObservationIgnored private var request = 0
	@ObservationIgnored private let app: AppModel

	private struct Page: Decodable { let repos: [Repo]; let more: Bool }
	private static let unreserved = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")

	init(app: AppModel) {
		self.app = app
		let github = app.servers.first { $0.name == "github" }
		let signedIn = github?.oauth.signedIn ?? false
		ready = github?.builtin?.ready ?? false
		connected = signedIn
		next = signedIn ? 1 : nil
		// Signed in, the first page is on its way from the start, so the words for no account never flash.
		loading = signedIn
	}

	// What the list shows, in the page's order.
	var lines: [Line] {
		if loading { return [.pending("Loading repositories…")] }
		if let failure {
			return [.error(failure.message), .action("Try Again", .retry(failure.page, failure.search)), .action("Account Connections…", .connections)]
		}
		if let connectError { return [.error(connectError), .action("Connect GitHub…", .connect)] }
		let search = found?.search ?? ""
		let items = found?.repos ?? mine
		let more: Int? = found != nil ? found!.more : next
		let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
		var lines: [Line] = []
		if connected || !search.isEmpty {
			lines.append(.label(search.isEmpty ? "Your repositories" : "Public repositories"))
			let shown = search.isEmpty && !needle.isEmpty ? items.filter { $0.repo.lowercased().contains(needle) } : items
			lines += shown.map { .repo($0, account: search.isEmpty) }
			if shown.isEmpty { lines.append(.note(more != nil ? "No matches on these pages." : "No repositories found.")) }
			if let more { lines.append(.action("Load More", .more(more, search))) }
		} else {
			lines.append(.note(ready
				? "Search public repositories by name, or connect GitHub to browse yours. Sessions without a project can also use this connection."
				: "Search public repositories by name. Private repositories are unavailable."))
			if ready { lines.append(.action("Connect GitHub…", .connect)) }
		}
		if !needle.isEmpty && search.isEmpty {
			let lookup = Line.action("Search Public Repositories for “\(needle)”", .search(needle))
			if connected { lines.append(lookup) } else { lines.insert(lookup, at: 0) }
		}
		return lines
	}

	func start() async {
		if connected { await load(1, "") }
	}

	func run(_ action: Action) async {
		guard !paging else { return }
		switch action {
		case .retry(let page, let search), .more(let page, let search): await load(page, search)
		case .search(let name): await load(1, name)
		case .connect: await connect()
		case .connections: app.sheet = .connections(nil)
		}
	}

	// Typing filters the pages already here and drops any search on its way, except while the first page loads.
	private func typed() {
		if query.count > 140 { query = String(query.prefix(140)); return }
		if next == 1 && mine.isEmpty { return }
		request += 1
		found = nil
		failure = nil
		connectError = nil
		loading = false
		paging = false
	}

	// A first page replaces the list. A later one adds to it.
	private func load(_ page: Int, _ search: String) async {
		request += 1
		let id = request
		failure = nil
		connectError = nil
		if page == 1 { loading = true } else { paging = true }
		let q = search.addingPercentEncoding(withAllowedCharacters: Self.unreserved) ?? ""
		do {
			let data = try await app.api.get("/repositories?page=\(page)&q=\(q)", as: Page.self)
			guard id == request else { return }
			loading = false
			paging = false
			let more = data.more ? page + 1 : nil
			if search.isEmpty {
				mine += data.repos
				next = more
				found = nil
			} else {
				found = (page == 1 ? data.repos : (found?.repos ?? []) + data.repos, search, more)
			}
		} catch {
			guard id == request else { return }
			loading = false
			paging = false
			if next == 1 { next = nil }
			if !(error is SignedOut) { failure = (error.localizedDescription, page, search) }
		}
	}

	private func connect() async {
		guard !connecting else { return }
		connecting = true
		connectError = nil
		defer { connecting = false }
		do {
			try await app.mcp.signIn("github", project: nil)
		} catch is WebSheet.Cancelled {
			return
		} catch is SignedOut {
			return
		} catch {
			connectError = error.localizedDescription
			return
		}
		guard app.servers.first(where: { $0.name == "github" })?.oauth.signedIn == true else { return }
		connected = true
		mine = []
		found = nil
		next = 1
		await load(1, "")
	}
}
