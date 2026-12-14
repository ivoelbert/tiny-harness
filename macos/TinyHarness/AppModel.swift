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
	var showingClaude = false
	var toastText: String?
	var toastFailed = false
	var renaming: String?

	@ObservationIgnored let api: API
	let updater = Updater()
	@ObservationIgnored private var opened: [String: SessionModel] = [:]
	@ObservationIgnored private var blanks: [String: SessionModel] = [:]
	@ObservationIgnored private var toastTask: Task<Void, Never>?
	@ObservationIgnored private var poller: Task<Void, Never>?
	@ObservationIgnored private let flow = SignInFlow()
	@ObservationIgnored private var asked = false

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

	init() {
		let server = UserDefaults.standard.string(forKey: "server").flatMap(URL.init(string:)) ?? DEFAULT_SERVER
		api = API(base: server, token: SavedSignIn.read(server.absoluteString))
		api.onSignedOut = { [weak self] in self?.signedOut() }
		current = blank(nil)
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
			async let sessions = api.get("/sessions", as: [SessionRow].self)
			async let projects = api.get("/projects", as: [Project].self)
			async let servers = api.get("/mcp", as: [Server].self)
			(self.me, self.sessions, self.projects, self.servers) = try await (me, sessions, projects, servers)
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
		showingClaude = false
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
	func open(_ id: String?, projectId: String? = nil) {
		current?.unfollow()
		renaming = nil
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
		if let setup = view["setup"] as? [String: Any], let repo = setup["repo"] as? String { session.setup = (repo, setup["branch"] as? String ?? "") }
		if view["started"] as? Bool == false { session.started = false }
	}

	func hasDraft(_ id: String) -> Bool {
		!(opened[id]?.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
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
			Task { do { try await api.call("PATCH", "/sessions/\(id)", ["model": model, "effort": effort]) } catch { toast(error.localizedDescription, failed: true) } }
		} else {
			self.model = model
			self.effort = effort
		}
	}

	func rename(_ id: String, to text: String) async {
		renaming = nil
		let title = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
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
		alert.messageText = "Delete this session?"
		alert.informativeText = "Its container, its files, and its conversation are deleted. This cannot be undone."
		alert.addButton(withTitle: "Delete Session").hasDestructiveAction = true
		alert.addButton(withTitle: "Cancel")
		guard alert.runModal() == .alertFirstButtonReturn else { return }
		do { try await api.call("DELETE", "/sessions/\(id)") } catch { return toast(error.localizedDescription, failed: true) }
		let projectId = sessions.first { $0.id == id }?.projectId
		sessions.removeAll { $0.id == id }
		opened[id]?.unfollow()
		opened[id] = nil
		if current.id == id { open(nil, projectId: projectId) }
		toast("Session deleted")
	}

	// Only the open session has a live stream. The list refreshes while another session is working.
	private func pollOthers() {
		poller?.cancel()
		poller = Task { [weak self] in
			while !Task.isCancelled {
				try? await Task.sleep(for: .seconds(4))
				guard let self, self.sessions.contains(where: { $0.running && $0.id != self.current.id }) else { continue }
				guard let fresh = try? await self.api.get("/sessions", as: [SessionRow].self) else { continue }
				for item in fresh where item.id != self.current.id {
					guard let index = self.sessions.firstIndex(where: { $0.id == item.id }) else { continue }
					let was = self.sessions[index].running
					if was != item.running || self.sessions[index].title != item.title {
						self.sessions[index].running = item.running
						self.sessions[index].title = item.title
					}
					if was && !item.running { self.notify(item.id, title: item.title, body: "The agent finished.") }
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
		openClaudeInBrowser()
	}

	// Connecting Claude runs Claude Code's own sign-in, which the page already words step by step, so the app sends the
	// person there instead of repeating it.
	func openClaudeInBrowser() {
		NSWorkspace.shared.open(api.base)
		toast("Connect Claude in your browser, then come back")
	}

	// A connected plan opens its own sheet: its usage, when it was connected, and Disconnect.
	func openClaude() {
		if connected { showingClaude = true } else { openClaudeInBrowser() }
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
		showingClaude = false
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
