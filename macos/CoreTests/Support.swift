// What the unit tests share: the app's model started on the demo (Core/Demo.swift) with the saved answers in
// macos/Fixtures, so a test reads and changes the same things the app would, with no network and no window.
import XCTest

@MainActor
enum TestApp {
	static let fixtures = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().appending(path: "Fixtures")

	// A signed-in app, or one in a state TH_DEMO_STATE names. Each has its own memory, so tests do not see each other.
	static func make(_ state: Set<String> = []) async -> AppModel { await pair(state).app }

	// With its demo, for what other people do meanwhile.
	static func pair(_ state: Set<String> = []) async -> (app: AppModel, demo: Demo) {
		let defaults = UserDefaults(suiteName: "tiny-harness-tests-\(UUID().uuidString)")!
		let demo = Demo(directory: fixtures, state: state, paced: false)
		let app = AppModel(transport: demo, web: Demo.web, defaults: defaults, token: .some(state.contains("signed-out") ? nil : "demo"))
		await app.start()
		return (app, demo)
	}

	// Waits for something the demo does a moment later, such as a turn's end.
	static func wait(_ what: String, seconds: Double = 5, file: StaticString = #filePath, line: UInt = #line, until done: () -> Bool) async {
		let limit = Date().addingTimeInterval(seconds)
		while !done() {
			if Date() > limit { return XCTFail("Waited \(seconds)s for \(what)", file: file, line: line) }
			try? await Task.sleep(for: .milliseconds(1))
		}
	}
}
