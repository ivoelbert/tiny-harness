// tiny-harness for the iPhone: the same cloud sessions as the page and the Mac app, in the iPhone's own navigation.
// The list of sessions is the first screen, and every place the Mac shows in its window's main column (a session, the
// calendar, the projects, the artifacts) is a screen pushed over it. Those places, the sheets, and the design they are
// set in are the Mac app's own files (macos/TinyHarness); only this folder is the iPhone's.
//
// This file is the app's frame: the stack of screens and how it follows the model, and what Core asks of the iPhone
// (Core/Platform.swift).
import SwiftUI
import UIKit
import UserNotifications

@main
struct PhoneApp: App {
	@UIApplicationDelegateAdaptor(PhoneDelegate.self) private var delegate
	@State private var app: AppModel
	@State private var shell: Shell

	init() {
		Fonts.register()
		let model = Launch.model()
		_app = State(initialValue: model)
		_shell = State(initialValue: Shell(defaults: model.defaults))
		Launch.platform()
		PhoneDelegate.model = model
		#if DEBUG
		if ProcessInfo.processInfo.environment["TH_DEMO_FRAMES"] != nil { FrameProbe.shared.start() }
		#endif
	}

	var body: some Scene {
		WindowGroup {
			RootView()
				.onOpenURL { app.openLink($0) }
				.environment(app)
				.environment(shell)
		}
	}
}

// What iOS tells an app and not its views: this iPhone's address for notifications, and a tap on one. While the app is in
// front, the list says what is new, and iOS shows no notification.
final class PhoneDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
	static var model: AppModel?

	func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
		UNUserNotificationCenter.current().delegate = self
		#if DEBUG
		// The demo asks at once, so a notification can be looked at with `simctl push`.
		if ProcessInfo.processInfo.environment["TH_DEMO_NOTIFY"] != nil { UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in } }
		#endif
		return true
	}

	func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
		let address = token.map { String(format: "%02x", $0) }.joined()
		Task { await Self.model?.addDevice(address) }
	}

	func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
		guard let id = response.notification.request.content.userInfo["session"] as? String else { return }
		Self.model?.openNotice(id)
	}

	// Once the person has allowed notifications. Until then the app asks with their first message (askToNotify).
	static func register() async {
		guard await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .authorized else { return }
		UIApplication.shared.registerForRemoteNotifications()
	}

	// A notification goes once its session was read, here or on another device.
	static func clearRead(_ app: AppModel) async {
		let center = UNUserNotificationCenter.current()
		let shown = await center.deliveredNotifications().map { ($0.request.identifier, $0.request.content.userInfo["session"] as? String) }
		let unread = Set(app.sessions.filter(\.unread).map(\.id))
		center.removeDeliveredNotifications(withIdentifiers: shown.filter { !unread.contains($0.1 ?? "") }.map(\.0))
	}
}

// One screen of the stack: a place, and for a session's screen the session it shows. It holds the session itself and
// not its id, because a new session has no id until its first message is sent, and its screen must stay the same one.
struct Screen: Hashable {
	let place: Place
	let session: SessionModel?

	// The screen for where the model is.
	@MainActor init(_ app: AppModel) {
		place = app.place
		session = app.place == .session ? app.current : nil
	}

	static func == (a: Screen, b: Screen) -> Bool { a.place == b.place && a.session === b.session }

	func hash(into hasher: inout Hasher) {
		hasher.combine(place)
		hasher.combine(session.map(ObjectIdentifier.init))
	}
}

// What only the iPhone's window knows: how it looks, the screens over the list, and requests to write.
@MainActor @Observable
final class Shell {
	// Auto follows the iPhone. There are no other themes.
	var appearance: String {
		didSet { defaults.set(appearance, forKey: "appearance") }
	}
	// Each change asks the composer of the session on show to take the keyboard.
	var writing = 0
	var dictationRequest = 0
	// Only the Mac's menu bar changes it.
	var choosing = 0
	// The screens pushed over the list of sessions, the one on show last.
	private(set) var path: [Screen] = []
	// The newest of the model's requests to go somewhere (AppModel.moves) that the stack has answered.
	@ObservationIgnored private var answered = 0
	@ObservationIgnored private let defaults: UserDefaults

