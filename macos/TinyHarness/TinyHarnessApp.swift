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
				.onOpenURL { app.openLink($0) }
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
				Button("tiny-harness in the Browser") { Platform.open(app.browserAddress(app.shown)) }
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
	var dictationRequest = 0
	// The page chosen in the Settings window, whose first is `.preferences`, and requests to bring that window up.
	var settings: Sheet = .preferences
	private(set) var settingsRequest = 0
	@ObservationIgnored private let defaults: UserDefaults

	init(defaults: UserDefaults) {
		self.defaults = defaults
		appearance = defaults.string(forKey: "appearance") ?? "auto"
	}

	// Set on the app, so the window, its sheets, its menus, and its alerts all follow.
	func apply() {
		NSApp.appearance = appearance == "light" ? NSAppearance(named: .aqua) : appearance == "dark" ? NSAppearance(named: .darkAqua) : nil
	}

	func showSettings(_ page: Sheet?) {
		settings = page ?? .preferences
		settingsRequest += 1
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
		Platform.isActive = { NSApp.isActive }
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

// Opens the session a notification names, keeps the lists fresh, and quits with the window.
final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
	@MainActor static var model: AppModel?
	@MainActor static var shell: Shell?

	func applicationDidFinishLaunching(_ notification: Notification) {
		UNUserNotificationCenter.current().delegate = self
		Self.shell?.apply()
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

	func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

	func applicationDidBecomeActive(_ notification: Notification) {
		Task { @MainActor in await Self.model?.refresh() }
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
	@Environment(\.openSettings) private var openSettings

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
		.onChange(of: shell.settingsRequest) { openSettings() }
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
