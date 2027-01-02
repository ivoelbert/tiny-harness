// What the app knows: who is signed in, their sessions, projects and MCP servers, the session that is open, where the
// window is, and the plan's usage. It is the counterpart of public/app.js and public/state.js. Like everything in
// Core it uses no AppKit or SwiftUI, so views on any Apple platform can draw it (macos/AGENTS.md).
import CoreGraphics
import Foundation
import Observation
import UserNotifications

// What the window's main column shows: the open session (or the new one being written), the calendar of schedules,
// the workflows or one of them, the directory of projects, the artifacts, or one of them. A project's page is the new session being written in it.
enum Place: Hashable { case session, schedules, workflows, workflow(String), projects, artifacts, artifact(String) }

// The sheet over the window, one at a time.
enum Sheet: Hashable, Identifiable {
	// All available providers, or one plan opened directly from a session.
	case plans
	case plan(Plan)
	// The app's own settings, which the Mac shows in its Settings window instead.
	case preferences
	// The open session's starting point, or its settings once it ran.
	case settings
	case mac
	case preview
	// MCP connections for the account (nil) or one project, optionally opening the form for a service's token.
	case connections(String?, token: Suggestion? = nil)
	// One project's Slack channels, optionally opening a workspace's picker.
	case channels(String, team: String? = nil)
	case secrets(String, adding: Bool = false)
	case tools(String)
	case billing
	case invitations
	// Creating a project (nil) or one project's settings.
	case projectEditor(String?)
	// Who shares one project.
	case people(String)
	// An invitation to a project, which waits for an answer.
	case join(ProjectInvitation)
	// One schedule with its runs, and the form for a new schedule.
	case schedule(String)
	case scheduleEditor
	case renameArtifact(String)

	var id: Self { self }
}

@MainActor @Observable
final class AppModel {
	enum Phase { case loading, signedOut, signedIn }

	var phase: Phase = .loading
	var me: Me? {
		didSet {
			guard me != nil else { return }
			restoreUsage()
			// A connection may have changed on this device or elsewhere. Never redirect a draft or a session.
			if let current, current.id == nil { refreshDefault(current) }
		}
	}
	var avatar: CGImage?
	var sessions: [SessionRow] = []
	var projects: [Project] = []
	var servers: [Server] = []
	var providers: [ProviderInfo] = []
	var current: SessionModel!
	var place: Place = .session
	// Whether the window has room for a preview beside the conversation. Without it, and on an iPhone, it is a sheet.
	var previewsBeside = false
	var sheet: Sheet?
	var signInError: String?
	var signingInWith: String?
	private(set) var usage: [Plan: [(name: String, percent: Int)]] = [:]
	// The session whose name is being edited in the list.
	var renaming: String?
	// What the person put off connecting, by project, with "" for sessions without one (Ready.swift).
	var later: [String: [String]] = [:]
	var laterKey: String { "later:\(me?.id ?? "")" }
	// Sessions waiting for the Worker before anything changes here: to keep or share them, or to archive one that runs.
	private(set) var filing: Set<String> = []
	// What the person just archived while it was on show, the session or thread they were reading, and where that led. For
	// a few seconds the place they landed on offers to undo it.
	struct Archived { let id: String; let from: String; let landed: SessionModel }
	private(set) var justArchived: Archived?
	@ObservationIgnored private var offering: Task<Void, Never>?

	@ObservationIgnored let api: API
	// Opens a sign-in page and answers where it ended (WebSheet in API.swift).
	@ObservationIgnored let web: WebOpen
	// Where the app keeps what it remembers on this device. The demo keeps its own, so it never touches the person's.
	@ObservationIgnored let defaults: UserDefaults
	// Whether the sign-in is saved on this device. The demo's is not.
	@ObservationIgnored private let persists: Bool
	// MCP connections: the account's and each project's servers, and signing in to them (Connections.swift).
	@ObservationIgnored var mcp: MCP!
	// Schedules: the account's schedules, the calendar's place, and what the person answered the agent (Schedules.swift).
	@ObservationIgnored var schedules: Schedules!
	// Workflows: the schedules that have steps, and what their runs did (Workflows.swift).
	@ObservationIgnored var workflows: Workflows!
	// Artifacts: the pages agents published, and the one that is open (Artifacts.swift).
	@ObservationIgnored var artifacts: Artifacts!
	@ObservationIgnored let icons: ProjectIcons
	@ObservationIgnored private var opened: [String: SessionModel] = [:]
	@ObservationIgnored private var blanks: [String: SessionModel] = [:]
	@ObservationIgnored private var poller: Task<Void, Never>?
	@ObservationIgnored private var asked = false
	// The address for notifications that the Worker has.
	@ObservationIgnored private var device: String?
	@ObservationIgnored private var saving: Task<Void, Never>?
	// The places this window showed, for Back and Forward: a session, a new session in a project (a nil `id`), or
	// another place.
	private struct Stop: Equatable { var place: Place; var id: String?; var projectId: String? }
	private var back: [Stop] = []
	private var forward: [Stop] = []
	private var here: Stop { Stop(place: place, id: current.id, projectId: current.projectId) }
	// The projects whose older sessions the person opened, and the sessions read since the app started, which stay out of
	// Older until the next time.
	var openOlder: Set<String> = []
	private(set) var justRead: Set<String> = []
	// What each project's page read of its setup (Facts.swift).
	var setups: [String: ProjectSetup] = [:]
	// Whether the model's place is on screen. Over the iPhone's list it is not.
	@ObservationIgnored var onScreen: () -> Bool = { true }
	// Sessions the person marked unread while they were open. They stay unread until opened again.
	@ObservationIgnored private var keptUnread: Set<String> = []
	// Counts the changes to what is read and muted, and holds the newest for each session, so a list the Worker read
	// before one does not undo it. A change on its way is newer than any list.
	@ObservationIgnored private var changes = 0
	@ObservationIgnored private var changed: [String: Int] = [:]
	// Archives and restores on their way, the newest for each session, with what the Worker last said. Those that
	// finished are counted as above.
	private struct Archiving { let number: Int; let task: Task<Void, Never>; var saved: Deadlines }
	@ObservationIgnored private var archiving: [String: Archiving] = [:]
	@ObservationIgnored private var filed: [String: Int] = [:]
	// Posts a notification. The demo keeps to itself.
	@ObservationIgnored var post: (Notice) -> Void = { _ in }
	// Counts each time the person asked to go somewhere, also to where the model already is. A platform whose own
	// navigation follows the model reads it: the iPhone pushes a screen whenever it changes (Phone/PhoneApp.swift).
	private(set) var moves = 0
	// The move, if any, that took the place of what was on show instead of going on from it.
	@ObservationIgnored private(set) var swapped = 0

	// The person's own sessions with those of scheduled runs, which the Worker leaves out unless asked, and what
	// coworkers share. `alone` goes on without the coworkers, so one who can't be reached never keeps anyone out.
	private func listSessions(alone: Bool = false) async throws -> [SessionRow] {
		try await both("/sessions?runs=1", "/sessions?shared=1", alone: alone).sorted { $0.updatedAt > $1.updatedAt }
	}

