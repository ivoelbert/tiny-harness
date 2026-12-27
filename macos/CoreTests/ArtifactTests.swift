import XCTest

// The pages agents publish: the place that lists them, the open one with its versions, and who can see it.
@MainActor
final class ArtifactTests: XCTestCase {
	private var reported: [String] = []
	private var asked: [Question] = []

	override func setUp() async throws {
		reported = []
		asked = []
		Platform.report = { [weak self] in self?.reported.append($0) }
		Platform.confirm = { [weak self] in
			self?.asked.append($0)
			return true
		}
	}

	private func opened(_ app: AppModel, _ id: String) async -> ArtifactPage {
		app.showArtifact(id)
		await app.artifacts.page(id).refresh()
		return app.artifacts.page(id)
	}

	func testThePlaceListsOnesOwnAndSharedArtifactsByProject() async throws {
		let app = await TestApp.make(["team"])
		XCTAssertNil(app.artifacts.all)
		await app.artifacts.load()
		XCTAssertEqual(app.artifacts.all?.map(\.id), ["a-suite", "a-retry", "a-signups", "a-landing", "a-slow"])
		XCTAssertEqual(app.artifacts.all?.first?.owner?.name, "Max Weber")
		XCTAssertEqual(app.artifacts.all?.map(\.audience), [.project, .everyone, .person, .person, .person])
		app.artifacts.filter = .project("p-harness")
		XCTAssertEqual(app.artifacts.shown?.map(\.id), ["a-suite", "a-retry"])
		app.artifacts.filter = .none
		XCTAssertEqual(app.artifacts.shown?.map(\.id), ["a-signups", "a-slow"])
	}

	func testAFailedListCanBeReadAgainAndALaterFailureKeepsIt() async {
		let app = await TestApp.make(["artifacts-failed"])
		await app.artifacts.load()
		XCTAssertNil(app.artifacts.all)
		XCTAssertNotNil(app.artifacts.failed)
		await app.artifacts.load()
		XCTAssertNil(app.artifacts.failed)
		XCTAssertEqual(app.artifacts.all?.count, 4)
		XCTAssertTrue(reported.isEmpty)
	}

	func testATurnShowsOneCardForAnArtifactAtItsLastVersion() async {
		let app = await TestApp.make()
		app.open("s-copy")
		await TestApp.wait("history") { app.current.ready }
		XCTAssertEqual(app.current.items.compactMap(\.artifact), [ArtifactInfo(id: "a-landing", version: 3, title: "Landing page, tightened")])
		app.current.draft = "publish"
		await app.current.send()
		await TestApp.wait("the turn") { !app.current.running }
		XCTAssertEqual(app.current.items.compactMap(\.artifact?.version), [3, 4], "An earlier turn keeps its card.")
	}

	func testAnOpenPageStaysUntilTheNewVersionIsAskedFor() async throws {
		let app = await TestApp.make()
		app.open("s-copy")
		await TestApp.wait("history") { app.current.ready }
		let session = app.current!
		let page = await opened(app, "a-landing")
		XCTAssertEqual(page.shown, 3)
		XCTAssertEqual(page.html?.contains("Version 3"), true)
		XCTAssertNil(page.newer)

		session.draft = "publish"
		await session.send()
		await TestApp.wait("the new version") { session.items.contains { $0.artifact?.version == 4 } }
		await page.refresh()
		XCTAssertEqual(page.shown, 3)
		XCTAssertEqual(page.newer, 4)
		await page.show(4)
		XCTAssertEqual(page.html?.contains("Version 4"), true)
		XCTAssertNil(page.newer)

		await page.show(1)
		await page.refresh()
		XCTAssertEqual(page.shown, 1, "An earlier version stays while it is read.")
		XCTAssertNil(page.newer)
		// Coming to it again shows the latest.
		_ = await opened(app, "a-landing")
		XCTAssertEqual(page.shown, 4)
	}

	func testLinksOpenTheLatestVersionOrTheOneTheyName() async {
		let app = await TestApp.make()
		XCTAssertEqual(app.link(for: DEFAULT_SERVER.appending(path: "a/a-landing")), .artifact("a-landing", version: nil))
		XCTAssertNil(app.link(for: URL(string: "https://other.example/a/a-landing")!))
		XCTAssertNil(app.link(for: DEFAULT_SERVER.appending(path: "pub/a-landing")), "A public page is the browser's.")
		app.open("s-copy")
		app.sheet = .plans
		XCTAssertTrue(app.openLink(URL(string: "/a/a-landing?version=2", relativeTo: DEFAULT_SERVER)!.absoluteURL))
		XCTAssertNil(app.sheet)
		XCTAssertEqual(app.place, .artifact("a-landing"))
		let page = app.artifacts.page("a-landing")
		await page.refresh()
		XCTAssertEqual(page.shown, 2)
		app.goBack()
		XCTAssertEqual(app.shown, "s-copy")
	}

	func testALinkWaitsForSignIn() async {
		let app = await TestApp.make(["signed-out"])
		XCTAssertTrue(app.openLink(DEFAULT_SERVER.appending(path: "a/a-landing")))
		XCTAssertEqual(app.place, .session)
		await app.signIn(with: "github")
		XCTAssertEqual(app.place, .artifact("a-landing"))
	}

	func testSharingIsThePersonsAndCanBeTakenBack() async throws {
		let app = await TestApp.make(["team"])
		await app.artifacts.load()
		let page = await opened(app, "a-landing")
		await app.artifacts.share("a-landing", true)
		XCTAssertEqual(page.artifact?.audience, .project)
		await app.artifacts.publish("a-landing", true)
		XCTAssertEqual(page.artifact?.audience, .everyone)
		XCTAssertNotNil(page.artifact?.publicUrl)
		XCTAssertEqual(app.artifacts.all?.first { $0.id == "a-landing" }?.audience, .everyone)
		await app.artifacts.publish("a-landing", false)
		await app.artifacts.share("a-landing", false)
		XCTAssertEqual(page.artifact?.audience, .person)
		XCTAssertEqual(page.artifact?.versions?.count, 3)

		// The Worker refuses a change to Max's, and it goes back.
		_ = await opened(app, "a-suite")
		await app.artifacts.rename("a-suite", to: "Mine now")
		XCTAssertEqual(app.artifacts.page("a-suite").artifact?.title, "Where the test suite spends nine minutes")
		XCTAssertEqual(reported.count, 1)
	}

	func testADeletedArtifactLeavesNoWayBack() async throws {
		let app = await TestApp.make()
		app.show(.artifacts)
		await app.artifacts.load()
		let page = await opened(app, "a-retry")
		await app.artifacts.delete(try XCTUnwrap(page.artifact))
		XCTAssertEqual(asked.first?.message.contains("public link stops working"), true)
		XCTAssertEqual(app.place, .artifacts)
		XCTAssertEqual(app.artifacts.all?.contains { $0.id == "a-retry" }, false)
		app.goBack()
		XCTAssertEqual(app.place, .artifacts)

		let gone = await opened(app, "a-retry")
		XCTAssertTrue(gone.gone)
		XCTAssertNotNil(gone.failed)
	}
}
