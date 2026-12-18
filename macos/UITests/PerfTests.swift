// What `macos/check.sh perf` runs, and nothing else does: it has the app count its own frames (FrameProbe) while a
// long reply is written and while the transcript of s-long scrolls, and prints when each began and ended. check.sh
// adds up the frames between those marks and judges them. Asking the app about an element stops its main thread for
// about a fifth of a second, so nothing is asked between two marks.
import XCTest

@MainActor
final class PerfTests: XCTestCase {
	func testAStreamedReplyAndScrolling() {
		continueAfterFailure = false
		let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "Fixtures")
		let app = XCUIApplication()
		app.launchEnvironment = ["TH_DEMO": fixtures.path, "TH_DEMO_OPEN": "s-long", "TH_DEMO_WINDOW": "1180x720", "TH_DEMO_FRAMES": "/tmp/th-frames-mac.log"]
		app.launch()
		let composer = app.textViews["composer"]
		XCTAssertTrue(composer.waitForExistence(timeout: 10))
		composer.click()
		app.typeText("long reply")
		let wheel = app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.65, dy: 0.45))
		sleep(3)

		mark("stream-start")
		app.typeKey(.return, modifierFlags: [])
		sleep(9)
		mark("stream-end")
		let end = app.textViews.matching(NSPredicate(format: "value CONTAINS %@", "Paragraph 8.")).firstMatch
		XCTAssertTrue(end.waitForExistence(timeout: 5))

		mark("scroll-start")
		for distance in [CGFloat(700), -700] { for _ in 0 ..< 25 { wheel.scroll(byDeltaX: 0, deltaY: distance) } }
		mark("scroll-end")
	}

	private func mark(_ name: String) { print("PERFMARK \(Int(Date().timeIntervalSince1970)) \(name)") }
}