	func both<Row: Decodable & Sendable>(_ mine: String, _ shared: String, alone: Bool = false) async throws -> [Row] {
		async let own = api.get(mine, as: [Row].self)
		async let theirs = api.get(shared, as: [Row].self)
		do { return try await own + theirs } catch {
			if !alone || error is SignedOut { throw error }
			return try await own
		}
	}

	var catalog: [ModelProvider] { me?.providers ?? [] }
	var plans: [Plan] { catalog.compactMap(\.plan) }
	var connectedPlans: [Plan] { plans.filter { me?[$0]?.state == "connected" } }
	var newSessionModels: [ModelOption] { catalog.flatMap(\.models) }
	func provider(for model: String) -> ModelProvider? { catalog.first { $0.offers(model) } }
	func planName(_ plan: Plan) -> String { catalog.first { $0.plan == plan }?.name ?? plan.rawValue }
	func modelName(_ model: String) -> String { newSessionModels.first { $0.value == model }?.label ?? model }
	func adjustedEffort(_ effort: String, for model: String) -> String { provider(for: model)?.adjustedEffort(effort) ?? effort }

	func meta(_ model: String?, _ effort: String?) -> String {
		guard let model else { return "" }
		guard let effort else { return modelName(model) }
		return "\(modelName(model)) · \(effortOption(effort).name) effort"
	}

	// A preference is not a requirement. Prefer a connected plan, without overwriting the saved choice.
	var model: String {
		get {
			let connected = connectedPlans
			let available = connected.isEmpty ? catalog : catalog.filter { $0.plan.map(connected.contains) == true }
			if let saved = defaults.string(forKey: "model"), available.contains(where: { $0.offers(saved) }) { return saved }
			return available.first?.models.first?.value ?? ""
		}
		set { defaults.set(newValue, forKey: "model") }
	}
	var effort: String {
		get { defaults.string(forKey: "effort") ?? "high" }
		set { defaults.set(newValue, forKey: "effort") }
	}

	var project: Project? { projects.first { $0.id == current?.projectId } }
	var showingSchedules: Bool { place == .schedules }
	var showingWorkflows: Bool { if case .workflow = place { true } else { place == .workflows } }
	// The session the window shows, which the Session menu acts on. Other places show none.
	var shown: String? { place == .session ? current.id : nil }

	// The demo passes all four (Demo.swift): its own answers in place of the network and of the browser, defaults that
	// are not the person's, and a sign-in that is never saved.
	init(transport: Transport = NetworkTransport(), web: WebOpen? = nil, defaults: UserDefaults = .standard, token: String?? = nil) {
		self.defaults = defaults
		self.web = web ?? { try await WebSheet.shared.open($0) }
		persists = token == nil
		if token == nil { post = Self.postNotification }
		let server = defaults.string(forKey: "server").flatMap(URL.init(string:)) ?? DEFAULT_SERVER
		api = API(base: server, token: token ?? SavedSignIn.read(server.absoluteString), transport: transport)
		icons = ProjectIcons(api: api)
		folded = Set(defaults.stringArray(forKey: "folded") ?? [])
		api.onSignedOut = { [weak self] in self?.signedOut() }
		current = blank(nil)
		mcp = MCP(app: self)
		schedules = Schedules(app: self)
		workflows = Workflows(app: self)
		artifacts = Artifacts(app: self)
	}

	private var signInKey: String { api.base.absoluteString }

	// ---- Threads ----

	// The sessions whose threads the person folded away, kept for this device.
	private(set) var folded: Set<String>
	@ObservationIgnored private var listingTask: Task<Void, Never>?

	func fold(_ id: String, _ fold: Bool) {
		guard folded.contains(id) != fold else { return }
		if fold { folded.insert(id) } else { folded.remove(id) }
		defaults.set(folded.filter { id in sessions.contains { $0.id == id } }.sorted(), forKey: "folded")
	}

	// The session whose agent started `id`, when `id` is a thread.
	func parent(of id: String?) -> SessionRow? {
		guard let parent = sessions.first(where: { $0.id == id })?.parentId else { return nil }
		return sessions.first { $0.id == parent }
	}

	// The agent started a thread, wrote to one, or deleted one. Several in a row are read with one request. History
	// names threads the list already holds, which need no request.
	func threadsChanged(_ thread: String, live: Bool) {
		guard live || !sessions.contains(where: { $0.id == thread }) else { return }
		refreshSessionsSoon()
	}

	func refreshSessionsSoon() {
		listingTask?.cancel()
		listingTask = Task {
			try? await Task.sleep(for: .milliseconds(300))
			let before = sessions
			guard !Task.isCancelled, let listed = await freshSessions(), !Task.isCancelled else { return }
			// Threads can be deleted, runs can expire, and coworkers can stop sharing. A session made here a moment ago
			// may not be listed yet.
			let ids = Set(listed.map(\.id))
			let gone = Set(sessions.filter { ($0.parentId != nil || $0.run || $0.owner != nil) && !ids.contains($0.id) }.map(\.id))
			if !gone.isEmpty { forget(gone) }
			var changed = false
			for item in listed {
				if let index = sessions.firstIndex(where: { $0.id == item.id }) {
					if item.owner != nil {
						if mergeShared(item, at: index) { changed = true }
						continue
					}
					mergeDeadlines(item, at: index, before: before)
					if sessions[index].run && !item.run {
						sessions[index].run = false
						sessions[index].updatedAt = item.updatedAt
						changed = true
					}
					if item.id != current.id, sessions[index].running != item.running { sessions[index].running = item.running; changed = true }
				} else {
					sessions.append(item)
					changed = true
				}
			}
			if changed { sessions.sort { $0.updatedAt > $1.updatedAt } }
		}
	}

	func openThread(_ id: String) async { await openRun(id, gone: "That thread is gone.") }

	// Links from the system and links in a reply share the same route. The web menu's explicit handoff uses a separate
	// scheme from sign-in and never changes the configured server.
	enum Link: Equatable { case session(String), artifact(String, version: Int?) }
	@ObservationIgnored private var pending: Link?
	@ObservationIgnored private var linkTask: Task<Void, Never>?

	func link(for url: URL) -> Link? {
		guard let scheme = url.scheme?.lowercased(),
		      scheme == "tinyharness-session" || scheme == api.base.scheme?.lowercased(),
		      url.host()?.lowercased() == api.base.host()?.lowercased(), url.port == api.base.port,
		      url.user == nil, url.password == nil, url.fragment() != "no_universal_links",
		      let match = url.path(percentEncoded: true).wholeMatch(of: /\/([sa])\/([A-Za-z0-9_-]{1,128})/) else { return nil }
		if match.1 == "s" { return .session(String(match.2)) }
		let version = URLComponents(url: url, resolvingAgainstBaseURL: true)?.queryItems?.first { $0.name == "version" }?.value
		return .artifact(String(match.2), version: version.flatMap(Int.init))
	}

	@discardableResult
	func openLink(_ url: URL) -> Bool {
		guard let link = link(for: url) else { return false }
		follow(link)
		return true
	}

