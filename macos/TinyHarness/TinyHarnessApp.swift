// tiny-harness for the Mac: a native window onto the same cloud sessions the page shows. Every session runs in its own
// machine on Cloudflare; this app signs in, lists them, shows their events as they happen, and sends messages.
//
// This file is the app's frame: the window and its menus, what Core asks of the Mac (Core/Platform.swift), and the
// demo that debug builds can run on instead of the network. macos/AGENTS.md says how the rest is laid out.
import AppKit
import SwiftUI
import UserNotifications

@main
struct TinyHarnessApp: App {
	@NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
	@State private var app: AppModel
	@State private var shell: Shell

	init() {
		Fonts.register()
		let model = Launch.model()
		let shell = Shell(defaults: model.defaults)
		_app = State(initialValue: model)
		_shell = State(initialValue: shell)
		AppDelegate.model = model
		AppDelegate.shell = shell
		Launch.platform()
	}

	private var signedIn: Bool { app.phase == .signedIn }
	private var row: SessionRow? { app.sessions.first { $0.id == app.shown } }

	var body: some Scene {
		Window("tiny-harness", id: "main") {
			RootView()
				.environment(app)
				.environment(shell)
		}
		.defaultSize(width: 1180, height: 800)
		.commands {
			CommandGroup(replacing: .newItem) {
				Button("New Session") { shell.newSession(app, in: app.projectHere) }
					.keyboardShortcut("n")
					.disabled(!signedIn)
				Menu("New Session in") {
					ForEach(app.projects.filter { !$0.archived }) { project in
						Button(project.name) { shell.newSession(app, in: project.id) }
					}
					if app.projects.contains(where: { !$0.archived }) { Divider() }
					Button("No Project") { shell.newSession(app, in: nil) }
				}
				.disabled(!signedIn)
				Divider()
				Button("New Project…") { app.sheet = .projectEditor(nil) }
					.disabled(!signedIn)
				Button("New Schedule…") { app.sheet = .scheduleEditor }
					.disabled(!signedIn)
			}
			CommandGroup(after: .textEditing) {
				Button("Find Sessions and Projects") { shell.finding += 1 }
					.keyboardShortcut("k")
					.disabled(!signedIn)
			}
			CommandGroup(after: .sidebar) {
				Button("Back") { app.goBack() }
					.keyboardShortcut("[")
					.disabled(!app.canGoBack)
				Button("Forward") { app.goForward() }
					.keyboardShortcut("]")
					.disabled(!app.canGoForward)
				Divider()
				Button("Projects") { app.show(.projects) }
					.keyboardShortcut("p", modifiers: [.command, .shift])
					.disabled(!signedIn)
				Button("Schedules") { app.showSchedules() }
					.keyboardShortcut("s", modifiers: [.command, .shift])
					.disabled(!signedIn)
				Divider()
				Picker("Appearance", selection: $shell.appearance) {
					Text("Auto").tag("auto")
					Text("Light").tag("light")
					Text("Dark").tag("dark")
				}
				Divider()
			}
			CommandMenu("Session") {
				Button("Stop") { Task { await app.current.stop() } }
					.keyboardShortcut(".")
					.disabled(app.shown == nil || !app.current.running)
				Divider()
				// A session with no row yet is the new one being written, which has only a starting point.
				if let row {
					SessionActions(app: app, row: row)
				} else {
					Button("Starting Point…") { app.sheet = .settings }
						.disabled(!signedIn || app.place != .session || app.current.setup == nil)
				}
			}
			CommandGroup(after: .appSettings) {
				Button(app.connected ? "Claude Plan…" : "Connect Claude…") { app.sheet = .claude }
					.disabled(!signedIn)
				Button("Connections…") { app.sheet = .connections(nil) }
					.disabled(!signedIn)
				Divider()
				Button("Sign Out") { Task { await app.signOut() } }
					.disabled(!signedIn)
			}
			CommandGroup(replacing: .help) {
				Button("tiny-harness in the Browser") { Platform.open(app.address) }
				Button("Privacy") { Platform.open(URL(string: "/privacy", relativeTo: app.api.base)!.absoluteURL) }
			}
		}

		Settings {
			PreferencesView()
				.environment(app)
				.environment(shell)
		}
	}
}

