// What the UI tests share. Each test starts the real app on the demo (Core/Demo.swift) with the saved answers in
// macos/Fixtures, then clicks and types as a person would. Nothing reaches the network, and the demo starts the same
// way every time, so a test may change anything. macos/AGENTS.md says what belongs in a UI test.
import XCTest

@MainActor
class AppTestCase: XCTestCase {
	var app: XCUIApplication!

	override func setUp() async throws {
		continueAfterFailure = false
	}

	// Starts the app. `state` is what TH_DEMO_STATE takes, such as "signed-out" or "no-claude", and `more` is any
	// other variable of the demo.
	@discardableResult
	func launch(state: String = "", open: String? = nil, size: String = "1180x720", more: [String: String] = [:]) -> XCUIApplication {
		let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "Fixtures")
		app = XCUIApplication()
		app.launchEnvironment = ["TH_DEMO": fixtures.path, "TH_DEMO_STATE": state, "TH_DEMO_WINDOW": size].merging(more) { $1 }
		if let open { app.launchEnvironment["TH_DEMO_OPEN"] = open }
		app.launch()
		if !state.contains("signed-out") { XCTAssertTrue(sidebar("Projects").waitForExistence(timeout: 10), "The window did not open.") }
		return app
	}

	var window: XCUIElement { app.windows.firstMatch }

	// A row of the sidebar, by the words on it.
	func sidebar(_ title: String) -> XCUIElement { app.outlines.staticTexts[title].firstMatch }

	// Anything whose words are exactly these, whatever kind of element draws them.
	func words(_ text: String) -> XCUIElement {
		app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ OR value == %@ OR title == %@", text, text, text)).firstMatch
	}

	// Text in the transcript that holds these words. Replies are text views, so the words are their value.
	func transcript(_ text: String) -> XCUIElement {
		app.textViews.matching(NSPredicate(format: "value CONTAINS %@", text)).firstMatch
	}

	// Turns the wheel over the transcript. A distance above zero shows what is further up.
	func scrollTranscript(by distance: CGFloat) {
		window.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.45)).scroll(byDeltaX: 0, deltaY: distance)
	}

	var composer: XCUIElement { app.textViews["composer"] }
	var find: XCUIElement { app.searchFields["find"] }
	// The toolbar draws each of its buttons as a button inside a button, so the first is the one to click.
	func toolbar(_ label: String) -> XCUIElement { app.toolbars.buttons[label].firstMatch }
	var act: XCUIElement { app.buttons["act"] }

	func appears(_ element: XCUIElement, _ what: String, timeout: TimeInterval = 5, file: StaticString = #filePath, line: UInt = #line) {
		XCTAssertTrue(element.waitForExistence(timeout: timeout), "\(what) did not appear.", file: file, line: line)
	}

	func goes(_ element: XCUIElement, _ what: String, timeout: TimeInterval = 5, file: StaticString = #filePath, line: UInt = #line) {
		XCTAssertTrue(element.waitForNonExistence(timeout: timeout), "\(what) did not go away.", file: file, line: line)
	}

	// The window's title is the name of what it shows, followed by where that is when there is something to say.
	func titled(_ title: String, timeout: TimeInterval = 5, file: StaticString = #filePath, line: UInt = #line) {
		let found = XCTNSPredicateExpectation(predicate: NSPredicate(format: "title == %@ OR title BEGINSWITH %@", title, title + " – "), object: window)
		XCTAssertEqual(XCTWaiter().wait(for: [found], timeout: timeout), .completed, "The window is titled “\(window.title)”, not “\(title)”.", file: file, line: line)
	}

	// An item of the menu bar, opened by clicking as a person would.
	func menu(_ menu: String, _ item: String) {
		app.menuBars.menuBarItems[menu].click()
		app.menuBars.menuItems[item].click()
	}
}