	// Opens the session a tapped notification is about, which can be what starts the app.
	func openNotice(_ session: String) { follow(.session(session)) }

	private func follow(_ link: Link) {
		guard phase == .signedIn else {
			pending = link
			return
		}
		linkTask?.cancel()
		let id: String
		switch link {
		case .artifact(let artifact, let version):
			sheet = nil
			showArtifact(artifact, version: version)
			return
		case .session(let session): id = session
		}
		if sessions.contains(where: { $0.id == id }) {
			sheet = nil
			open(id)
		} else {
			// Slack may have created the session since the last refresh.
			linkTask = Task { await openRun(id, gone: Self.unavailableSession, fromLink: true) }
		}
	}

	private static let unavailableSession = "This session is unavailable. Check that you’re signed in to the right account, or ask its owner to share it."

	// ---- Signing in ----

	func start() async {
		providers = await api.providers()
		guard api.token != nil else { return showSignIn() }
		do {
			async let me = api.get("/me", as: Me.self)
			async let sessions = listSessions(alone: true)
			async let projects = api.get("/projects", as: [Project].self)
			async let servers = api.get("/mcp", as: [Server].self)
			// A harness that has no schedules yet still signs in.
			async let schedules = try? self.schedules.list(alone: true)
			async let workflows = try? self.workflows.list(alone: true)
			(self.me, self.sessions, self.projects, self.servers) = try await (me, sessions, projects, servers)
			self.schedules.set(await schedules ?? [])
			if let workflows = await workflows { self.workflows.set(workflows) }
			later = defaults.dictionary(forKey: laterKey) as? [String: [String]] ?? [:]
		} catch is SignedOut {
			return
		} catch {
			signInError = "tiny-harness didn't answer. Check your connection and try again."
			return showSignIn()
		}
		phase = .signedIn
		pollOthers()
		Task { avatar = await api.avatar() }
		if case .session(let id) = pending {
			pending = nil
			if sessions.contains(where: { $0.id == id }) {
				// Count the move so the phone pushes the session over its home screen.
				open(id, history: false)
				moves += 1
				return
			}
			report(Self.unavailableSession)
		}
		let last = defaults.string(forKey: "open")
		open(sessions.first { $0.id == last }?.id, history: false)
		if case .artifact(let id, let version) = pending {
			pending = nil
			showArtifact(id, version: version)
		}
	}

	private func showSignIn() {
		phase = .signedOut
		signingInWith = nil
	}

	// What the sign-in screen says after a sign-in did not finish. The provider's own words are never shown.
	static let refusals = [
		"cancelled": "The sign-in was cancelled. Choose an account to continue.",
		"expired": "Your sign-in has ended. Sign in again to continue.",
		"no-email": "That account has no verified email address. Verify one with the provider, or use the other provider.",
		"not-invited": "Sign in with the email address the owner invited, or ask for an invitation.",
		"unavailable": "This sign-in option is unavailable. Try another one.",
		"failed": "The sign-in did not finish. Please try again.",
	]

	func signIn(with provider: String) async {
		signInError = nil
		signingInWith = provider
		defer { signingInWith = nil }
		do {
			let token = try await SignInFlow.run(api: api, provider: provider, web: web)
			api.token = token
			if persists { SavedSignIn.write(signInKey, token) }
			phase = .loading
			await start()
		} catch is WebSheet.Cancelled {
		} catch let refused as SignInFlow.Refused {
			signInError = Self.refusals[refused.reason] ?? Self.refusals["failed"]
		} catch {
			signInError = Self.refusals["failed"]
		}
	}

	func signedOut() {
		guard phase != .signedOut else { return }
		if phase == .signedIn { signInError = Self.refusals["expired"] }
		reset()
	}

	func signOut() async {
		// Also when the Worker can't be told.
		Platform.receiveNotices(false)
		await api.signOut()
		signInError = nil
		reset()
	}

	private func reset() {
		linkTask?.cancel()
		current?.unfollow()
		for session in opened.values { session.unfollow() }
		opened.removeAll()
		blanks.removeAll()
		poller?.cancel()
		listingTask?.cancel()
		api.token = nil
		device = nil
		if persists { SavedSignIn.delete(signInKey) }
		me = nil
		avatar = nil
		sessions = []
		openOlder = []
		setups = [:]
		justRead = []
		keptUnread = []
		archiving = [:]
		justArchived = nil
		usage = [:]
		sheet = nil
		renaming = nil
		mcp.reset()
		schedules.reset()
		workflows.reset()
		artifacts.reset()
		icons.reset()
		place = .session
		back = []
		forward = []
		current = blank(nil)
		showSignIn()
	}

	// ---- Sessions ----

	// A project's explicit default wins even when its plan needs connecting.
	func startingModel(_ projectId: String?) -> String {
		if let choice = projects.first(where: { $0.id == projectId })?.defaultModel, provider(for: choice) != nil { return choice }
		return model
	}

	private func refreshDefault(_ session: SessionModel) {
		guard !session.sending, !session.hasDraft, !session.choseModel else { return }
		session.model = startingModel(session.projectId)
		session.effort = effort
	}

	private func blank(_ projectId: String?) -> SessionModel {
		if let cached = blanks[projectId ?? ""] {
			refreshDefault(cached)
			return cached
		}
		let project = projects.first { $0.id == projectId }
		let session = SessionModel(id: nil, projectId: projectId, model: startingModel(projectId), effort: effort, app: self)
		if let project, !project.repo.isEmpty { session.setup = (project.repo, project.branch) }
		return session
	}

	private func remember() {
		back.append(here)
		forward.removeAll()
	}

	// Sessions opened in this window keep their transcript, so going back to one shows it at once and reads only newer
	// events.
	func open(_ id: String?, projectId: String? = nil, history: Bool = true) {
		if history { moves += 1 }
		if history, let current, place != .session || current.id != id || (id == nil && current.projectId != projectId) { remember() }
		place = .session
		current?.unfollow()
		renaming = nil
		// The iPhone starts over its list, with the last session open underneath, unread.
		if let id, history || onScreen() {
			keptUnread.remove(id)
			if sessions.contains(where: { $0.id == id && $0.unread }) { Task { await setUnread(id, false) } }
		}
		if let id, let row = sessions.first(where: { $0.id == id }) {
			// An agent may have kept or archived it before the stream opened, when the end replays as history.
			if row.running { Task { await refreshActivity() } }
			let session = opened[id] ?? {
				let made = SessionModel(id: id, projectId: row.projectId, model: row.model ?? SessionRow.legacyModel, effort: row.effort ?? effort, app: self)
				made.started = true
				opened[id] = made
				return made
			}()
			current = session
			session.follow()
			Task { await loadSetup(session) }
		} else {
			current = blank(projectId)
			blanks[projectId ?? ""] = current
		}
		defaults.set(id, forKey: "open")
	}

	// Opens a session in place of the one on show, which Back then does not return to.
	private func swap(to id: String?, projectId: String? = nil) {
		moves += 1
		swapped = moves
		open(id, projectId: projectId, history: false)
		while back.last == here { back.removeLast() }
	}

