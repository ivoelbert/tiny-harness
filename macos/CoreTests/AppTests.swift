// The app's model on the demo: how sessions are listed, where the window goes, and what a turn leaves in a session.
import XCTest

@MainActor
final class AppTests: XCTestCase {
	private var reported: [String] = []

	override func setUp() async throws {
		reported = []
		Platform.report = { [weak self] in self?.reported.append($0) }
		Platform.confirm = { _ in true }
	}

	// ---- The list ----

	func testSessionsListByProjectWithThreadsUnderTheirSession() async {
		let app = await TestApp.make()
		XCTAssertEqual(app.groups.map(\.id), ["p-harness", "p-site", ""])
		let harness = app.groups[0].families
		// r-nightly is a schedule's run, which stays out of the list.
		XCTAssertEqual(harness.map(\.id), ["s-flaky", "s-nightly", "s-changelog"])
		XCTAssertEqual(harness[0].threads.map(\.id), ["t-audit", "t-docs"])
		// s-flaky itself is idle. It is at work because its thread t-docs is.
		XCTAssertFalse(harness[0].session.running)
		XCTAssertTrue(harness[0].busy)
		XCTAssertFalse(harness[1].busy)
	}

	func testAScheduleRunIsListedOnlyWhileItIsOpen() async {
		let app = await TestApp.make()
		app.open("r-nightly")
		XCTAssertTrue(app.groups[0].families.contains { $0.id == "r-nightly" })
		app.open("s-hello")
		XCTAssertFalse(app.groups[0].families.contains { $0.id == "r-nightly" })
	}

	func testFoldedThreadsStillShowTheOneThatIsOpen() async {
		let app = await TestApp.make()
		app.fold("s-flaky", true)
		let family = app.groups[0].families[0]
		XCTAssertTrue(app.isFolded(family))
		app.open("t-audit")
		XCTAssertFalse(app.isFolded(family))
		app.open("s-hello")
		XCTAssertTrue(app.isFolded(family))
	}

	func testFindReadsASessionsProjectNameAndLeavesRunsOut() async {
		let app = await TestApp.make()
		let website = app.find("website")
		XCTAssertEqual(website.projects.map(\.id), ["p-site"])
		XCTAssertEqual(Set(website.sessions.map(\.id)), ["s-pricing", "s-copy"])
		XCTAssertEqual(app.find("HELLO").sessions.map(\.id), ["s-hello"])
		// Only the run r-nightly is called this, and runs are not found.
		XCTAssertTrue(app.find("Check dependencies for updates").sessions.isEmpty)
		XCTAssertTrue(app.find("   ").sessions.isEmpty)
	}

	// ---- Places ----

	func testBackAndForwardWalkThePlacesTheWindowShowed() async {
		let app = await TestApp.make()
		app.open("s-hello")
		app.show(.projects)
		app.show(.project("p-site"))
		XCTAssertFalse(app.canGoForward)
		app.goBack()
		XCTAssertEqual(app.place, .projects)
		app.goBack()
		XCTAssertEqual(app.place, .session)
		XCTAssertEqual(app.current.id, "s-hello")
		app.goForward()
		XCTAssertEqual(app.place, .projects)
		XCTAssertTrue(app.canGoForward)
		// Going somewhere new forgets what was ahead.
		app.open("s-copy")
		XCTAssertFalse(app.canGoForward)
		app.goBack()
		XCTAssertEqual(app.place, .projects)
	}

	func testANewSessionStartsInTheProjectTheWindowShows() async {
		let app = await TestApp.make()
		app.show(.project("p-site"))
		XCTAssertEqual(app.projectHere, "p-site")
		// An archived project takes no new sessions.
		app.show(.project("p-old"))
		XCTAssertNil(app.projectHere)
		app.open("s-flaky")
		XCTAssertEqual(app.projectHere, "p-harness")
		app.showSchedules()
		XCTAssertNil(app.projectHere)
	}

	// ---- A turn ----

	private func opened(_ id: String, in app: AppModel) async -> SessionModel {
		app.open(id)
		let session = app.current!
		await TestApp.wait("the session's history") { session.ready }
		return session
	}

	func testAMessageRunsATurnWhichLeavesItsStepsReplyAndEnd() async {
		let app = await TestApp.make()
		let session = await opened("s-hello", in: app)
		XCTAssertEqual(session.items.map(\.kind), [.user, .reply, .end])
		session.draft = "Count the files"
		await session.send()
		XCTAssertEqual(session.draft, "")
		await TestApp.wait("the turn's end") { !session.running && session.items.last?.kind == .end }
		let added = Array(session.items.dropFirst(3))
		XCTAssertEqual(added.map(\.kind), [.user, .steps, .reply, .end])
		XCTAssertEqual(added[0].text, "Count the files")
		XCTAssertEqual(added[1].steps.map(\.title), ["List the workspace"])
		XCTAssertEqual(added[1].steps[0].output, "README.md\nsrc\ntest")
		XCTAssertFalse(added[1].steps[0].running)
		XCTAssertEqual(added[2].text, "This is the demo, so nothing ran. You wrote: Count the files")
		// The demo's turn took 1400 ms over two steps.
		XCTAssertEqual(added[3].text, "1s · 2 steps")
		// The reply that streamed in was replaced by its final copy, not shown twice.
		XCTAssertEqual(session.live, "")
		XCTAssertTrue(reported.isEmpty)
	}

