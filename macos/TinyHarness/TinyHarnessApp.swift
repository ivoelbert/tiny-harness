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
			}
			CommandMenu("Session") {
				Button("Stop") { Task { await app.current.stop() } }
					.keyboardShortcut(".")
					.disabled(!app.current.running || app.current.id == nil)
				Button("Open in Browser") { app.openInBrowser() }
					.keyboardShortcut("o", modifiers: [.command, .shift])
					.disabled(app.phase != .signedIn)
				Divider()
				Button("Rename…") { app.renaming = app.current.id }
					.disabled(app.current.id == nil)
				Button("Delete…") { if let id = app.current.id { Task { await app.delete(id) } } }
					.disabled(app.current.id == nil)
			}
			CommandGroup(after: .sidebar) {
				Picker("Appearance", selection: $appearance) {
					Text("Auto").tag("auto")
					Text("Light").tag("light")
					Text("Dark").tag("dark")
				}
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