	private func loadSetup(_ session: SessionModel) async {
		guard let id = session.id, let view = try? await api.object("GET", "/sessions/\(id)") else { return }
		if let setup = view["setup"] as? [String: Any] {
			if let repo = setup["repo"] as? String { session.setup = (repo, setup["branch"] as? String ?? "") }
			session.scope = setup["scope"] as? String
			session.instructions = setup["instructions"] as? String
		}
		if view["started"] as? Bool == false { session.started = false }
		// A shared session uses its owner's connections, which are not this person's to see or switch.
		if session.host == nil { mcp.loaded(session: session, view: view) }
	}

	func hasBlankDraft(_ projectId: String?) -> Bool {
		blanks[projectId ?? ""]?.hasDraft == true
	}

	// Changing projects takes the draft and the person's choices along, unless that project has a draft of its own.
	func fresh(_ projectId: String?, carry: Bool) {
		let from = current!
		let take = carry && place == .session && from.id == nil && projectId != from.projectId && (from.hasDraft || from.choseModel) && !hasBlankDraft(projectId)
		open(nil, projectId: projectId)
		guard take, !current.sending else { return }
		current.draft = from.draft
		current.draftImages = from.draftImages
		from.draft = ""
		from.draftImages = []
		// A draft whose plan went away must still wait for an explicit choice in its new project.
		if from.choseModel || !from.connected {
			current.model = from.model
			current.choseModel = true
			from.choseModel = false
		}
		current.effort = from.effort
	}

	// A project's page is a new session in it, so what someone writes there is already in the right place.
	func showProject(_ id: String) { fresh(id, carry: false) }

	// Moving files the session elsewhere; its machine keeps its files and the connections it started with.
	func move(_ id: String, to projectId: String?) async {
		do { try await api.call("PATCH", "/sessions/\(id)", ["projectId": projectId.map { $0 as Any } ?? NSNull()]) } catch { return report(error) }
		// A session's threads are filed with it.
		for index in sessions.indices where sessions[index].id == id || sessions[index].parentId == id {
			sessions[index].projectId = projectId
			sessions[index].shared = false
			opened[sessions[index].id]?.projectId = projectId
		}
	}

	// The person left a project, which takes their sessions out of it.
	func unfile(_ project: String) {
		for index in sessions.indices where sessions[index].projectId == project && sessions[index].owner == nil {
			sessions[index].projectId = nil
			sessions[index].shared = false
			opened[sessions[index].id]?.projectId = nil
		}
	}

	// Lets the project's people open one of the person's sessions, or keeps it to themselves again.
	func setShared(_ id: String, _ shared: Bool) async {
		guard let row = sessions.first(where: { $0.id == id }), row.shared != shared, filing.insert(id).inserted else { return }
		defer { filing.remove(id) }
		func set(_ value: Bool) { if let index = sessions.firstIndex(where: { $0.id == id }) { sessions[index].shared = value } }
		set(shared)
		do { try await api.call("PATCH", "/sessions/\(id)", ["shared": shared]) } catch {
			set(!shared)
			report(error)
		}
	}

	// Sending to someone shared it.
	func shared(_ id: String) {
		if let index = sessions.firstIndex(where: { $0.id == id }) { sessions[index].shared = true }
	}

	// A session's stream says it is gone: deleted, or no longer shared with this person.
	func lost(_ id: String) {
		let row = sessions.first { $0.id == id }
		forget(Set([id] + sessions.filter { $0.parentId == id }.map(\.id)))
		if let owner = row?.owner { report("\(owner.name) stopped sharing this session.") }
	}

	// A project's starting point changed. Only the unsent session can pick it up.
	func projectSaved(_ project: Project, modelChanged: Bool) {
		guard let blank = blanks[project.id], !blank.sending else { return }
		blank.setup = project.repo.isEmpty ? nil : (project.repo, project.branch)
		if modelChanged, !blank.choseModel, !(blank.hasDraft && !blank.connected) {
			blank.model = startingModel(project.id)
		}
	}

	// ---- Places ----

	// The directory of projects, the workflows, or the artifacts.
	func show(_ place: Place, history: Bool = true) {
		if place == .schedules { return showSchedules(schedules.filter, history: history) }
		if place == .session { return open(current.id, projectId: current.projectId, history: history) }
		if history { moves += 1 }
		if history, self.place != place { remember() }
		renaming = nil
		self.place = place
	}

	// One artifact, at its latest version unless a link names another.
	func showArtifact(_ id: String, version: Int? = nil) {
		artifacts.page(id).open(version)
		show(.artifact(id))
	}

	// An artifact was deleted, so nothing goes back to it.
	func left(artifact id: String) {
		back.removeAll { $0.place == .artifact(id) }
		forward.removeAll { $0.place == .artifact(id) }
		if place == .artifact(id) { show(.artifacts, history: false) }
	}

	// One workflow, with the way one of its runs went on the map.
	func showWorkflow(_ id: String, run: Int? = nil) {
		sheet = nil
		workflows.open(id, run: run)
		show(.workflow(id))
	}

	// A workflow was deleted, so nothing goes back to it.
	func left(workflow id: String) {
		back.removeAll { $0.place == .workflow(id) }
		forward.removeAll { $0.place == .workflow(id) }
		if place == .workflow(id) { show(.workflows, history: false) }
	}

	// A schedule opens in a sheet, and a workflow on its page.
	func openSchedule(_ id: String) {
		if schedules.byId(id)?.isWorkflow == true { showWorkflow(id) } else { sheet = .schedule(id) }
	}

	// The projects the person worked in, the last one first. What a schedule or a coworker started says nothing of that.
	var usedProjects: [Project] {
		var used: [Project] = []
		for id in [current.projectId] + sessions.filter({ $0.owner == nil && !$0.run }).map(\.projectId) {
			guard let project = projects.first(where: { $0.id == id && !$0.archived }), !used.contains(where: { $0.id == id }) else { continue }
			used.append(project)
		}
		return used
	}

	// The project the quick prompt and a new workflow are most likely for.
	var recentProject: String? { usedProjects.first?.id }

	// Where a new session can work: the projects used last, the others as the directory has them, then none.
	var projectChoices: [Project?] {
		let used = usedProjects
		return used + projects.filter { project in !project.archived && !used.contains { $0.id == project.id } } + [nil]
	}

	// Starts a session with these words, beside any draft the person has.
	func begin(_ text: String, in projectId: String?, model: String, effort: String) {
		let session = unfiled()
		file(session, in: projectId)
		session.model = model
		session.effort = effort
		session.draft = text
		begin(session)
	}

	// A new session beside the one in the window, which the Mac's quick prompt writes in.
	func unfiled() -> SessionModel {
		SessionModel(id: nil, projectId: nil, model: startingModel(nil), effort: effort, app: self)
	}

	// Files a session that isn't sent yet in another project, whose default model it takes unless the person chose one.
	func file(_ session: SessionModel, in projectId: String?) {
		let project = projects.first { $0.id == projectId }
		session.projectId = project?.id
		session.setup = project.flatMap { $0.repo.isEmpty ? nil : ($0.repo, $0.branch) }
		if !session.choseModel { session.model = startingModel(project?.id) }
	}