	init(defaults: UserDefaults) {
		self.defaults = defaults
		appearance = defaults.string(forKey: "appearance") ?? "auto"
	}

	var scheme: ColorScheme? { appearance == "light" ? .light : appearance == "dark" ? .dark : nil }

	// A new session, ready to be written in.
	func newSession(_ app: AppModel, in project: String?) {
		app.fresh(project, carry: false)
		writing += 1
	}

	// The stack follows the model, because anything may ask the model to go somewhere: a row of the list, a thread in
	// a conversation, a run in a schedule's sheet. Each request (AppModel.moves) puts the model's place on top, or in
	// place of the one on top when that one was just archived.
	func pushed(_ app: AppModel) {
		guard app.moves != answered else { return }
		answered = app.moves
		let screen = Screen(app)
		var screens = path
		if app.swapped == app.moves { screens = screens.dropLast() }
		if screens.last != screen { screens.append(screen) }
		if screens != path { path = screens }
	}

	// The person went back, with the bar's button or a swipe from the edge, and the model follows them to the screen
	// now on top. Over the list itself the model stays where it was, which shows nowhere.
	func popped(to screens: [Screen], _ app: AppModel) {
		let back = screens.count < path.count
		path = screens
		if back { follow(app) }
	}

	private func follow(_ app: AppModel) {
		guard let top = path.last else { return }
		switch top.place {
		case .session:
			if app.place != .session || app.current !== top.session { app.open(top.session?.id, projectId: top.session?.projectId, history: false) }
		case .schedules: app.showSchedules(app.schedules.filter, history: false)
		case .projects, .workflows, .workflow, .artifacts, .artifact: app.show(top.place, history: false)
		}
	}

	// A session, a project or an artifact that was deleted takes its screens along. The session on show is left alone: the model
	// moves off a deleted one by itself, and one made a moment ago can be missing from a list read just before.
	func prune(_ app: AppModel) {
		let kept = path.filter { screen in
			switch screen.place {
			case .session:
				guard let session = screen.session, session !== app.current else { return true }
				if let id = session.id { return app.sessions.contains { $0.id == id } }
				// The page of a project that was archived or left.
				return session.projectId.map { project in app.projects.contains { $0.id == project && !$0.archived } } ?? true
			case .artifact(let id): return !app.artifacts.deleted.contains(id)
			case .workflow(let id): return app.workflows.all == nil || app.workflows.byId(id) != nil
			case .schedules, .workflows, .projects, .artifacts: return true
			}
		}
		guard kept.count != path.count else { return }
		path = kept
		follow(app)
	}

	func reset() { path = [] }

	// The demo opens on the session TH_DEMO_OPEN names, so it can be looked at without tapping to it.
	func arrange(_ app: AppModel) {
		#if DEBUG
		let env = ProcessInfo.processInfo.environment
		guard env["TH_DEMO"] != nil, app.phase == .signedIn else { return }
		if env["TH_DEMO_OPEN"] != nil, env["TH_DEMO_PLACE"] == nil, app.place == .session, app.current.id != nil { path = [Screen(app)] }
		if env["TH_DEMO_NEW"] != nil { newSession(app, in: app.projects.first { $0.id == env["TH_DEMO_NEW"] }?.id) }
		#endif
	}
}

struct RootView: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	@Environment(\.scenePhase) private var scene

	var body: some View {
		Group {
			switch app.phase {
			case .loading: Th.bg.ignoresSafeArea()
			case .signedOut: SignInView()
			case .signedIn: Screens()
			}
		}
		.preferredColorScheme(shell.scheme)
		.task {
			app.onScreen = { [shell] in !shell.path.isEmpty }
			await app.start()
			shell.arrange(app)
			Launch.arrange(app)
		}
		.onChange(of: app.phase) {
			if app.phase == .signedIn { Task { await PhoneDelegate.register() } } else { shell.reset() }
		}
		.onChange(of: app.sessions.filter(\.unread).map(\.id)) { Task { await PhoneDelegate.clearRead(app) } }
		// Another device or the page may have changed anything while the app was away.
		.onChange(of: scene) {
			guard scene == .active, app.phase == .signedIn else { return }
			Task {
				await app.refresh()
				await PhoneDelegate.clearRead(app)
			}
		}
	}
}