	func testStoppingEndsTheTurnAsStoppedAndSettlesItsCommand() async {
		let app = await TestApp.make()
		let session = await opened("s-hello", in: app)
		session.draft = "slow please"
		await session.send()
		await TestApp.wait("the command to start") { session.items.last?.steps.last?.running == true }
		await session.stop()
		await TestApp.wait("the turn's end") { !session.running }
		XCTAssertEqual(session.items.last?.kind, .stopped)
		XCTAssertEqual(session.items.last { $0.kind == .steps }?.steps.last?.running, false)
	}

	func testAFailedTurnSaysWhatFailedInTheSession() async {
		let app = await TestApp.make()
		let session = await opened("s-hello", in: app)
		session.draft = "fail now"
		await session.send()
		await TestApp.wait("the turn's end") { !session.running && session.items.last?.kind == .problem }
		XCTAssertEqual(session.items.last?.text, "The demo turn failed, as the message asked.")
	}

	func testWithoutAPlanTheWordsComeBackAndClaudeOpens() async {
		let app = await TestApp.make(["no-claude"])
		let session = app.current!
		XCTAssertNil(session.id)
		session.draft = "Hello there"
		await session.send()
		XCTAssertEqual(session.draft, "Hello there")
		XCTAssertFalse(session.running)
		XCTAssertFalse(session.items.contains { $0.kind == .user })
		XCTAssertEqual(app.sheet, .claude)
		// The Claude sheet says why. An alert as well would say it twice.
		XCTAssertTrue(reported.isEmpty)
	}

	func testARefusedClaudeCodeIsExplainedUntilAnotherIsTyped() async {
		let app = await TestApp.make(["no-claude"])
		let connect = ClaudeConnect(app: app)
		await connect.prepare()
		connect.code = "wrong"
		await connect.submit()
		XCTAssertFalse(app.connected)
		// The field is emptied for the next code, which the sheet reports as an edit like any other.
		XCTAssertEqual(connect.code, "")
		await connect.edited(from: "wrong", to: "")
		XCTAssertNotNil(connect.error)
		connect.code = "a"
		await connect.edited(from: "", to: "a")
		XCTAssertNil(connect.error)
	}

	func testAMissingBranchIsSaidUnderTheSessionNotInAnAlert() async {
		let app = await TestApp.make()
		app.fresh("p-harness", carry: false)
		let session = app.current!
		session.draft = "no branch here"
		await session.send()
		XCTAssertEqual(session.checkoutError, "The branch “main” does not exist in this repository.")
		XCTAssertEqual(session.draft, "no branch here")
		XCTAssertTrue(reported.isEmpty)
	}

	// ---- Changing sessions ----

	func testRenamingCollapsesSpaces() async {
		let app = await TestApp.make()
		await app.rename("s-hello", to: "  Greetings   to all \n")
		XCTAssertEqual(app.sessions.first { $0.id == "s-hello" }?.title, "Greetings to all")
		XCTAssertNil(app.renaming)
	}

	func testDeletingASessionAsksAndTakesItsThreadsAlong() async {
		let app = await TestApp.make()
		var asked: [Question] = []
		Platform.confirm = { question in
			asked.append(question)
			return false
		}
		await app.delete("s-flaky")
		XCTAssertEqual(asked.count, 1)
		XCTAssertTrue(asked[0].message.contains("2 threads"), asked[0].message)
		XCTAssertTrue(app.sessions.contains { $0.id == "s-flaky" })
		Platform.confirm = { _ in true }
		await app.delete("s-flaky")
		XCTAssertFalse(app.sessions.contains { ["s-flaky", "t-audit", "t-docs"].contains($0.id) })
		XCTAssertTrue(app.sessions.contains { $0.id == "s-nightly" })
	}

	func testAThreadTheAgentDeletedLeavesTheListAndKeepsItsRow() async {
		let app = await TestApp.make()
		let session = await opened("s-flaky", in: app)
		session.draft = "delete threads when you are done"
		await session.send()
		await TestApp.wait("the thread to leave the list") { !app.sessions.contains { $0.id == "t-audit" } }
		// A thread still at work is not the agent's to delete.
		XCTAssertTrue(app.sessions.contains { $0.id == "t-docs" })
		let last = session.items.flatMap(\.steps).flatMap(\.threads).last
		XCTAssertEqual(last?.thread, "t-audit")
		XCTAssertEqual(last?.deleted, true)
		XCTAssertEqual(session.items.flatMap(\.steps).last { $0.kind == .threads }?.meta, "1 deleted")
	}

	func testMovingASessionFilesItsThreadsWithIt() async {
		let app = await TestApp.make()
		await app.move("s-flaky", to: "p-site")
		XCTAssertEqual(app.sessions.filter { $0.projectId == "p-site" }.map(\.id).sorted(), ["s-copy", "s-flaky", "s-pricing", "t-audit", "t-docs"])
	}

	// ---- Signing in ----

	func testSigningInLoadsTheAccount() async {
		let app = await TestApp.make(["signed-out"])
		XCTAssertEqual(app.phase, .signedOut)
		XCTAssertEqual(app.providers.map(\.id), ["google", "github"])
		await app.signIn(with: "github")
		XCTAssertEqual(app.phase, .signedIn)
		XCTAssertEqual(app.me?.profile?.name, "Ada Morgan")
		await app.signOut()
		XCTAssertEqual(app.phase, .signedOut)
		XCTAssertTrue(app.sessions.isEmpty)
	}
}