	func begin(_ session: SessionModel) {
		moves += 1
		remember()
		place = .session
		current.unfollow()
		renaming = nil
		current = session
		Task {
			await session.send()
			// What could not be sent stays the project's draft, unless it has one.
			if session.id == nil, session.hasDraft, !hasBlankDraft(session.projectId) { blanks[session.projectId ?? ""] = session }
		}
	}

	var canGoBack: Bool { !back.isEmpty }
	var canGoForward: Bool { !forward.isEmpty }

	func goBack() {
		guard let stop = back.popLast() else { return }
		forward.append(here)
		go(stop)
	}

	func goForward() {
		guard let stop = forward.popLast() else { return }
		back.append(here)
		go(stop)
	}

	private func go(_ stop: Stop) {
		switch stop.place {
		case .session:
			let id = sessions.contains { $0.id == stop.id } ? stop.id : nil
			// A project the person left leaves the directory.
			if id == nil, let project = stop.projectId, !projects.contains(where: { $0.id == project }) { return show(.projects, history: false) }
			open(id, projectId: stop.projectId, history: false)
		case .schedules: showSchedules(schedules.filter, history: false)
		case .projects, .workflows, .workflow, .artifacts, .artifact: show(stop.place, history: false)
		}
	}

	// The calendar, for every project or one. Opening any session comes back from it.
	func showSchedules(_ filter: Schedules.Filter = .all, history: Bool = true) {
		if history { moves += 1 }
		if history, place != .schedules { remember() }
		renaming = nil
		place = .schedules
		schedules.open(filter)
	}

	// Opens the session of a run. One the calendar knows may have started after the app last listed sessions.
	func openRun(_ id: String, gone: String = "That run’s session is gone.", fromLink: Bool = false) async {
		let before = moves
		guard !Task.isCancelled else { return }
		if !sessions.contains(where: { $0.id == id }) {
			do {
				let listed = try await listSessions()
				guard !Task.isCancelled, phase == .signedIn, !fromLink || before == moves else { return }
				sessions.append(contentsOf: listed.filter { row in !sessions.contains { $0.id == row.id } })
				sessions.sort { $0.updatedAt > $1.updatedAt }
			} catch is SignedOut {
				return
			} catch {
				return report(error)
			}
		}
		guard sessions.contains(where: { $0.id == id }) else { return report(gone) }
		if fromLink { sheet = nil }
		open(id)
	}

	func projectName(_ id: String?) -> String? {
		id.flatMap { id in projects.first { $0.id == id }?.name }
	}

	// Another device or the page may have changed anything while the app was in the background, such as connecting
	// a plan in the browser, so the app reads it again when it comes back to the front.
	func refresh() async {
		guard phase == .signedIn else { return }
		let before = Set(self.sessions.map(\.id)), asked = changes
		async let me = try? api.get("/me", as: Me.self)
		async let projects = try? api.get("/projects", as: [Project].self)
		async let servers = try? api.get("/mcp", as: [Server].self)
		readShown()
		async let sessions = freshSessions()
		// The agent may have proposed a schedule, or a run may have happened, while the app was away.
		async let calendar: Void = showingSchedules ? schedules.refresh() : schedules.load()
		async let flows: Void = workflows.load()
		let (newMe, newProjects, newServers, newSessions, _, _) = await (me, projects, servers, sessions, calendar, flows)
		if let newProjects, newProjects.map(\.id) != self.projects.map(\.id) || newProjects != self.projects { self.projects = newProjects }
		if let newMe { self.me = newMe }
		if let newServers, newServers != self.servers { self.servers = newServers }
		if let newSessions {
			// A run, archived or ephemeral family may have expired while it was open on this device, and a coworker may have
			// stopped sharing one.
			let listed = Set(newSessions.map(\.id))
			let gone = Set(self.sessions.filter { ($0.owner != nil || $0.run || $0.deleteAt != nil || $0.ephemeralUntil != nil) && !listed.contains($0.id) }.map(\.id))
			if !gone.isEmpty { forget(Set(self.sessions.filter { gone.contains($0.id) || gone.contains($0.parentId ?? $0.id) }.map(\.id))) }
			// The open session keeps the running state its own stream reported to the list.
			let shown = self.sessions.first { $0.id == current.id }
			// One made here since the list was asked for may not be in it yet.
			let made = self.sessions.filter { !before.contains($0.id) && !listed.contains($0.id) }
			let merged = made + newSessions.map { row in
				var row = holdingArchived(row, since: asked)
				if let shown, row.id == shown.id { row.running = shown.running }
				return row
			}
			if merged != self.sessions { self.sessions = merged }
			for row in merged where row.owner != nil { followModel(of: row) }
		}
	}

	// `running` is false when the first message is for people and the agent has nothing to do yet.
	func created(_ session: SessionModel, _ row: SessionRow, running: Bool = true) {
		var row = row
		// A refresh can list the session before the Worker's answer to its creation arrives, as when the quick prompt
		// brings the app forward.
		if let index = sessions.firstIndex(where: { $0.id == row.id }) { row = sessions.remove(at: index) }
		row.running = running
		sessions.insert(row, at: 0)
		opened[row.id] = session
		if blanks[session.projectId ?? ""] === session { blanks[session.projectId ?? ""] = nil }
		defaults.set(row.id, forKey: "open")
	}

	func touched(_ id: String) {
		guard let index = sessions.firstIndex(where: { $0.id == id }) else { return }
		// Newer runs no longer push out a run the person writes in.
		sessions[index].run = false
		sessions[index].updatedAt = Date().timeIntervalSince1970 * 1000
		sessions.sort { $0.updatedAt > $1.updatedAt }
	}

	func runningChanged(_ id: String, _ running: Bool) {
		if let index = sessions.firstIndex(where: { $0.id == id }), sessions[index].running != running { sessions[index].running = running }
	}

	func titled(_ id: String, _ title: String) {
		if let index = sessions.firstIndex(where: { $0.id == id }), sessions[index].title != title { sessions[index].title = title }
	}

	// Choosing effort alone must not turn a project's model into the last model used everywhere.
	func choose(model choice: String? = nil, effort: String, for session: SessionModel? = nil) {
		let session = session ?? current!
		let model = choice ?? session.model
		guard session.models.contains(where: { $0.value == model }), !(session.sending && session.id == nil) else { return }
		let effort = adjustedEffort(effort, for: model)
		session.model = model
		session.effort = effort
		if let id = session.id {
			if let index = sessions.firstIndex(where: { $0.id == id }) { sessions[index].model = model; sessions[index].effort = effort }
			// One change at a time, so quick changes arrive in the order they were made.
			let previous = saving
			saving = Task {
				await previous?.value
				do { try await api.call("PATCH", "/sessions/\(id)", ["model": model, "effort": effort]) } catch { report(error) }
			}
		} else {
			if let choice {
				session.choseModel = true
				self.model = choice
			}
			self.effort = effort
		}
	}