// What only the Mac's window knows: how it looks, the update on offer, and requests to put the keyboard somewhere.
@MainActor @Observable
final class Shell {
	let updater = Updater()
	// Auto follows the Mac. There are no other themes.
	var appearance: String {
		didSet {
			defaults.set(appearance, forKey: "appearance")
			apply()
		}
	}
	// Each change asks the sidebar's search field, or the composer, to take the keyboard.
	var finding = 0
	var writing = 0
	@ObservationIgnored private let defaults: UserDefaults

	init(defaults: UserDefaults) {
		self.defaults = defaults
		appearance = defaults.string(forKey: "appearance") ?? "auto"
	}

	// Set on the app, so the window, its sheets, its menus, and its alerts all follow.
	func apply() {
		NSApp.appearance = appearance == "light" ? NSAppearance(named: .aqua) : appearance == "dark" ? NSAppearance(named: .darkAqua) : nil
	}

	// A new session, ready to be written in.
	func newSession(_ app: AppModel, in project: String?) {
		app.fresh(project, carry: false)
		writing += 1
	}
}

// How the app starts: on the network as the person, or in debug builds on the demo.
@MainActor
enum Launch {
	static func model() -> AppModel {
		#if DEBUG
		// TH_DEMO names macos/Fixtures. The demo answers in place of the Worker and of the browser, keeps what it
		// remembers apart from the person's, and starts the same way every time (Core/Demo.swift).
		let env = ProcessInfo.processInfo.environment
		if let directory = env["TH_DEMO"] {
			let state = Set((env["TH_DEMO_STATE"] ?? "").split(separator: ",").map(String.init))
			let suite = "tiny-harness-demo"
			let defaults = UserDefaults(suiteName: suite)!
			defaults.removePersistentDomain(forName: suite)
			if let open = env["TH_DEMO_OPEN"] { defaults.set(open, forKey: "open") }
			if let appearance = env["TH_DEMO_APPEARANCE"] { defaults.set(appearance, forKey: "appearance") }
			let demo = Demo(directory: URL(fileURLWithPath: directory), state: state)
			return AppModel(transport: demo, web: Demo.web, defaults: defaults, token: .some(state.contains("signed-out") ? nil : "demo"))
		}
		#endif
		return AppModel()
	}

	// Where the demo's window starts, so any state can be looked at without clicking to it: TH_DEMO_PLACE is
	// schedules, projects, or project, and TH_DEMO_SHEET is claude, settings, connections, project-connections,
	// project, new-project, schedule, or new-schedule.
	static func arrange(_ app: AppModel) {
		#if DEBUG
		let env = ProcessInfo.processInfo.environment
		guard env["TH_DEMO"] != nil, app.phase == .signedIn else { return }
		let project = app.projects.first?.id
		switch env["TH_DEMO_PLACE"] {
		case "schedules": app.showSchedules()
		case "projects": app.show(.projects)
		case "project": if let project { app.show(.project(project)) }
		default: break
		}
		switch env["TH_DEMO_SHEET"] {
		case "claude": app.sheet = .claude
		case "settings": app.sheet = .settings
		case "connections": app.sheet = .connections(nil)
		case "project-connections": app.sheet = .connections(project)
		case "project": app.sheet = .projectEditor(project)
		case "new-project": app.sheet = .projectEditor(nil)
		case "schedule": if let id = app.schedules.all.first(where: { $0.settings != nil })?.id { app.sheet = .schedule(id) }
		case "new-schedule": app.sheet = .scheduleEditor
		default: break
		}
		#endif
	}

