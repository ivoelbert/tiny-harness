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
	// Whether the Settings window has the keyboard.
	@FocusedValue(\.inSettings) private var inSettings

	init() {
		Fonts.register()
		let model = Launch.model()
		let shell = Shell(app: model)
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
				.onOpenURL { app.openLink($0) }
				.environment(app)
				.environment(shell)
		}
		.defaultSize(width: 1180, height: 800)
		// AppDelegate opens it, except when the Mac opened the app at login, where macOS would bring back the last one.
		.defaultLaunchBehavior(.suppressed)
		.restorationBehavior(.disabled)
		.commands {
			WindowCommands(shell: shell)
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
				// The quick prompt's while it is open, or the window's.
				Button("Choose Project…") { if shell.quick.open { shell.quick.choosing += 1 } else { shell.choosing += 1 } }
					.keyboardShortcut("p")
					.disabled(!signedIn || !(shell.quick.open || (inSettings != true && app.sheet == nil && app.choosesProject)))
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
				// These move the main window, so not while Settings is in front of it.
				Button("Back") { app.goBack() }
					.keyboardShortcut("[")
					.disabled(inSettings == true || !app.canGoBack)
				Button("Forward") { app.goForward() }
					.keyboardShortcut("]")
					.disabled(inSettings == true || !app.canGoForward)
				Divider()
				Button("Projects") { app.show(.projects) }
					.keyboardShortcut("p", modifiers: [.command, .shift])
					.disabled(!signedIn)
				Button("Schedules") { app.showSchedules() }
					.keyboardShortcut("s", modifiers: [.command, .shift])
					.disabled(!signedIn)
				Button("Workflows") { app.show(.workflows) }
					.keyboardShortcut("w", modifiers: [.command, .shift])
					.disabled(!signedIn)
				Button("Artifacts") { app.show(.artifacts) }
					.keyboardShortcut("a", modifiers: [.command, .shift])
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
				Button("Toggle Dictation") { shell.dictationRequest += 1 }
					.keyboardShortcut("d", modifiers: [.command, .shift])
					.disabled(!signedIn || app.place != .session || app.connectedPlans.isEmpty || app.sheet != nil)
				Button("Stop") { Task { await app.current.stop() } }
					.keyboardShortcut(".")
					.disabled(app.shown == nil || !app.current.running)
				Divider()
				// A session with no row yet is the new one being written, which has only a starting point.
				if let row {
					SessionActions(app: app, row: row)
						.disabled(inSettings == true)
				} else {
					Button("Starting Point…") { app.sheet = .settings }
						.disabled(!signedIn || app.place != .session || app.current.setup == nil)
				}
			}
			CommandGroup(after: .appSettings) {
				Button("AI Providers…") { app.showSettings(.plans) }
					.disabled(!signedIn)
				Button("Connections…") { app.showSettings(.connections(nil)) }
					.disabled(!signedIn)
				if app.me?.billing == true { Button("Spending…") { app.showSettings(.billing) } }
				if app.me?.admin == true { Button("Invitations…") { app.showSettings(.invitations) } }
				Divider()
				Button("Sign Out") { Task { await app.signOut() } }
					.disabled(!signedIn)
			}
			CommandGroup(replacing: .help) {
				WindowVisibilityToggle(windowID: ShortcutsWindow.id)
					.keyboardShortcut("/")
				Divider()
				Button("tiny-harness in the Browser") { Platform.open(app.browserAddress(app.shown)) }
				Button("Privacy") { Platform.open(URL(string: "/privacy", relativeTo: app.api.base)!.absoluteURL) }
			}
		}

		ShortcutsWindow(quick: shell.quick)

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
	var dictationRequest = 0
	// Each change opens or closes the projects a new session can start in.
	var choosing = 0
	// The page chosen in the Settings window, whose first is `.preferences`.
	var settings: Sheet = .preferences
	// The prompt a shortcut opens over any app.
	private(set) var quick: QuickPrompt!
	// How SwiftUI opens the windows, which WindowCommands sets.
	@ObservationIgnored fileprivate var openMain: () -> Void = {}
	@ObservationIgnored fileprivate var openSettings: () -> Void = {}
	@ObservationIgnored private var starting: Task<Void, Never>?
	@ObservationIgnored private let defaults: UserDefaults

	init(app: AppModel) {
		defaults = app.defaults
		appearance = defaults.string(forKey: "appearance") ?? "auto"
		quick = QuickPrompt(app: app, shell: self)
	}

	// ---- The window, which can close while the app goes on ----

	var window: NSWindow? { NSApp.windows.first { $0.identifier?.rawValue == "main" } }
	var onScreen: Bool { window?.isVisible == true }

	// Brings the window in front of every app, and opens it when it was closed.
	func showWindow() {
		NSApp.activate(ignoringOtherApps: true)
		guard let window, window.isVisible || window.isMiniaturized else { return openMain() }
		if window.isMiniaturized { window.deminiaturize(nil) }
		window.makeKeyAndOrderFront(nil)
	}

	// Signs in once, and again when the last try found no network. Says whether the person is signed in.
	func ready(_ app: AppModel) async -> Bool {
		await starting?.value
		if app.phase != .signedIn, starting == nil || (app.phase == .signedOut && app.api.token != nil) {
			let task = Task { await app.start() }
			starting = task
			await task.value
		}
		return app.phase == .signedIn
	}

	// Going somewhere, a sheet, renaming and finding all need the window.
	func follow(_ app: AppModel) {
		let before = (app.moves, finding)
		withObservationTracking { _ = (app.moves, finding, app.sheet, app.renaming) } onChange: {
			Task { @MainActor [weak self] in
				guard let self else { return }
				if !onScreen, app.phase == .signedIn, (app.moves, finding) != before || app.sheet != nil || app.renaming != nil { showWindow() }
				follow(app)
			}
		}
	}

	// Set on the app, so the window, its sheets, its menus, and its alerts all follow.
	func apply() {
		NSApp.appearance = appearance == "light" ? NSAppearance(named: .aqua) : appearance == "dark" ? NSAppearance(named: .darkAqua) : nil
	}

	func showSettings(_ page: Sheet?) {
		settings = page ?? .preferences
		openSettings()
	}

	// A new session, ready to be written in.
	func newSession(_ app: AppModel, in project: String?) {
		app.fresh(project, carry: false)
		writing += 1
	}
}

