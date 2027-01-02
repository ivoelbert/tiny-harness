// The quick prompt: a composer that a shortcut opens over whatever the person is doing, like Spotlight. It works while
// the app runs, also with its window closed. Sending opens the new session in the window.
import AppKit
import Carbon.HIToolbox
import ScreenCaptureKit
import ServiceManagement
import SwiftUI

// A few combinations that macOS leaves free. Carbon's hot keys reach an app in the background without asking the person
// for access to everything they type, which watching the keyboard would.
enum QuickShortcut: String, CaseIterable, Identifiable {
	case controlShift = "control-shift", option, commandShift = "command-shift", off

	var id: String { rawValue }

	var name: String {
		switch self {
		case .controlShift: "⌃⇧Space"
		case .option: "⌥Space"
		case .commandShift: "⇧⌘Space"
		case .off: "Off"
		}
	}

	fileprivate var carbon: Int? {
		switch self {
		case .controlShift: controlKey | shiftKey
		case .option: optionKey
		case .commandShift: cmdKey | shiftKey
		case .off: nil
		}
	}

	// The same for the menu, which only shows it: the hot key is taken before the menu sees it.
	var inMenu: KeyboardShortcut? {
		switch self {
		case .controlShift: KeyboardShortcut(.space, modifiers: [.control, .shift])
		case .option: KeyboardShortcut(.space, modifiers: .option)
		case .commandShift: KeyboardShortcut(.space, modifiers: [.command, .shift])
		case .off: nil
		}
	}
}

@MainActor @Observable
final class QuickPrompt {
	var shortcut: QuickShortcut {
		didSet {
			defaults.set(shortcut.rawValue, forKey: "quickPrompt")
			register()
		}
	}
	// Another app holds the shortcut for itself.
	private(set) var taken = false
	private(set) var open = false
	// Each change opens or closes its projects.
	var choosing = 0
	// Whether what is on the screen goes along, which its picture in the prompt shows. Each prompt takes a new one.
	private(set) var sharing = false
	private(set) var picture: PastedImage?
	@ObservationIgnored private var taking: Task<Void, Never>?
	@ObservationIgnored private let defaults: UserDefaults
	@ObservationIgnored private let app: AppModel
	@ObservationIgnored private unowned let shell: Shell
	@ObservationIgnored private var hotKey: EventHotKeyRef?
	@ObservationIgnored private var panel: QuickPanel?
	// What is being written. Words left unsent are there the next time, for the account that wrote them.
	@ObservationIgnored private var session: SessionModel?
	@ObservationIgnored private var account: String?
	// The app the person was in. A click in one of the prompt's menus brings this app forward.
	@ObservationIgnored private var before: NSRunningApplication?

	init(app: AppModel, shell: Shell) {
		self.app = app
		self.shell = shell
		defaults = app.defaults
		shortcut = defaults.string(forKey: "quickPrompt").flatMap(QuickShortcut.init) ?? .controlShift
	}