	func rename(_ id: String, to text: String) async {
		if renaming == id { renaming = nil }
		let title = String(text.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(80))
		guard let index = sessions.firstIndex(where: { $0.id == id }), !title.isEmpty, title != sessions[index].title else { return }
		let before = sessions[index].title
		sessions[index].title = title
		do { try await api.call("PATCH", "/sessions/\(id)", ["title": title]) } catch {
			titled(id, before)
			report(error)
		}
	}

	// The id is what to restore next. A thread keeps its own deadline even while its parent must be restored first.
	func archive(for id: String?) -> (id: String, deleteAt: Double, restoreTitle: String)? {
		guard let id, let row = sessions.first(where: { $0.id == id }) else { return nil }
		if let parent = row.parentId, let deadline = sessions.first(where: { $0.id == parent })?.deleteAt {
			return (parent, row.deleteAt ?? deadline, row.deleteAt == nil ? "Restore Session" : "Restore Session First")
		}
		guard let deleteAt = row.deleteAt else { return nil }
		return (id, deleteAt, row.parentId == nil ? "Restore Session" : "Restore Thread")
	}

	func keep(_ id: String) async {
		guard sessions.contains(where: { $0.id == id && $0.expires }), filing.insert(id).inserted else { return }
		defer { filing.remove(id) }
		do {
			let answer = try await api.object("PATCH", "/sessions/\(id)", ["keep": true])
			guard answer["kept"] as? Bool == true else { return report("The session couldn’t be kept. Try again.") }
			if let index = sessions.firstIndex(where: { $0.id == id }) {
				sessions[index].ephemeralUntil = nil
				sessions[index].run = false
			}
		} catch { report(error) }
	}

	func setArchived(_ id: String, _ archived: Bool) async { await file(id, archived)?.value }

	// Shows the change at once and goes back if the Worker refuses. The task ends when the Worker has answered.
	private func file(_ id: String, _ archived: Bool) -> Task<Void, Never>? {
		guard let row = sessions.first(where: { $0.id == id }), (row.deleteAt != nil) != archived, !filing.contains(id) else { return nil }
		// The Worker archives nothing that runs. What the app last heard may be old, so ask before anything moves.
		let busy = archived && sessions.contains { $0.running && ($0.id == id || $0.parentId == id) }
		if busy { filing.insert(id) }
		changes += 1
		let number = changes, earlier = archiving[id]
		let task = Task {
			defer { if busy { filing.remove(id) } }
			await earlier?.task.value
			var failure: Error?
			do {
				let answer = try await api.object("PATCH", "/sessions/\(id)", ["archived": archived])
				archiving[id]?.saved = Deadlines(deleteAt: answer["deleteAt"] as? Double)
			} catch { failure = error }
			// A later change to the same session speaks for this one.
			guard let last = archiving[id], last.number == number else { return }
			if busy, failure == nil { showArchived(id, archived) }
			archiving[id] = nil
			changes += 1
			filed[id] = changes
			guard let index = sessions.firstIndex(where: { $0.id == id }) else { return }
			sessions[index].deadlines = last.saved
			guard let failure else { return }
			if justArchived?.id == id { justArchived = nil }
			// By now the person may be somewhere else, so the alert names the session.
			if (failure as? APIError)?.status == 409 { report(failure) } else {
				let title = Words.title(sessions[index].title)
				report(archived ? "Couldn’t archive “\(title)”. It’s back in the list." : "Couldn’t restore “\(title)”. It’s still archived.")
			}
			// The answer may have been lost after the Worker made the change.
			refreshSessionsSoon()
		}
		archiving[id] = Archiving(number: number, task: task, saved: earlier?.saved ?? row.deadlines)
		if !busy { showArchived(id, archived) }
		return task
	}

	// Archiving the session on show, or the one its thread is in, goes on to the next one. One archived from the list, or
	// by its agent, moves nobody.
	private func showArchived(_ id: String, _ archived: Bool) {
		guard let index = sessions.firstIndex(where: { $0.id == id }) else { return }
		let onShow = onScreen() && (shown == id || shown.flatMap(parent(of:))?.id == id)
		let from = archived && onShow ? shown : nil
		let next = next(to: sessions[index])
		sessions[index].deadlines = Deadlines(deleteAt: archived ? Date().timeIntervalSince1970 * 1000 + 7 * 86_400_000 : nil)
		if !archived, justArchived?.id == id { justArchived = nil }
		guard let from else { return }
		swap(to: next.id, projectId: next.projectId)
		justArchived = Archived(id: id, from: from, landed: current)
		offering?.cancel()
		offering = Task { [weak self] in
			try? await Task.sleep(for: .seconds(8))
			if !Task.isCancelled { self?.justArchived = nil }
		}
	}

	// Restores what was just archived and returns to it.
	func undoArchive() async {
		guard let was = justArchived, let restoring = file(was.id, false) else { return }
		if place == .session, current === was.landed { swap(to: was.from) } else { open(was.from) }
		await restoring.value
	}

	// A message to a session, or to a thread of one, must not overtake its restore.
	func waitForRestore(of id: String) async {
		let parent = parent(of: id)?.id
		await archiving[id]?.task.value
		if let parent { await archiving[parent]?.task.value }
	}

	// A list the Worker read before the last archive or restore must not undo it.
	private func holdingArchived(_ item: SessionRow, since asked: Int) -> SessionRow {
		guard archiving[item.id] != nil || filed[item.id, default: 0] > asked, let row = sessions.first(where: { $0.id == item.id }) else { return item }
		var item = item
		item.deadlines = row.deadlines
		return item
	}

	// Sessions and threads are archived first, and only what is archived offers Delete.
	func canDelete(_ row: SessionRow) -> Bool {
		row.owner == nil && archive(for: row.id) != nil
	}

	// Asks first: a deleted session cannot come back.
	func delete(_ id: String) async {
		guard let row = sessions.first(where: { $0.id == id }), canDelete(row) else { return }
		let under = sessions.filter { $0.parentId == id }
		let thread = row.parentId != nil
		let too = under.isEmpty ? "" : under.count == 1 ? ", and so is its thread" : ", and so are its \(under.count) threads"
		let sure = await Platform.confirm(Question(
			title: thread ? "Delete this thread?" : "Delete “\(Words.title(row.title))”?",
			message: "Its container, its files, and its conversation are deleted\(too). This cannot be undone.",
			confirm: thread ? "Delete Thread" : "Delete Session"
		))
		guard sure else { return }
		do { try await api.call("DELETE", "/sessions/\(id)") } catch { return report(error) }
		forget(Set([id] + under.map(\.id)))
	}

	// Takes deleted sessions out of the list, whoever deleted them. When the open one is among them, an open thread
	// goes back to its session, and anything else to a new session in the same project.
	func forget(_ gone: Set<String>) {
		let shown = sessions.first { $0.id == current.id }
		sessions.removeAll { gone.contains($0.id) }
		for each in gone {
			opened[each]?.unfollow()
			opened[each] = nil
		}
		back.removeAll { $0.id.map(gone.contains) ?? false }
		forward.removeAll { $0.id.map(gone.contains) ?? false }
		guard let id = current.id, gone.contains(id) else { return }
		// The window stays where it is: the session may have been deleted from the list while the calendar shows.
		let was = place
		if let parent = shown?.parentId, sessions.contains(where: { $0.id == parent }) { open(parent, history: false) } else {
			open(nil, projectId: projects.contains { $0.id == shown?.projectId } ? shown?.projectId : nil, history: false)
		}
		place = was
	}