// Core/Launch.swift starts the app. This is the Mac's part of it.
extension Launch {
	// What Core asks of the Mac (Core/Platform.swift).
	static func platform() {
		// Without its window the app shows nothing, so what happens is news.
		Platform.isActive = { NSApp.isActive && AppDelegate.shell?.onScreen == true }
		Platform.open = { NSWorkspace.shared.open($0) }
		Platform.anchor = { NSApp.keyWindow ?? NSApp.mainWindow ?? NSApp.windows.first ?? NSWindow() }
		Platform.requestAttention = { NSApp.requestUserAttention(.informationalRequest) }
		Platform.showSettings = { AppDelegate.shell?.showSettings($0) }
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

// Starts the app, opens the session a notification names, and keeps the lists fresh.
final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
	@MainActor static var model: AppModel?
	@MainActor static var shell: Shell?

	func applicationDidFinishLaunching(_ notification: Notification) {
		UNUserNotificationCenter.current().delegate = self
		Self.shell?.apply()
		if let app = Self.model, let shell = Self.shell {
			app.onScreen = { shell.onScreen }
			if !openedAtLogin { shell.showWindow() }
			shell.follow(app)
			shell.quick.listen()
			Task {
				_ = await shell.ready(app)
				Launch.arrange(app)
				#if DEBUG
				if ProcessInfo.processInfo.environment["TH_DEMO_QUICK"] != nil { shell.quick.toggle() }
				#endif
			}
			Task { await shell.updater.watch() }
		}
		#if DEBUG
		if ProcessInfo.processInfo.environment["TH_DEMO_FRAMES"] != nil { FrameProbe.shared.start() }
		if let path = ProcessInfo.processInfo.environment["TH_DEMO_SCROLL"], let model = Self.model { ScrollProbe.run(model, path) }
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

	// The Mac says so in the event that starts the app.
	private var openedAtLogin: Bool {
		#if DEBUG
		if ProcessInfo.processInfo.environment["TH_DEMO_LOGIN"] != nil { return true }
		#endif
		let event = NSAppleEventManager.shared().currentAppleEvent
		return event?.eventID == AEEventID(kAEOpenApplication) && event?.paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?.enumCodeValue == OSType(keyAELaunchedAsLogInItem)
	}

	// The quick prompt and notifications go on without the window, and the Dock brings it back.
	func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

	func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
		guard let shell = Self.shell, !shell.onScreen else { return true }
		shell.showWindow()
		return false
	}

	func applicationDidBecomeActive(_ notification: Notification) {
		Task { @MainActor in
			guard let app = Self.model, await Self.shell?.ready(app) == true else { return }
			await app.refresh()
		}
		Task { @MainActor in await Self.shell?.updater.check() }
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
		.background(WindowFrame())
		// It may have been closed for days.
		.task { await app.refresh() }
	}
}

// Where the person left the window. SwiftUI keeps it only for a window that macOS may bring back by itself.
private struct WindowFrame: NSViewRepresentable {
	final class Probe: NSView {
		override func viewDidMoveToWindow() {
			guard let window else { return }
			window.setFrameUsingName("main")
			window.setFrameAutosaveName("main")
		}
	}
	func makeNSView(context: Context) -> Probe { Probe() }
	func updateNSView(_ view: Probe, context: Context) {}
}

// Commands are there when no window is, so SwiftUI's ways to open one come from here.
private struct WindowCommands: Commands {
	let shell: Shell
	@Environment(\.openWindow) private var openWindow
	@Environment(\.openSettings) private var openSettings