// The signed-in app: the list, the screens pushed over it, and the sheet over them all. The bars, the swipe back, and
// the sheets are the iPhone's own, and each screen pushed is paper.
private struct Screens: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	// The session being renamed, and the name being typed for it.
	@State private var renaming: String?
	@State private var name = ""

	var body: some View {
		@Bindable var app = app
		NavigationStack(path: Binding { shell.path } set: { shell.popped(to: $0, app) }) {
			Home()
				.navigationDestination(for: Screen.self) { screen in
					Group {
						switch screen.place {
						case .session: if let session = screen.session { SessionPlace(session: session) }
						case .schedules: SchedulesPlace()
						case .workflows: WorkflowsPlace()
						case .workflow(let id): WorkflowPlace(id: id)
						case .projects: ProjectsPlace()
						case .artifacts: ArtifactsPlace()
						case .artifact(let id): ArtifactPlace(id: id)
						}
					}
					.navigationBarTitleDisplayMode(.inline)
				}
		}
		.sheet(item: $app.sheet) { SheetView(sheet: $0) }
		// Also when the screens first show: the demo may have asked to go somewhere before they did.
		.onChange(of: app.moves, initial: true) { shell.pushed(app) }
		.onChange(of: app.sessions.map(\.id)) { shell.prune(app) }
		.onChange(of: app.projects.filter { !$0.archived }.map(\.id)) { shell.prune(app) }
		.onChange(of: app.artifacts.deleted) { shell.prune(app) }
		.onChange(of: app.workflows.all?.map(\.id)) { shell.prune(app) }
		// Rename, from any session's menu, asks for the name in the iPhone's own alert.
		.onChange(of: app.renaming) {
			guard let id = app.renaming else { return }
			renaming = id
			name = app.sessions.first { $0.id == id }?.title ?? ""
		}
		.alert("Rename Session", isPresented: Binding { app.renaming != nil } set: { if !$0 { app.renaming = nil } }) {
			TextField("Name", text: $name)
			Button("Cancel", role: .cancel) {}
			Button("Rename") {
				guard let renaming else { return }
				Task { await app.rename(renaming, to: name) }
			}
		}
	}
}

// What Core asks of the iPhone (Core/Platform.swift).
extension Launch {
	static func platform() {
		// An iPhone suspends the app in the background, so the Worker announces a turn's end.
		Platform.notifies = false
		Platform.receiveNotices = { on in
			if on { return UIApplication.shared.registerForRemoteNotifications() }
			UIApplication.shared.unregisterForRemoteNotifications()
			UNUserNotificationCenter.current().removeAllDeliveredNotifications()
		}
		Platform.isActive = { UIApplication.shared.applicationState == .active }
		Platform.open = { UIApplication.shared.open($0) }
		Platform.anchor = {
			guard let window = Alerts.window else { preconditionFailure("A sign-in page opens over the app's window.") }
			return window
		}
		Platform.confirm = { await Alerts.ask($0) }
		Platform.report = { Alerts.say($0) }
	}
}

// Questions and failures are the iPhone's own alerts, over whatever is on show.
@MainActor
enum Alerts {
	static var window: UIWindow? {
		let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
		return windows.first(where: \.isKeyWindow) ?? windows.first
	}

	// The view controller on top, which may be a sheet over a sheet.
	private static var top: UIViewController? {
		var top = window?.rootViewController
		while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
		return top
	}

	static func ask(_ question: Question) async -> Bool {
		guard let top else { return false }
		return await withCheckedContinuation { answer in
			let alert = UIAlertController(title: question.title, message: question.message, preferredStyle: .alert)
			alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in answer.resume(returning: false) })
			alert.addAction(UIAlertAction(title: question.confirm, style: question.destructive ? .destructive : .default) { _ in answer.resume(returning: true) })
			top.present(alert, animated: true)
		}
	}

	static func say(_ text: String) {
		let alert = UIAlertController(title: text, message: nil, preferredStyle: .alert)
		alert.addAction(UIAlertAction(title: "OK", style: .default))
		top?.present(alert, animated: true)
	}
}
