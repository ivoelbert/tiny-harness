// What `macos/check.sh perf` runs, and nothing else does: it has the app count its own frames (FrameProbe) while a
// long reply is written and while the transcript of s-long is swiped, and prints when each began and ended. check.sh
// adds up the frames between those marks and judges them. Asking the app about an element stops its main thread for
// about a fifth of a second, so nothing is asked between two marks but the one tap that sends.
import XCTest

@MainActor
final class PhonePerfTests: XCTestCase {
	func testAStreamedReplyAndScrolling() {
		continueAfterFailure = false
		let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "Fixtures")
		let app = XCUIApplication()
		app.launchEnvironment = ["TH_DEMO": fixtures.path, "TH_DEMO_OPEN": "s-long", "TH_DEMO_FRAMES": "/tmp/th-frames-phone.log"]
		app.launch()
		let composer = app.textViews["composer"]
		XCTAssertTrue(composer.waitForExistence(timeout: 8))
		composer.tap()
		composer.typeText("long reply")
		let typed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value CONTAINS %@", "long reply"), object: composer)
		XCTAssertEqual(XCTWaiter().wait(for: [typed], timeout: 8), .completed)
		// Both ends of a swipe are above the keyboard.
		let high = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.18)), low = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.42))
		sleep(3)

		mark("stream-start")
		app.buttons["act"].tap()
		sleep(9)
		mark("stream-end")
		let end = app.textViews.matching(NSPredicate(format: "value CONTAINS %@", "Paragraph 8.")).firstMatch
		XCTAssertTrue(end.waitForExistence(timeout: 8))

		mark("scroll-start")
		for (from, to) in [(high, low), (low, high)] {
			for _ in 0 ..< 6 { from.press(forDuration: 0.02, thenDragTo: to, withVelocity: .fast, thenHoldForDuration: 0) }
		}
		mark("scroll-end")
	}

	private func mark(_ name: String) { print("PERFMARK \(Int(Date().timeIntervalSince1970)) \(name)") }
}
