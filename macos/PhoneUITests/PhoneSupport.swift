// What the iPhone's UI tests share. Each test starts the real app in the simulator on the demo (Core/Demo.swift) with
// the saved answers in macos/Fixtures, then taps and types as a person would. Nothing reaches the network, and the
// demo starts the same way every time, so a test may change anything. macos/AGENTS.md says what belongs in a UI test.
import XCTest

@MainActor
class PhoneTestCase: XCTestCase {
	var app: XCUIApplication!

	override func setUp() async throws {
		continueAfterFailure = false
	}

	// Starts the app. `state` is what TH_DEMO_STATE takes, such as "signed-out" or "no-claude". A simulator's app
	// reads the Mac's files, so the demo's answers stay where they are. `more` is any other variable of the demo.
	@discardableResult
	func launch(state: String = "", open: String? = nil, more: [String: String] = [:]) -> XCUIApplication {
		let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "Fixtures")
		app = XCUIApplication()
		app.launchEnvironment = ["TH_DEMO": fixtures.path, "TH_DEMO_STATE": state].merging(more) { $1 }
		if let open { app.launchEnvironment["TH_DEMO_OPEN"] = open }
		app.launch()
		if !state.contains("signed-out") && open == nil { appears(bar("Sessions"), "The list of sessions") }
		return app
	}

	// The navigation bar of the screen on show, by its title.
	func bar(_ title: String) -> XCUIElement { app.navigationBars[title] }
	// A session's row in the list.
	func session(_ id: String) -> XCUIElement { app.buttons["session-\(id)"].firstMatch }
	// A button whose words start with these. A row's label goes on to say what else the row shows, such as its date.
	func button(_ words: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", words)).firstMatch }
	var composer: XCUIElement { app.textViews["composer"] }
	var act: XCUIElement { app.buttons["act"] }

	// Text in the transcript that holds these words. Replies are text views, so the words are their value.
	func transcript(_ text: String) -> XCUIElement {
		app.textViews.matching(NSPredicate(format: "value CONTAINS %@", text)).firstMatch
	}

	// Goes back with the bar's own button, which is its first.
	func back() { app.navigationBars.buttons.firstMatch.tap() }

	// Waits until a field holds the words just typed. The iPhone's keyboard is a process of its own, so on a busy
	// simulator a tap made right after typing can reach the app before the letters do.
	func holds(_ field: XCUIElement, _ text: String, timeout: TimeInterval = 8, file: StaticString = #filePath, line: UInt = #line) {
		let held = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS %@", text), object: field)
		XCTAssertEqual(XCTWaiter().wait(for: [held], timeout: timeout), .completed, "The field holds “\(field.value as? String ?? "")”, not “\(text)”.", file: file, line: line)
	}

	func appears(_ element: XCUIElement, _ what: String, timeout: TimeInterval = 8, file: StaticString = #filePath, line: UInt = #line) {
		XCTAssertTrue(element.waitForExistence(timeout: timeout), "\(what) did not appear.", file: file, line: line)
	}

	func goes(_ element: XCUIElement, _ what: String, timeout: TimeInterval = 8, file: StaticString = #filePath, line: UInt = #line) {
		XCTAssertTrue(element.waitForNonExistence(timeout: timeout), "\(what) did not go away.", file: file, line: line)
	}
}
