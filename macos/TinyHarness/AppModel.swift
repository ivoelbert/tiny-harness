// What the app knows: who is signed in, their sessions, projects and MCP servers, the session that is open, and the
// plan's usage. It is the Mac counterpart of public/app.js and public/state.js.
import AppKit
import Foundation
import Observation
import UserNotifications

@MainActor @Observable
final class AppModel {
	enum Phase { case loading, signedOut, signedIn }

	var phase: Phase = .loading
	var me: Me?
	var avatar: NSImage?
	var sessions: [SessionRow] = []
	var projects: [Project] = []
	var servers: [Server] = []
	var providers: [ProviderInfo] = []
	var current: SessionModel!
	var signInError: String?
	var signingInWith: String?
	var usage: [(name: String, percent: Int)] = []
	// The dialog that is open, if any (Dialogs.swift).
	var dialog: Dialog?
	// The session Find moves to another project, and the name Find hands to a new project.
	var moving: String?
	var newProjectName: String?
	// Whether the project created from Find takes along the draft of the new session being written.
	var newProjectCarry = false
	// Where the header's title is being renamed in place.
	var renamingTitle = false
	// The calendar of schedules takes the open session's place. The session stays as it is underneath.
	var showingSchedules = false
	var toastText: String?
	var toastFailed = false
	var renaming: String?

	@ObservationIgnored let api: API
	// MCP connections: the account's and each project's servers, and signing in to them (Connections.swift).
	@ObservationIgnored var mcp: MCP!
	// Schedules: the account's schedules, the calendar's place, and what the person answered the agent (Schedules.swift).
	@ObservationIgnored var schedules: Schedules!
	let updater = Updater()
	@ObservationIgnored private var opened: [String: SessionModel] = [:]
	@ObservationIgnored private var blanks: [String: SessionModel] = [:]
	@ObservationIgnored private var toastTask: Task<Void, Never>?
	@ObservationIgnored private var poller: Task<Void, Never>?
	@ObservationIgnored private let flow = SignInFlow()
	@ObservationIgnored private var asked = false
	@ObservationIgnored private var saving: Task<Void, Never>?
	// The places this window showed, for Back and Forward (⌘[ and ⌘]): a session, a new session in a project (a nil
	// `id`), or the calendar of schedules.
	private typealias Place = (id: String?, projectId: String?, schedules: Bool)
	private var back: [Place] = []
	private var forward: [Place] = []
	private var here: Place { (current.id, current.projectId, showingSchedules) }
	// The list of sessions with the runs of schedules, which the Worker leaves out unless asked. The app keeps them so
	// a run opens like any session, and leaves them out of its own lists.
	private static let sessionsPath = "/sessions?runs=1"

	var model: String {
		get { UserDefaults.standard.string(forKey: "model").flatMap { m in MODELS.first { $0.value == m }?.value } ?? "opus" }
		set { UserDefaults.standard.set(newValue, forKey: "model") }
	}
	var effort: String {
		get { UserDefaults.standard.string(forKey: "effort").flatMap { e in EFFORTS.first { $0.value == e }?.value } ?? "high" }
		set { UserDefaults.standard.set(newValue, forKey: "effort") }
	}

	var claudeState: String { me?.claude?.state ?? "none" }
	var connected: Bool { claudeState == "connected" }
	var project: Project? { projects.first { $0.id == current?.projectId } }

	// The sessions whose threads the person folded away, kept for this Mac.
	private(set) var folded = Set(UserDefaults.standard.stringArray(forKey: "folded") ?? [])
	@ObservationIgnored private var threadsTask: Task<Void, Never>?

	func fold(_ id: String) {
		if folded.remove(id) == nil { folded.insert(id) }
		UserDefaults.standard.set(folded.filter { id in sessions.contains { $0.id == id } }.sorted(), forKey: "folded")
	}