	// Once, when the app has started.
	func listen() {
		var pressed = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
		InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
			MainActor.assumeIsolated { AppDelegate.shell?.quick.toggle() }
			return noErr
		}, 1, &pressed, nil, nil)
		register()
		// ⌃S. With another app in front, macOS offers the menus only what is pressed with ⌘. As ⌘ would type it, the key
		// is the same on a keyboard without Latin letters.
		NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
			guard event.modifierFlags.intersection([.control, .shift, .option, .command]) == .control,
			      event.characters(byApplyingModifiers: .command)?.lowercased() == "s" else { return event }
			let held = event.isARepeat
			let taken = MainActor.assumeIsolated {
				guard let self, self.open else { return false }
				if !held { self.share() }
				return true
			}
			return taken ? nil : event
		}
		NotificationCenter.default.addObserver(forName: NSWindow.didResignKeyNotification, object: nil, queue: .main) { [weak self] _ in
			// The window that takes the keyboard instead has it a moment later.
			DispatchQueue.main.async { self?.leave() }
		}
	}

	private func register() {
		if let hotKey { UnregisterEventHotKey(hotKey) }
		hotKey = nil
		taken = false
		guard let modifiers = shortcut.carbon else { return }
		taken = RegisterEventHotKey(UInt32(kVK_Space), UInt32(modifiers), EventHotKeyID(signature: 0x7469_6E79, id: 1), GetApplicationEventTarget(), 0, &hotKey) != noErr
	}

	func toggle() {
		if panel?.isVisible == true { cancel() } else { Task { await show() } }
	}

	private func show() async {
		// Right after the Mac started, the app may still be signing in or have found no network.
		guard await shell.ready(app), !app.newSessionModels.isEmpty else { return shell.showWindow() }
		guard panel?.isVisible != true else { return }
		let session = draft()
		let panel = panel ?? QuickPanel()
		self.panel = panel
		panel.onCancel = { [weak self] in self?.cancel() }
		before = NSApp.isActive ? nil : NSWorkspace.shared.frontmostApplication
		// As the person left it. Without macOS's permission it is off, and only turning it on asks.
		sharing = defaults.bool(forKey: "quickPromptScreen") && CGPreflightScreenCaptureAccess()
		let view = NSHostingView(rootView: QuickView(session: session) { [weak self] in self?.send() } resize: { [weak panel] in panel?.fit($0) }
			.environment(app).environment(shell))
		let height = view.fittingSize.height
		view.sizingOptions = []
		panel.contentView = view
		panel.place(height: height)
		// Before it shows, so the first letter typed is in it. Left to itself, the keyboard can land on a button.
		view.layoutSubtreeIfNeeded()
		if let field = Self.field(in: view) { panel.makeFirstResponder(field) }
		panel.alphaValue = 0
		panel.makeKeyAndOrderFront(nil)
		open = true
		if sharing { take() }
		NSAnimationContext.runAnimationGroup({ $0.duration = 0.12; panel.animator().alphaValue = 1 }, completionHandler: nil)
	}

	private static func field(in view: NSView) -> NSView? {
		if view is ComposerText.Field { return view }
		for each in view.subviews { if let found = field(in: each) { return found } }
		return nil
	}

	private func draft() -> SessionModel {
		if let session, account == app.me?.id, session.hasDraft {
			if let project = session.projectId, !app.projects.contains(where: { $0.id == project && !$0.archived }) { app.file(session, in: nil) }
			return session
		}
		let fresh = app.unfiled()
		app.file(fresh, in: app.recentProject)
		session = fresh
		account = app.me?.id
		return fresh
	}

	// Esc or the shortcut puts it away, and the person is back where they were.
	private func cancel() {
		hide()
		if NSApp.isActive { before?.activate() }
	}

	private func hide() {
		panel?.orderOut(nil)
		open = false
		stopSharing()
		// Nothing of it stays alive, and a dictation ends.
		panel?.contentView = nil
	}

	// Typing somewhere else closes it. Its menus and alerts are part of it, and so is macOS asking for the microphone.
	private func leave() {
		guard let panel, panel.isVisible, session?.dictating != true else { return }
		if let key = NSApp.keyWindow, Self.belongs(key, to: panel) { return }
		hide()
	}

	private static func belongs(_ window: NSWindow, to panel: NSWindow) -> Bool {
		var window: NSWindow? = window
		while let some = window {
			if some === panel { return true }
			window = some.parent ?? some.sheetParent
		}
		return false
	}

	// ---- The screen ----

	func share() {
		guard open else { return }
		if sharing {
			defaults.set(false, forKey: "quickPromptScreen")
			return stopSharing()
		}
		// Kept also while macOS has yet to allow it, because allowing it reopens the app.
		defaults.set(true, forKey: "quickPromptScreen")
		guard CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess() else {
			// macOS asks only the first time, in a window that would open under the prompt. The words are kept.
			if defaults.bool(forKey: "quickPromptScreenAsked") { Task { await Self.askForScreen() } } else { hide() }
			return defaults.set(true, forKey: "quickPromptScreenAsked")
		}
		sharing = true
		take()
	}

	private static func askForScreen() async {
		guard await Platform.confirm(Question(title: "Allow tiny-harness to see your screen?", message: "In System Settings, turn on tiny-harness under Screen & System Audio Recording. Then quit and reopen tiny-harness.", confirm: "Open System Settings", destructive: false)) else { return }
		Platform.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!)
	}

	private func stopSharing() {
		taking?.cancel()
		taking = nil
		sharing = false
		picture = nil
	}

	private func take() {
		guard let panel, let screen = panel.screen ?? NSScreen.main, let display = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID else { return stopSharing() }
		// The prompt and its menus stay out of the picture. The app's own window is part of what the person sees.
		let ours = Set(NSApp.windows.filter { Self.belongs($0, to: panel) }.map { CGWindowID(truncatingIfNeeded: $0.windowNumber) })
		taking = Task { [weak self] in
			let image = try? await Self.picture(of: display, without: ours)
			guard let self, !Task.isCancelled else { return }
			taking = nil
			picture = image
			guard image == nil else { return }
			defaults.set(false, forKey: "quickPromptScreen")
			stopSharing()
			Platform.report("Couldn’t take a picture of your screen.")
		}
	}

	nonisolated private static func picture(of id: CGDirectDisplayID, without windows: Set<CGWindowID>) async throws -> PastedImage? {
		let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
		guard let display = content.displays.first(where: { $0.displayID == id }) else { return nil }
		let filter = SCContentFilter(display: display, excludingWindows: content.windows.filter { windows.contains($0.windowID) })
		let pixels = CGSize(width: filter.contentRect.width * CGFloat(filter.pointPixelScale), height: filter.contentRect.height * CGFloat(filter.pointPixelScale))
		let scale = min(1, CGFloat(PastedImage.side) / max(pixels.width, pixels.height))
		let setup = SCStreamConfiguration()
		setup.width = Int(pixels.width * scale)
		setup.height = Int(pixels.height * scale)
		setup.captureResolution = .best
		let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: setup)
		return NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]).flatMap { PastedImage($0) }
	}

	// ---- Sending ----

	private func send() {
		guard let session, session.hasDraft, !session.dictating, !session.planUnavailable else { return }
		if let taking {
			// Return came before the picture did, which takes a moment.
			Task {
				await taking.value
				if open, self.session === session, !sharing || picture != nil { send() }
			}
			return
		}
		if let picture {
			guard session.draftImages.count < PastedImage.limit else { return app.report("You can send up to \(PastedImage.limit) images in one message, with the one of your screen.") }
			session.draftImages.insert(picture, at: 0)
		}
		self.session = nil
		hide()
		app.begin(session)
		shell.showWindow()
	}
}