	// What Core asks of the Mac (Core/Platform.swift).
	static func platform() {
		Platform.isActive = { NSApp.isActive }
		Platform.open = { NSWorkspace.shared.open($0) }
		Platform.anchor = { NSApp.keyWindow ?? NSApp.mainWindow ?? NSApp.windows.first ?? NSWindow() }
		Platform.requestAttention = { NSApp.requestUserAttention(.informationalRequest) }
		Platform.confirm = { await Alerts.ask($0) }
		Platform.report = { Alerts.say($0) }
	}
}

// Questions and failures are the Mac's own alerts, attached to the window they are about.
@MainActor
enum Alerts {
	private static var window: NSWindow? { NSApp.keyWindow ?? NSApp.mainWindow }

	static func ask(_ question: Question) async -> Bool {
		let alert = NSAlert()
		alert.messageText = question.title
		alert.informativeText = question.message
		alert.addButton(withTitle: question.confirm).hasDestructiveAction = question.destructive
		alert.addButton(withTitle: "Cancel")
		guard let window else { return alert.runModal() == .alertFirstButtonReturn }
		return await alert.beginSheetModal(for: window) == .alertFirstButtonReturn
	}

	static func say(_ text: String) {
		let alert = NSAlert()
		alert.messageText = text
		alert.addButton(withTitle: "OK")
		if let window { alert.beginSheetModal(for: window) } else { alert.runModal() }
	}
}

// Opens the session a notification names, keeps the lists fresh, and quits with the window.
final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
	@MainActor static var model: AppModel?
	@MainActor static var shell: Shell?

	func applicationDidFinishLaunching(_ notification: Notification) {
		UNUserNotificationCenter.current().delegate = self
		Self.shell?.apply()
		#if DEBUG
		if ProcessInfo.processInfo.environment["TH_DEMO_FRAMES"] != nil { FrameProbe.shared.start() }
		// TH_DEMO_WINDOW=900x600 gives the demo's window that size, so narrow and wide states can be looked at.
		if let size = ProcessInfo.processInfo.environment["TH_DEMO_WINDOW"]?.split(separator: "x").compactMap({ Double($0) }), size.count == 2 {
			DispatchQueue.main.async {
				guard let window = NSApp.windows.first(where: { $0.identifier?.rawValue == "main" }), let screen = window.screen ?? NSScreen.main else { return }
				let area = screen.visibleFrame
				window.setFrame(NSRect(x: area.minX + 20, y: area.maxY - size[1] - 10, width: size[0], height: size[1]), display: true)
			}
		}
		#endif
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
	@Environment(Shell.self) private var shell

	var body: some View {
		Group {
			switch app.phase {
			case .loading: Th.bg.ignoresSafeArea()
			case .signedOut: SignInView()
			case .signedIn: MainWindow()
			}
		}
		.frame(minWidth: 760, minHeight: 520)
		.task {
			await app.start()
			Launch.arrange(app)
		}
		.task { await shell.updater.watch() }
	}
}

// The app's settings window (⌘,).
struct PreferencesView: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell

	var body: some View {
		@Bindable var shell = shell
		Form {
			Section {
				Picker("Appearance", selection: $shell.appearance) {
					Text("Auto").tag("auto")
					Text("Light").tag("light")
					Text("Dark").tag("dark")
				}
				.pickerStyle(.segmented)
			} footer: {
				Text("Auto follows your Mac.")
			}
			if app.phase == .signedIn, let profile = app.me?.profile {
				Section("Account") {
					LabeledContent(profile.name, value: profile.email)
					LabeledContent("Claude") {
						Button(app.connected ? "Claude Plan…" : app.claudeState == "ended" ? "Reconnect…" : "Connect…") {
							app.sheet = .claude
							NSApp.windows.first { $0.identifier?.rawValue == "main" }?.makeKeyAndOrderFront(nil)
						}
					}
					LabeledContent("Version", value: "\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "") (\(Updater.build))")
				}
			}
		}
		.formStyle(.grouped)
		.frame(width: 440)
		.fixedSize(horizontal: false, vertical: true)
	}
}