	// The session whose agent started `id`, when `id` is a thread.
	func parent(of id: String?) -> SessionRow? {
		guard let parent = sessions.first(where: { $0.id == id })?.parentId else { return nil }
		return sessions.first { $0.id == parent }
	}

	// The agent started a thread, wrote to one, or deleted one. Several in a row are read with one request.
	// History names threads the list already holds, which need no request.
	func threadsChanged(_ thread: String, live: Bool) {
		#if DEBUG
		if Fixture.active { return }
		#endif
		guard live || !sessions.contains(where: { $0.id == thread }) else { return }
		threadsTask?.cancel()
		threadsTask = Task {
			try? await Task.sleep(for: .milliseconds(300))
			guard !Task.isCancelled, let listed = try? await api.get(Self.sessionsPath, as: [SessionRow].self), !Task.isCancelled else { return }
			// Only threads leave the list here, because a session made a moment ago can be missing from it.
			let ids = Set(listed.map(\.id))
			let gone = Set(sessions.filter { $0.parentId != nil && !ids.contains($0.id) }.map(\.id))
			if !gone.isEmpty { forget(gone) }
			var changed = false
			for item in listed {
				if let index = sessions.firstIndex(where: { $0.id == item.id }) {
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

	init() {
		let server = UserDefaults.standard.string(forKey: "server").flatMap(URL.init(string:)) ?? DEFAULT_SERVER
		api = API(base: server, token: SavedSignIn.read(server.absoluteString))
		api.onSignedOut = { [weak self] in self?.signedOut() }
		current = blank(nil)
		mcp = MCP(app: self)
		schedules = Schedules(app: self)
	}

	private var signInKey: String { api.base.absoluteString }

	// ---- Signing in ----

	func start() async {
		#if DEBUG
		if Fixture.active {
			Fixture.load(into: self)
			return
		}
		#endif
		providers = await api.providers()
		guard api.token != nil else { return showSignIn() }
		do {
			async let me = api.get("/me", as: Me.self)
			async let sessions = api.get(Self.sessionsPath, as: [SessionRow].self)
			async let projects = api.get("/projects", as: [Project].self)
			async let servers = api.get("/mcp", as: [Server].self)
			// A harness that has no schedules yet still signs in.
			async let schedules = try? api.get("/schedules", as: [Schedule].self)
			(self.me, self.sessions, self.projects, self.servers) = try await (me, sessions, projects, servers)
			self.schedules.set(await schedules ?? [])
		} catch is SignedOut {
			return
		} catch {
			signInError = "tiny-harness didn't answer. Check your connection and try again."
			return showSignIn()
		}
		phase = .signedIn
		restoreUsage()
		pollOthers()
		Task { avatar = await api.avatar() }
		let last = UserDefaults.standard.string(forKey: "open")
		open(sessions.first { $0.id == last }?.id)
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
		"not-invited": "tiny-harness is invite-only for now, and that account isn't on the list yet.",
		"unavailable": "That way of signing in is not set up on this tiny-harness.",
		"failed": "The sign-in did not finish. Please try again.",
	]

	func signIn(with provider: String) async {
		signInError = nil
		signingInWith = provider
		defer { signingInWith = nil }
		do {
			let token = try await flow.run(api: api, provider: provider)
			api.token = token
			SavedSignIn.write(signInKey, token)
			phase = .loading
			await start()
		} catch is SignInFlow.Cancelled {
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
		await api.signOut()
		signInError = nil
		reset()
	}

	private func reset() {
		current?.unfollow()
		for session in opened.values { session.unfollow() }
		opened.removeAll()
		blanks.removeAll()
		poller?.cancel()
		api.token = nil
		SavedSignIn.delete(signInKey)
		me = nil
		avatar = nil
		sessions = []
		usage = []
		dialog = nil
		mcp.reset()
		schedules.reset()
		showingSchedules = false
		back = []
		forward = []
		current = blank(nil)
		showSignIn()
	}

	// ---- Sessions ----

	private func blank(_ projectId: String?) -> SessionModel {
		let session = SessionModel(id: nil, projectId: projectId, model: model, effort: effort, app: self)
		if let project = projects.first(where: { $0.id == projectId }), !project.repo.isEmpty { session.setup = (project.repo, project.branch) }
		return session
	}

	// Sessions opened in this window keep their transcript, so going back to one shows it at once and reads only newer
	// events.
	func open(_ id: String?, projectId: String? = nil, history: Bool = true) {
		if history, let current, showingSchedules || current.id != id || (id == nil && current.projectId != projectId) {
			back.append(here)
			forward.removeAll()
		}
		showingSchedules = false
		current?.unfollow()
		renaming = nil
		renamingTitle = false
		if let id, let row = sessions.first(where: { $0.id == id }) {
			let session = opened[id] ?? {
				let made = SessionModel(id: id, projectId: row.projectId, model: row.model ?? model, effort: row.effort ?? effort, app: self)
				made.started = true
				opened[id] = made
				return made
			}()
			current = session
			session.follow()
			Task { await loadSetup(session) }
		} else {
			let key = projectId ?? ""
			current = blanks[key] ?? blank(projectId)
			blanks[key] = current
		}
		UserDefaults.standard.set(id, forKey: "open")
	}

	private func loadSetup(_ session: SessionModel) async {
		#if DEBUG
		if Fixture.active { return }
		#endif
		guard let id = session.id, let view = try? await api.object("GET", "/sessions/\(id)") else { return }
		if let setup = view["setup"] as? [String: Any] {
			if let repo = setup["repo"] as? String { session.setup = (repo, setup["branch"] as? String ?? "") }
			session.scope = setup["scope"] as? String
			session.instructions = setup["instructions"] as? String
		}
		if view["started"] as? Bool == false { session.started = false }
		mcp.loaded(session: session, view: view)
	}

	func hasDraft(_ id: String) -> Bool {
		!(opened[id]?.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
	}

	func hasBlankDraft(_ projectId: String?) -> Bool {
		!(blanks[projectId ?? ""]?.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
	}

	// A new session in a project. Changing the project of the new session being written takes its draft, model, and
	// effort along, unless that project already has a draft of its own.
	func fresh(_ projectId: String?, carry: Bool) {
		let from = current!
		let take = carry && from.id == nil && projectId != from.projectId && !from.draft.isEmpty && !hasBlankDraft(projectId)
		open(nil, projectId: projectId)
		guard take else { return }
		current.draft = from.draft
		from.draft = ""
		choose(model: from.model, effort: from.effort)
	}

	// Moving files the session elsewhere; its machine keeps its files and the connections it started with.
	func move(_ id: String, to projectId: String?) async {
		do { try await api.call("PATCH", "/sessions/\(id)", ["projectId": projectId.map { $0 as Any } ?? NSNull()]) } catch { return toast(error.localizedDescription, failed: true) }
		// A session's threads are filed with it.
		for index in sessions.indices where sessions[index].id == id || sessions[index].parentId == id {
			sessions[index].projectId = projectId
			opened[sessions[index].id]?.projectId = projectId
		}
		toast("Moved to \(projects.first { $0.id == projectId }?.name ?? "No project")")
	}

	func find(_ mode: FinderMode, moving id: String? = nil) {
		moving = id
		dialog = .finder(mode)
	}

	func newProject(named name: String, carry: Bool = false) {
		newProjectName = name.isEmpty ? nil : name
		newProjectCarry = carry
		dialog = .projectEditor(nil)
	}

	// A project's repository or branch changed: new sessions written in it start from the new place.
	func projectSaved(_ project: Project) {
		guard let blank = blanks[project.id], !blank.sending else { return }
		blank.setup = project.repo.isEmpty ? nil : (project.repo, project.branch)
	}

	var canGoBack: Bool { !back.isEmpty }
	var canGoForward: Bool { !forward.isEmpty }

	func goBack() {
		guard let place = back.popLast() else { return }
		forward.append(here)
		go(place)
	}

	func goForward() {
		guard let place = forward.popLast() else { return }
		back.append(here)
		go(place)
	}

	private func go(_ place: Place) {
		if place.schedules { return showSchedules(schedules.filter, history: false) }
		open(sessions.contains { $0.id == place.id } ? place.id : nil, projectId: place.projectId, history: false)
	}

	// ---- Schedules ----

	// The calendar, for every project or one. Opening any session comes back from it.
	func showSchedules(_ filter: Schedules.Filter = .all, history: Bool = true) {
		if history, !showingSchedules {
			back.append(here)
			forward.removeAll()
		}
		dialog = nil
		renaming = nil
		renamingTitle = false
		showingSchedules = true
		schedules.open(filter)
	}

	// Opens the session of a run. One the calendar knows may have started after the app last listed sessions.
	func openRun(_ id: String, gone: String = "That run’s session is gone.") async {
		if !sessions.contains(where: { $0.id == id }) {
			do {
				let listed = try await api.get(Self.sessionsPath, as: [SessionRow].self)
				sessions.append(contentsOf: listed.filter { row in !sessions.contains { $0.id == row.id } })
				sessions.sort { $0.updatedAt > $1.updatedAt }
			} catch is SignedOut {
				return
			} catch {
				return toast(error.localizedDescription, failed: true)
			}
		}
		guard sessions.contains(where: { $0.id == id }) else { return toast(gone, failed: true) }
		open(id)
	}

	func projectName(_ id: String?) -> String? {
		id.flatMap { id in projects.first { $0.id == id }?.name }
	}

	// Another device or the page may have changed anything while the app was in the background, such as connecting
	// Claude in the browser, so the app reads it again when it comes back to the front.
	func refresh() async {
		guard phase == .signedIn else { return }
		#if DEBUG
		if Fixture.active { return }
		#endif
		async let me = try? api.get("/me", as: Me.self)
		async let projects = try? api.get("/projects", as: [Project].self)
		async let servers = try? api.get("/mcp", as: [Server].self)
		async let sessions = try? api.get(Self.sessionsPath, as: [SessionRow].self)
		// The agent may have proposed a schedule, or a run may have happened, while the app was away.
		async let calendar: Void = showingSchedules ? schedules.refresh() : schedules.load()
		let (newMe, newProjects, newServers, newSessions, _) = await (me, projects, servers, sessions, calendar)
		if let newMe { self.me = newMe; restoreUsage() }
		if let newProjects, newProjects.map(\.id) != self.projects.map(\.id) || newProjects != self.projects { self.projects = newProjects }
		if let newServers, newServers != self.servers { self.servers = newServers }
		if let newSessions {
			// The open session keeps the running state its own stream reports.
			let merged = newSessions.map { row in
				var row = row
				if row.id == current.id { row.running = current.running }
				return row
			}
			if merged != self.sessions { self.sessions = merged }
		}
	}

	func created(_ session: SessionModel, _ row: SessionRow) {
		var row = row
		row.running = true
		sessions.insert(row, at: 0)
		opened[row.id] = session
		blanks[session.projectId ?? ""] = nil
		UserDefaults.standard.set(row.id, forKey: "open")
	}

	func touched(_ id: String) {
		guard let index = sessions.firstIndex(where: { $0.id == id }) else { return }
		// A run the person writes in becomes one of the project's sessions.
		sessions[index].run = false
		sessions[index].updatedAt = Date().timeIntervalSince1970 * 1000
		sessions.sort { $0.updatedAt > $1.updatedAt }
	}

	func runningChanged(_ id: String, _ running: Bool) {
		if let index = sessions.firstIndex(where: { $0.id == id }) { sessions[index].running = running }
	}

	func titled(_ id: String, _ title: String) {
		if let index = sessions.firstIndex(where: { $0.id == id }), sessions[index].title != title { sessions[index].title = title }
	}

	func choose(model: String, effort: String) {
		current.model = model
		current.effort = effort
		if let id = current.id {
			if let index = sessions.firstIndex(where: { $0.id == id }) { sessions[index].model = model; sessions[index].effort = effort }
			// One change at a time, so quick changes arrive in the order they were made.
			let previous = saving
			saving = Task {
				await previous?.value
				do { try await api.call("PATCH", "/sessions/\(id)", ["model": model, "effort": effort]) } catch { toast(error.localizedDescription, failed: true) }
			}
		} else {
			self.model = model
			self.effort = effort
		}
	}

	func rename(_ id: String, to text: String) async {
		renaming = nil
		renamingTitle = false
		let title = String(text.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(80))
		guard let index = sessions.firstIndex(where: { $0.id == id }), !title.isEmpty, title != sessions[index].title else { return }
		let before = sessions[index].title
		sessions[index].title = title
		do { try await api.call("PATCH", "/sessions/\(id)", ["title": title]) } catch {
			titled(id, before)
			toast(error.localizedDescription, failed: true)
		}
	}

	func delete(_ id: String) async {
		let alert = NSAlert()
		let row = sessions.first { $0.id == id }
		let under = sessions.filter { $0.parentId == id }
		let thread = row?.parentId != nil
		alert.messageText = thread ? "Delete this thread?" : "Delete this session?"
		let too = under.isEmpty ? "" : under.count == 1 ? ", and so is its thread" : ", and so are its \(under.count) threads"
		alert.informativeText = "Its container, its files, and its conversation are deleted\(too). This cannot be undone."
		alert.addButton(withTitle: thread ? "Delete Thread" : "Delete Session").hasDestructiveAction = true
		alert.addButton(withTitle: "Cancel")
		guard alert.runModal() == .alertFirstButtonReturn else { return }
		do { try await api.call("DELETE", "/sessions/\(id)") } catch { return toast(error.localizedDescription, failed: true) }
		forget(Set([id] + under.map(\.id)))
		toast(thread ? "Thread deleted" : "Session deleted")
	}

	// Takes deleted sessions out of the list. When the open one is among them, an open thread goes back to its
	// session, and anything else to a new session in the same project.
	private func forget(_ gone: Set<String>) {
		let shown = sessions.first { $0.id == current.id }
		sessions.removeAll { gone.contains($0.id) }
		for each in gone {
			opened[each]?.unfollow()
			opened[each] = nil
		}
		guard let id = current.id, gone.contains(id) else { return }
		if let parent = shown?.parentId, sessions.contains(where: { $0.id == parent }) { open(parent) } else { open(nil, projectId: shown?.projectId) }
	}

	// Only the open session has a live stream. The list refreshes while another session is working.
	private func pollOthers() {
		poller?.cancel()
		poller = Task { [weak self] in
			while !Task.isCancelled {
				try? await Task.sleep(for: .seconds(4))
				guard let self, self.sessions.contains(where: { $0.running && $0.id != self.current.id }) else { continue }
				guard let fresh = try? await self.api.get(Self.sessionsPath, as: [SessionRow].self) else { continue }
				for item in fresh where item.id != self.current.id {
					guard let index = self.sessions.firstIndex(where: { $0.id == item.id }) else { continue }
					let was = self.sessions[index].running
					if was != item.running || self.sessions[index].title != item.title {
						self.sessions[index].running = item.running
						self.sessions[index].title = item.title
					}
					// A thread's end is its session's agent's to read. The person hears when that session finishes.
					if was && !item.running && item.parentId == nil { self.notify(item.id, title: item.title, body: "The agent finished.") }
				}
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

	func claudeEnded() {
		if me?.claude != nil { me?.claude?.state = "ended" }
		dialog = .claude
	}

	func openClaude() { dialog = .claude }

	// The plan was connected in the Claude dialog: what depends on it shows at once.
	func claudeConnected(_ info: ClaudeInfo?) {
		if me == nil { me = Me(profile: nil, claude: nil) }
		me?.claude = info ?? ClaudeInfo(state: "connected", connectedAt: nil, expiresAt: nil)
		restoreUsage()
		refreshMe()
	}

	func disconnectClaude() async {
		let alert = NSAlert()
		alert.messageText = "Disconnect Claude?"
		alert.informativeText = "Sessions stop running on your plan until you connect it again. Your sessions and their files stay. To revoke the connection at Anthropic too, open claude.ai, then Settings, then Claude Code."
		alert.addButton(withTitle: "Disconnect").hasDestructiveAction = true
		alert.addButton(withTitle: "Cancel")
		guard alert.runModal() == .alertFirstButtonReturn else { return }
		do { try await api.call("DELETE", "/claude") } catch { return toast(error.localizedDescription, failed: true) }
		UserDefaults.standard.removeObject(forKey: usageKey)
		usage = []
		dialog = nil
		me?.claude = nil
		toast("Claude is disconnected")
	}

	func openInBrowser() {
		NSWorkspace.shared.open(current.id.map { URL(string: "/s/\($0)", relativeTo: api.base)! } ?? api.base)
	}

	// ---- The plan's usage ----

	static let windows = [("five_hour", "5-hour limit"), ("seven_day", "Weekly limit"), ("seven_day_opus", "Weekly, Opus"), ("seven_day_sonnet", "Weekly, Sonnet")]
	private var usageKey: String { "usage:\(me?.profile?.email ?? "")" }

	func showUsage(_ info: [String: Any]?) {
		let reported = info?["unifiedWindows"] as? [String: [String: Any]] ?? [:]
		let known = Self.windows.map(\.0)
		let names = known.filter { reported[$0] != nil } + reported.keys.filter { !known.contains($0) }.sorted()
		let shown = names.compactMap { name -> (name: String, percent: Int)? in
			guard let used = reported[name]?["utilization"] as? Double else { return nil }
			return (Self.windows.first { $0.0 == name }?.1 ?? name, Int((used * 100).rounded()))
		}
		guard !shown.isEmpty, connected else { return }
		usage = shown
		if let info, let data = try? JSONSerialization.data(withJSONObject: info) { UserDefaults.standard.set(data, forKey: usageKey) }
	}

	private func restoreUsage() {
		guard connected else { return UserDefaults.standard.removeObject(forKey: usageKey) }
		if let data = UserDefaults.standard.data(forKey: usageKey) { showUsage(try? JSONSerialization.jsonObject(with: data) as? [String: Any]) }
	}

	// ---- Notices ----

	func toast(_ text: String, failed: Bool = false) {
		toastText = text
		toastFailed = failed
		toastTask?.cancel()
		toastTask = Task {
			try? await Task.sleep(for: .seconds(2.6))
			if !Task.isCancelled { toastText = nil }
		}
	}

	// A turn that ends while the window is in the background says so, the way a person would want from a long task.
	func askToNotify() {
		guard !asked else { return }
		asked = true
		UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
	}

	func turnEnded(_ id: String, stopped: Bool, failed: Bool) {
		guard !stopped else { return }
		let title = sessions.first { $0.id == id }?.title
		notify(id, title: title, body: failed ? "The turn failed." : "The agent finished.")
	}

	private func notify(_ id: String, title: String?, body: String) {
		guard !NSApp.isActive else { return }
		let content = UNMutableNotificationContent()
		content.title = Words.title(title)
		content.body = body
		content.userInfo = ["session": id]
		UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
		NSApp.requestUserAttention(.informationalRequest)
	}
}
