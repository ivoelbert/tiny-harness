// The list of keyboard shortcuts (⌘/, or the Help menu). It floats over the app without taking its place, so a person
// can try what they read. It only describes them: the menus in TinyHarnessApp.swift and SessionActions.swift, and the
// composer, hold the shortcuts themselves. The page has its own in public/shortcuts.js.
import SwiftUI

struct ShortcutsWindow: Scene {
	static let id = "shortcuts"
	let quick: QuickPrompt

	var body: some Scene {
		UtilityWindow("Keyboard Shortcuts", id: Self.id) { ShortcutsView(quick: quick) }
			.windowResizability(.contentSize)
			.defaultSize(width: 340, height: 640)
			.defaultPosition(.trailing)
			.restorationBehavior(.disabled)
			// Its item is in the Help menu, not in View.
			.commandsRemoved()
	}
}

private struct ShortcutsView: View {
	let quick: QuickPrompt

	var body: some View {
		Form {
			Section("Sessions") {
				row("New Session", "⌘N")
				row("Choose Its Project", "⌘P")
				row("Archive", "⌃⌘A")
				row("Open in Browser", "⇧⌘O")
			}
			Section("Writing") {
				row("Send", "Return")
				row("New Line", "⇧Return")
				row("Mention Someone", "@")
				row("Start or Finish Dictation", "⇧⌘D")
				row("Stop the Agent", "⌘.")
			}
			Section("Getting Around") {
				row("Find Sessions and Projects", "⌘K")
				row("Back", "⌘[")
				row("Forward", "⌘]")
				row("Projects", "⇧⌘P")
				row("Schedules", "⇧⌘S")
				row("Workflows", "⇧⌘W")
				row("Artifacts", "⇧⌘A")
				row("Settings", "⌘,")
				row("Keyboard Shortcuts", "⌘/")
			}
			// The person chooses its shortcut in Settings, or turns it off.
			if quick.shortcut != .off {
				Section("Quick Prompt") {
					row("Open over Any App", quick.shortcut.name)
					row("Share Screen", "⌃S")
				}
			}
			Section("Live iPhone App") { row("Pinch", "⌥Drag") }
		}
		.formStyle(.grouped)
		.frame(width: 340)
		.frame(minHeight: 300, maxHeight: .infinity)
	}

	private func row(_ title: String, _ keys: String) -> some View { LabeledContent(title, value: keys) }
}