private struct QuickView: View {
	let session: SessionModel
	let send: () -> Void
	let resize: (CGFloat) -> Void
	@Environment(Shell.self) private var shell
	@State private var focused = false

	var body: some View {
		Composer(session: session, focused: $focused, flush: true, quick: send,
			screen: ScreenShare(on: shell.quick.sharing, picture: shell.quick.picture?.preview) { shell.quick.share() }, choosing: shell.quick.choosing)
			.fixedSize(horizontal: false, vertical: true)
			.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { resize($0) }
			.frame(width: QuickPanel.width)
			.frame(maxHeight: .infinity, alignment: .top)
			.foregroundStyle(Th.ink)
	}
}

// It takes the keyboard without bringing the app forward, so closing it leaves the person where they were.
private final class QuickPanel: NSPanel {
	static let width = Th.column
	var onCancel: () -> Void = {}

	init() {
		super.init(contentRect: NSRect(x: 0, y: 0, width: Self.width, height: 100), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
		level = .floating
		collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
		hidesOnDeactivate = false
		isReleasedWhenClosed = false
		isOpaque = false
		backgroundColor = .clear
		hasShadow = true
		animationBehavior = .none
		title = "Quick Prompt"
		identifier = NSUserInterfaceItemIdentifier("quick-prompt")
	}

	override var canBecomeKey: Bool { true }
	override func cancelOperation(_ sender: Any?) { onCancel() }
	override func performClose(_ sender: Any?) { onCancel() }
	// AppKit offers Close only to a window with a button for it.
	override func validateMenuItem(_ item: NSMenuItem) -> Bool { item.action == #selector(performClose(_:)) || super.validateMenuItem(item) }

	// Where Spotlight opens, on the screen the person is looking at.
	func place(height: CGFloat) {
		let mouse = NSEvent.mouseLocation
		guard let area = (NSScreen.screens.first { $0.frame.contains(mouse) } ?? NSScreen.main)?.visibleFrame else { return }
		setFrame(NSRect(x: (area.midX - Self.width / 2).rounded(), y: (area.maxY - area.height * 0.22 - height).rounded(), width: Self.width, height: height), display: true)
	}

	// Its top stays where it is, so a new line grows it downward.
	func fit(_ height: CGFloat) {
		guard isVisible, abs(frame.height - height) > 0.5 else { return }
		setFrame(NSRect(x: frame.minX, y: frame.maxY - height, width: Self.width, height: height), display: true)
		DispatchQueue.main.async { self.invalidateShadow() }
	}
}

// Its part of Settings, under General.
struct QuickSettings: View {
	@Environment(Shell.self) private var shell
	@State private var login = SMAppService.mainApp.status

	var body: some View {
		@Bindable var quick = shell.quick
		Section {
			Picker("Quick Prompt", selection: $quick.shortcut) {
				ForEach(QuickShortcut.allCases) { Text($0.name).tag($0) }
			}
			.accessibilityIdentifier("quick-prompt-shortcut")
			Toggle("Open at Login", isOn: Binding { login == .enabled || login == .requiresApproval } set: { on in
				do { if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() } } catch { Platform.report(error.localizedDescription) }
				login = SMAppService.mainApp.status
			})
			.accessibilityIdentifier("open-at-login")
		} footer: {
			Text(login == .requiresApproval ? "Allow tiny-harness under Login Items in System Settings."
				: quick.taken ? "Another app uses \(quick.shortcut.name). Choose a different shortcut."
				: "Starts a session from any app while tiny-harness is running, also with its window closed.")
		}
		.onAppear { login = SMAppService.mainApp.status }
	}
}