	// Only the open session has a live stream. Even there, the list tells us when the agent keeps or archives it.
	private func pollOthers() {
		poller?.cancel()
		poller = Task { [weak self] in
			var ticks = 0
			while !Task.isCancelled {
				try? await Task.sleep(for: .seconds(4))
				ticks += 1
				guard let self, !Task.isCancelled else { return }
				if self.schedules.due { await self.schedules.load() }
				await self.workflows.tick()
				if self.sessions.contains(where: { $0.running && ($0.id != self.current.id || $0.ephemeralUntil != nil) }) {
					await self.refreshActivity()
				}
				// A coworker can mention someone while nothing runs.
				if ticks % 5 == 0, self.projects.contains(where: \.takesShares) { self.refreshSessionsSoon() }
			}
		}
	}

	// Don't undo a Keep, Archive or Restore that finished while the list was on its way.
	private func mergeDeadlines(_ item: SessionRow, at index: Int, before: [SessionRow]) {
		let row = sessions[index]
		guard row.deleteAt != item.deleteAt || row.ephemeralUntil != item.ephemeralUntil,
		      let old = before.first(where: { $0.id == item.id }),
		      old.deleteAt == row.deleteAt, old.ephemeralUntil == row.ephemeralUntil else { return }
		sessions[index].deleteAt = item.deleteAt
		sessions[index].ephemeralUntil = item.ephemeralUntil
	}

	// Everything about a coworker's session is theirs to change, so the list's word replaces what is here. The open one
	// keeps the running state its own stream reports.
	private func mergeShared(_ item: SessionRow, at index: Int) -> Bool {
		var item = item
		if item.id == current.id { item.running = sessions[index].running }
		guard item != sessions[index] else { return false }
		sessions[index] = item
		followModel(of: item)
		return true
	}

	private func followModel(of row: SessionRow) {
		guard let session = opened[row.id] else { return }
		if let model = row.model, session.model != model { session.model = model }
		if let effort = row.effort, session.effort != effort { session.effort = effort }
	}

	private func refreshActivity() async {
		let before = sessions
		guard let fresh = await freshSessions() else { return }
		for item in fresh {
			guard let index = sessions.firstIndex(where: { $0.id == item.id }) else { continue }
			// A coworker's session finishing is their news.
			if item.owner != nil {
				_ = mergeShared(item, at: index)
				continue
			}
			mergeDeadlines(item, at: index, before: before)
			guard item.id != current.id else { continue }
			if sessions[index].running != item.running || sessions[index].title != item.title {
				sessions[index].running = item.running
				sessions[index].title = item.title
			}
		}
	}

	// ---- The account ----

	func refreshMe() {
		Task {
			try? await Task.sleep(for: .milliseconds(500))
			if let me = try? await api.get("/me", as: Me.self) { self.me = me }
		}
	}

	// Opens a page of Settings, or Settings itself.
	func showSettings(_ page: Sheet? = nil) {
		if let show = Platform.showSettings { show(page) } else { sheet = page ?? .preferences }
	}

	func planEnded(_ plan: Plan) {
		me?[plan]?.state = "ended"
		sheet = .plan(plan)
	}

	func connected(_ plan: Plan, info: PlanInfo) {
		me?[plan] = info
		refreshMe()
	}

	@discardableResult func disconnect(_ plan: Plan) async -> Bool {
		let message = switch plan {
		case .codex: "This stops all Codex turns and erases its conversation memory. Your messages and project files stay."
		case .gemini: "This stops all Gemini sessions and erases Gemini’s conversation memory. Your messages and project files stay."
		case .claude: "This stops Claude turns and removes the private login, conversation memory and private fork points. Your messages and files stay. Revoke access separately in Claude Code settings on claude.ai."
		}
		let sure = await Platform.confirm(Question(
			title: "Disconnect \(planName(plan))?",
			message: message,
			confirm: "Disconnect"
		))
		guard sure else { return false }
		do { try await api.call("DELETE", "/\(plan.rawValue)") } catch {
			report(error)
			return false
		}
		me?[plan] = nil
		return true
	}

	// Explicit browser commands opt out of Universal Links. Copied links keep the normal behavior.
	func browserAddress(_ id: String?) -> URL {
		id.map { URL(string: "/s/\($0)#no_universal_links", relativeTo: api.base)!.absoluteURL } ?? api.base
	}

	// ---- The plan's usage ----

	private func usageKey(_ plan: Plan) -> String { "usage:\(plan.rawValue):\(me?.profile?.email ?? "")" }

	func showUsage(_ info: [String: Any]?, for plan: Plan, at: Double? = nil) {
		guard me?[plan]?.state == "connected", let provider = catalog.first(where: { $0.plan == plan }),
		      let windows = info?["unifiedWindows"] as? [String: [String: Any]] else { return }
		if let at, let connected = me?[plan]?.connectedAt, at < connected { return }
		let key = usageKey(plan)
		if let latest = defaults.dictionary(forKey: key)?["at"] as? Double, latest > (at ?? 0) { return }
		var values: [String: Int] = [:]
		for (key, window) in windows {
			if let used = window["utilization"] as? Double { values[key] = Int(exactly: (used * 100).rounded()) }
		}
		let shown = labeled(values, for: provider)
		guard !shown.isEmpty else { return }
		var reading: [String: Any] = ["values": values]
		reading["connectedAt"] = me?[plan]?.connectedAt
		reading["at"] = at
		defaults.set(reading, forKey: key)
		usage[plan] = shown
	}

	// Cache only the numbers. The Worker can change which windows to show and what to call them.
	private func labeled(_ values: [String: Int], for provider: ModelProvider) -> [(name: String, percent: Int)] {
		var keys = provider.usageWindows.keys.sorted()
		if provider.showOtherUsageWindows == true {
			keys += values.keys.filter { provider.usageWindows[$0] == nil }.sorted()
		}
		return keys.compactMap { key in values[key].map { (provider.usageWindows[key] ?? key, $0) } }
	}

	private func restoreUsage() {
		usage = [:]
		// Before the catalog, only Claude wrote a reading, as JSON under the account's email.
		let legacy = "usage:\(me?.profile?.email ?? "")"
		if let data = defaults.data(forKey: legacy) {
			if defaults.object(forKey: usageKey(.claude)) == nil {
				showUsage(try? JSONSerialization.jsonObject(with: data) as? [String: Any], for: .claude)
			}
			defaults.removeObject(forKey: legacy)
		}
		for provider in catalog {
			guard let plan = provider.plan else { continue }
			let key = usageKey(plan)
			guard let reading = defaults.dictionary(forKey: key) else { continue }
			guard me?[plan]?.state == "connected", reading["connectedAt"] as? Double == me?[plan]?.connectedAt else {
				defaults.removeObject(forKey: key)
				continue
			}
			if let values = reading["values"] as? [String: Int] { usage[plan] = labeled(values, for: provider) }
		}
	}

