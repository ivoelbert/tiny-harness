// tiny-harness for the Mac: a native window onto the same cloud sessions the page shows. Every session runs in its own
// machine on Cloudflare; this app signs in, lists them, shows their events as they happen, and sends messages.
import SwiftUI
import UserNotifications

@main
struct TinyHarnessApp: App {
	@NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
	@State private var app: AppModel
	// Auto follows the Mac. There are no other themes: the app is Bauhaus.
	@AppStorage("appearance") private var appearance = "auto"
	// The session the window shows, which the Session menu acts on. The calendar of schedules shows none.
	private var shown: String? { app.showingSchedules ? nil : app.current.id }

	init() {
		Fonts.register()
		let model = AppModel()
		_app = State(initialValue: model)
		AppDelegate.model = model
	}

	var body: some Scene {
		Window("tiny-harness", id: "main") {
			RootView()
				.environment(app)
				.preferredColorScheme(appearance == "light" ? .light : appearance == "dark" ? .dark : nil)
		}
		.windowStyle(.hiddenTitleBar)
		.windowBackgroundDragBehavior(.enabled)
		.defaultSize(width: 1180, height: 800)
		.commands {
			CommandGroup(replacing: .newItem) {
				Button("New Session") { app.open(nil, projectId: app.current.projectId) }
					.keyboardShortcut("n")
					.disabled(app.phase != .signedIn)
				Button("New Session in…") { app.find(.new) }
					.keyboardShortcut("n", modifiers: [.command, .shift])
					.disabled(app.phase != .signedIn)
				Button("New Project…") { app.newProject(named: "") }
					.disabled(app.phase != .signedIn)
				Divider()
				Button("Find…") { app.find(.all) }
					.keyboardShortcut("k")
					.disabled(app.phase != .signedIn || app.dialog != nil)
				Button("Projects") { app.dialog = .projects }
					.keyboardShortcut("p", modifiers: [.command, .shift])
					.disabled(app.phase != .signedIn)
				Button("Schedules") { app.showSchedules() }
					.keyboardShortcut("s", modifiers: [.command, .shift])
					.disabled(app.phase != .signedIn)
				Button("Connections") { app.dialog = .connections(nil) }
					.disabled(app.phase != .signedIn)
			}
			CommandMenu("Session") {
				Button("Stop") { Task { await app.current.stop() } }
					.keyboardShortcut(".")
					.disabled(!app.current.running || shown == nil)
				Divider()
				Button("Rename") { app.renamingTitle = true }
					.disabled(shown == nil)
				Button(app.current.id == nil || !app.current.started ? "Starting Point…" : "Session Settings…") { app.dialog = .settings }
					.disabled(app.phase != .signedIn || app.showingSchedules || (app.current.id == nil && app.current.setup == nil))
				Button("Move to Project…") { if let id = app.current.id { app.find(.move, moving: id) } }
					.disabled(shown == nil)
				Button("Open in Browser") { app.openInBrowser() }
					.keyboardShortcut("o", modifiers: [.command, .shift])
					.disabled(app.phase != .signedIn)
				Divider()
				Button("Delete…") { if let id = app.current.id { Task { await app.delete(id) } } }
					.disabled(shown == nil)
				Divider()
				Button("Back") { app.goBack() }
					.keyboardShortcut("[")
					.disabled(!app.canGoBack)
				Button("Forward") { app.goForward() }
					.keyboardShortcut("]")
					.disabled(!app.canGoForward)
			}
			CommandGroup(after: .sidebar) {
				Picker("Appearance", selection: $appearance) {
					Text("Auto").tag("auto")
					Text("Light").tag("light")
					Text("Dark").tag("dark")
				}
			}
			CommandGroup(replacing: .help) {
				Button("Privacy") { NSWorkspace.shared.open(URL(string: "/privacy", relativeTo: app.api.base)!) }
			}
			CommandGroup(after: .appSettings) {
				Button(app.connected ? "Claude Plan…" : "Connect Claude…") { app.openClaude() }
					.disabled(app.phase != .signedIn)
				Button("Sign Out") { Task { await app.signOut() } }
					.disabled(app.phase != .signedIn)
			}
		}
	}
}

// Opens the session a notification names, and quits with the last window.
final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
	@MainActor static var model: AppModel?

	func applicationDidFinishLaunching(_ notification: Notification) {
		UNUserNotificationCenter.current().delegate = self
	}

	func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

	func applicationDidBecomeActive(_ notification: Notification) {
		Task { @MainActor in await Self.model?.refresh() }
	}

	func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
		guard let id = response.notification.request.content.userInfo["session"] as? String else { return }
		await MainActor.run {
			NSApp.activate()
			Self.model?.open(id)
		}
	}
}

struct RootView: View {
	@Environment(AppModel.self) private var app

	var body: some View {
		ZStack {
			Th.bg
			switch app.phase {
			case .loading: EmptyView()
			case .signedOut: SignInView()
			case .signedIn: MainView()
			}
		}
		.ignoresSafeArea()
		.frame(minWidth: 780, minHeight: 540)
		.foregroundStyle(Th.ink)
		.tint(Th.ink)
		// The system's rounded blue ring breaks the square geometry. Controls that take focus draw the page's own.
		.focusEffectDisabled()
		.task { await app.start() }
		.task { await app.updater.watch() }
	}
}