	var body: some Commands {
		let _ = connect()
		CommandGroup(after: .newItem) {
			Divider()
			Button("Quick Prompt") { shell.quick.toggle() }
				.keyboardShortcut(shell.quick.shortcut.inMenu)
			Toggle("Share Screen", isOn: Binding { shell.quick.sharing } set: { _ in shell.quick.share() })
				.keyboardShortcut("s", modifiers: .control)
				.disabled(!shell.quick.open)
		}
	}

	private func connect() {
		shell.openMain = { openWindow(id: "main") }
		shell.openSettings = { openSettings() }
	}
}

// The app's settings window (⌘,): its pages in a sidebar, as in System Settings, each one click from any other. The
// window keeps one size, so nothing moves from page to page.
struct PreferencesView: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell

	var body: some View {
		NavigationSplitView(columnVisibility: .constant(.all)) {
			List(selection: Binding<Sheet?> { shell.settings } set: { if let page = $0 { shell.settings = page } }) {
				Label("General", systemImage: "gearshape").tag(Sheet.preferences)
				if app.phase == .signedIn {
					Label("AI Providers", systemImage: "sparkles").tag(Sheet.plans)
					Label("Connections", systemImage: "powerplug").tag(Sheet.connections(nil))
					if app.me?.billing == true { Label("Spending", systemImage: "creditcard").tag(Sheet.billing) }
					if app.me?.admin == true { Label("Invitations", systemImage: "envelope").tag(Sheet.invitations) }
				}
			}
			.accessibilityIdentifier("settings-pages")
			// The pages are always in view.
			.toolbar(removing: .sidebarToggle)
			.navigationSplitViewColumnWidth(min: 190, ideal: 190, max: 190)
		} detail: {
			Group {
				if shell.settings == .preferences { general } else { SettingsPage(sheet: shell.settings).id(shell.settings) }
			}
			// The page's own size, or the split view asks each page for its least width, where a line of text is taller
			// than the window.
			.frame(width: 540, height: 480)
			.navigationSplitViewColumnWidth(540)
			// An empty toolbar gives the page's name its place.
			.toolbar { ToolbarSpacer(.flexible) }
		}
		.background(SidebarWindow())
		.frame(width: 730, height: 480)
		.focusedSceneValue(\.inSettings, true)
		// The other pages belong to the account.
		.onChange(of: app.phase) { if app.phase != .signedIn { shell.settings = .preferences } }
		.onDisappear { shell.settings = .preferences }
	}

	private var general: some View {
		SheetPage(title: "General") {
			DeviceSettings()
			QuickSettings()
			if app.phase == .signedIn, let profile = app.me?.profile {
				Section("Account") { LabeledContent(profile.name, value: profile.email) }
			}
			Section {
				LabeledContent("Version", value: "\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "") (\(Updater.build))")
			}
		}
		.environment(\.isPage, true)
	}
}

// A Settings window is made for a row of tabs: its title is centered, its content starts under the title bar, and
// `.windowToolbarStyle` changes neither. This gives it the frame of a window with a sidebar, which runs up behind the
// window's buttons, with the page's name over the page.
private struct SidebarWindow: NSViewRepresentable {
	final class Probe: NSView {
		override func viewDidMoveToWindow() {
			guard let window else { return }
			window.styleMask.insert(.fullSizeContentView)
			window.toolbarStyle = .unified
		}
	}
	func makeNSView(context: Context) -> Probe { Probe() }
	func updateNSView(_ view: Probe, context: Context) {}
}

extension FocusedValues {
	@Entry var inSettings: Bool?
}