	// ---- Notices ----

	// Something the person asked for failed. The platform says so, on the Mac in an alert on the window. A change that
	// worked shows in the window itself and needs no notice.
	func report(_ text: String) { Platform.report(text) }

	func report(_ error: Error) {
		if error is SignedOut || error is CancellationError { return }
		Platform.report(error.localizedDescription)
	}

	// A turn that ends while the window is in the background says so, the way a person would want from a long task.
	func askToNotify() {
		guard !asked, persists, Platform.notifies || me?.push == true else { return }
		asked = true
		Task {
			guard (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) == true else { return }
			Platform.receiveNotices(true)
		}
	}

	// The iPhone's address for notifications, which the Worker keeps with this sign-in. Apple can change it, so the app
	// asks for it each time it opens.
	func addDevice(_ token: String) async {
		guard phase == .signedIn, persists, device != token else { return }
		if (try? await api.call("PUT", "/devices", ["token": token])) != nil { device = token }
	}

	func turnEnded(_ id: String, stopped: Bool) {
		// The Worker reports the agent's archive request to the registry just after emitting turn_end.
		refreshSessionsSoon()
		guard !stopped else { return }
		// Seen as it ended, so it is not unread on another device either.
		if watching(id) { Task { await setUnread(id, false) } }
		// Nothing else asks for the list once the last turn is over, and the first request can beat the registry.
		else { Task { try? await Task.sleep(for: .seconds(3)); refreshSessionsSoon() } }
	}

	// ---- Read, unread and muted ----

	private func watching(_ id: String) -> Bool { shown == id && onScreen() && Platform.isActive() }

	private func readShown() {
		guard let id = shown, watching(id), !keptUnread.contains(id), sessions.contains(where: { $0.id == id && $0.unread }) else { return }
		Task { await setUnread(id, false) }
	}

	// The list as the Worker has it now. What just turned unread notifies, and nothing else does: that is how the list
	// and the notifications always agree on what is worth a look.
	private func freshSessions() async -> [SessionRow]? {
		let asked = changes
		guard var fresh = try? await listSessions() else { return nil }
		for index in fresh.indices {
			fresh[index] = holdingArchived(fresh[index], since: asked)
			let item = fresh[index]
			let local = sessions.firstIndex { $0.id == item.id }
			if let local, changed[item.id, default: 0] > asked {
				fresh[index].unread = sessions[local].unread
				fresh[index].muted = sessions[local].muted
				fresh[index].mention = sessions[local].mention
				continue
			}
			if item.unread, watching(item.id), !keptUnread.contains(item.id) {
				fresh[index].unread = false
				fresh[index].mention = nil
				Task { await setUnread(item.id, false) }
			} else if let mention = item.mention, mention.at > local.flatMap({ sessions[$0].mention?.at }) ?? 0 {
				notify(item, mention)
			} else if item.unread, item.mention == nil, !item.running, local.map({ !sessions[$0].unread }) ?? true {
				notify(item)
			}
			if let local, sessions[local].unread != fresh[index].unread || sessions[local].muted != item.muted || sessions[local].mention != fresh[index].mention {
				sessions[local].unread = fresh[index].unread
				sessions[local].muted = item.muted
				sessions[local].mention = fresh[index].mention
			}
		}
		return fresh
	}

	func setUnread(_ id: String, _ unread: Bool) async {
		if unread, shown == id { keptUnread.insert(id) }
		if !unread, sessions.contains(where: { $0.id == id && $0.unread }) { justRead.insert(id) }
		await mark([id], ["unread": unread]) { $0.unread = unread; $0.mention = nil }
	}

	func setMuted(_ id: String, _ muted: Bool) async {
		guard let row = sessions.first(where: { $0.id == id }) else { return }
		let covered = row.mutesSchedule ? sessions.filter { $0.mutesSchedule && $0.scheduleId == row.scheduleId }.map(\.id) : []
		justRead.formUnion(sessions.filter { ($0.id == id || covered.contains($0.id)) && $0.unread }.map(\.id))
		await mark([id] + covered.filter { $0 != id }, ["muted": muted]) { $0.muted = muted; $0.unread = false; $0.mention = nil }
	}

	// Shows the change at once. Failing to say that something was read is worth no alert: the next look says it again.
	private func mark(_ ids: [String], _ body: [String: Bool], _ change: (inout SessionRow) -> Void) async {
		let before = sessions.filter { ids.contains($0.id) }
		for index in sessions.indices where ids.contains(sessions[index].id) { change(&sessions[index]) }
		for id in ids { changed[id] = .max }
		var failure: Error?
		do { try await api.call("PUT", "/sessions/\(ids[0])/mark", body) } catch { failure = error }
		changes += 1
		for id in ids { changed[id] = changes }
		guard let failure else { return }
		for row in before {
			guard let index = sessions.firstIndex(where: { $0.id == row.id }) else { continue }
			sessions[index].unread = row.unread
			sessions[index].muted = row.muted
			sessions[index].mention = row.mention
		}
		if body["unread"] != false { report(failure) }
	}

	// Says the news itself, so the person can tell from the notification whether to come back for it.
	private func notify(_ row: SessionRow, _ mention: Mention? = nil) {
		guard Platform.notifies, !Platform.isActive() else { return }
		Task {
			// Tiny names people in its answer.
			let named = mention != nil && mention?.by != "Tiny"
			let news = try? await api.get("/sessions/\(row.id)/news\(named ? "?named=1" : "")", as: News.self)
			// It may have been read meanwhile, here or on another device.
			guard !Platform.isActive(), sessions.first(where: { $0.id == row.id })?.unread != false else { return }
			post(Self.notice(row, mention, news))
		}
	}

	private static func notice(_ row: SessionRow, _ mention: Mention?, _ news: News?) -> Notice {
		let title = Words.title(row.title)
		let text = news.flatMap { $0.kind == .answer ? Markdown.opening($0.text ?? "") : $0.text?.nonEmpty }
		if let mention {
			guard let text else { return Notice(session: row.id, title: title, body: "\(mention.by) mentioned you.") }
			return Notice(session: row.id, title: title, subtitle: "\(mention.by) mentioned you", body: text)
		}
		switch news?.kind {
		case .failed: return Notice(session: row.id, title: title, subtitle: "Failed", body: text ?? "Open the session to see what happened.")
		case .question: return Notice(session: row.id, title: title, subtitle: "Waits for your answer", body: text ?? "")
		case .answer, .message: return Notice(session: row.id, title: title, body: text ?? "The agent finished.")
		// Without an answer from the Worker, nobody knows how it went.
		case nil: return Notice(session: row.id, title: title, body: "There is something new to read.")
		}
	}

	private static func postNotification(_ notice: Notice) {
		let content = UNMutableNotificationContent()
		content.title = notice.title
		content.subtitle = notice.subtitle
		content.body = notice.body
		content.userInfo = ["session": notice.session]
		UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: notice.session, content: content, trigger: nil))
		Platform.requestAttention()
	}
}
