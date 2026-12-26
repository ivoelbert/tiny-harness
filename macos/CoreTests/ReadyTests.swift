import XCTest

// Joining a project, and what its first session asks the person to connect (Core/Ready.swift).
@MainActor
final class ReadyTests: XCTestCase {
	private var reported: [String] = []
	private var asked: [Question] = []
	private var answer = true

	override func setUp() async throws {
		reported = []
		asked = []
		answer = true
		Platform.report = { [weak self] in self?.reported.append($0) }
		Platform.confirm = { [weak self] in
			self?.asked.append($0)
			return self?.answer ?? false
		}
	}

	private func ids(_ steps: [ReadyStep]) -> [String] { steps.map(\.id) }

	func testJoiningOpensTheProjectWithWhatIsLeftToConnect() async throws {
		let app = await TestApp.make(["empty", "invited", "no-claude", "no-github"])
		XCTAssertEqual(app.me?.invitations.map(\.project), ["Atlas", "Website redesign and marketing"])
		XCTAssertTrue(app.readySteps(for: app.current).isEmpty, "The invitation comes first.")
		let moves = app.moves
		try await app.join(app.me!.invitations[0])
		XCTAssertEqual(app.current.projectId, "p-atlas")
		XCTAssertGreaterThan(app.moves, moves, "The iPhone pushes the new session.")
		XCTAssertEqual(app.me?.invitations.count, 1)

		let session = app.current!
		XCTAssertEqual(app.readySteps(for: session).map(\.done), [false, false, nil, nil], "Nothing is called missing before it is known.")
		await app.mcp.ensure("p-atlas")
		XCTAssertEqual(ids(app.waiting(for: session)), ["plan", "github", "slack", "linear"])
		XCTAssertEqual(app.readySteps(for: session).map(\.required), [true, true, false, false])
	}

	func testDecliningForgetsTheInvitation() async throws {
		let app = await TestApp.make(["invited"])
		try await app.decline(app.me!.invitations[0])
		await app.refresh()
		XCTAssertEqual(app.me?.invitations.map(\.id), ["i-long"])
		XCTAssertFalse(app.projects.contains { $0.id == "p-atlas" })
	}

	func testEachStepConnectsAndTheRestCanWait() async throws {
		let app = await TestApp.make(["joined", "no-github"])
		app.fresh("p-atlas", carry: false)
		let session = app.current!
		await app.mcp.ensure("p-atlas")
		await app.mcp.ensure("p-harness")
		let step = { (id: String) in app.readySteps(for: session).first { $0.id == id }! }
		await app.connect(step("github"), for: session)
		XCTAssertEqual(step("github").done, true)
		XCTAssertEqual(app.mcp.byProject["p-harness"]?.first { $0.name == "github" }?.oauth.signedIn, true, "One GitHub connection serves every project.")
		await app.connect(step("slack"), for: session)
		XCTAssertEqual(ids(app.waiting(for: session)), ["linear"])

		app.putOff(app.waiting(for: session), for: session)
		XCTAssertTrue(app.waiting(for: session).isEmpty)
		XCTAssertEqual(ids(app.postponed(for: session)), ["linear"])
		XCTAssertEqual(app.defaults.dictionary(forKey: app.laterKey) as? [String: [String]], ["p-atlas": ["linear"]])
		app.putOff([], for: session)
		await app.connect(step("linear"), for: session)
		XCTAssertTrue(app.readySteps(for: session).allSatisfy { $0.done == true })
		XCTAssertTrue(app.postponed(for: session).isEmpty)
		XCTAssertTrue(reported.isEmpty)
	}

	func testAServiceThatTakesATokenOpensItsForm() async throws {
		let app = await TestApp.make(["joined"])
		let tokens = Suggestion(title: "Tokens", url: "https://token.example/mcp", name: "tokens")
		try await app.suggest([tokens], in: app.projects.first { $0.id == "p-atlas" }!)
		app.fresh("p-atlas", carry: false)
		await app.mcp.ensure("p-atlas")
		let step = try XCTUnwrap(app.readySteps(for: app.current).last)
		await app.connect(step, for: app.current)
		XCTAssertEqual(app.sheet, .connections("p-atlas", token: tokens))
		try await app.mcp.save(title: "Tokens", url: tokens.url, headers: ["Authorization": "Bearer x"], tools: nil, project: "p-atlas")
		XCTAssertEqual(app.readySteps(for: app.current).last?.done, true)
	}

	func testAPrivateRepositoryWaitsForGithub() async throws {
		let app = await TestApp.make(["joined", "no-github"])
		app.fresh("p-atlas", carry: false)
		await app.mcp.ensure("p-atlas")
		let session = app.current!
		session.draft = "Fix the login page"
		answer = false
		await session.send()
		XCTAssertEqual(asked.count, 1)
		XCTAssertNil(session.id)
		XCTAssertEqual(session.draft, "Fix the login page")
		answer = true
		await session.send()
		XCTAssertNotNil(session.id, "Once connected, the message goes.")
		XCTAssertEqual(app.servers.first { $0.name == "github" }?.oauth.signedIn, true)
	}

	func testAProjectCanGoWithoutThePersonsGithub() async throws {
		let app = await TestApp.make()
		try await app.mcp.load("p-harness")
		let github = { app.mcp.byProject["p-harness"]?.first { $0.name == "github" } }
		XCTAssertEqual(github()?.oauth.signedIn, true)
		try await app.mcp.useGithub(false, in: "p-harness")
		XCTAssertEqual(github()?.oauth.signedIn, false)
		XCTAssertEqual(github()?.account, .connected)
		XCTAssertEqual(app.servers.first { $0.name == "github" }?.oauth.signedIn, true)
	}

	func testOnlyWhatIsSafeToShareIsNamedForEveryone() async throws {
		let app = await TestApp.make()
		let project = try XCTUnwrap(app.projects.first { $0.id == "p-harness" })
		try await app.mcp.save(title: "Open", url: "https://open.example/mcp", headers: [:], tools: nil, project: "p-harness")
		try await app.mcp.save(title: "Keyed", url: "https://keyed.example/mcp?key=1", headers: [:], tools: nil, project: "p-harness")
		let servers = app.mcp.servers(for: "p-harness")
		XCTAssertEqual(servers.filter { app.canDeclare($0, in: project) }.map(\.name), ["slack", "open"])
		try await app.declare(servers.filter { $0.name == "slack" }, in: project)
		XCTAssertEqual(app.projects.first { $0.id == "p-harness" }?.suggested.map(\.name), ["slack"])
		XCTAssertEqual(app.offered(for: nil).map(\.name), ["slack"])
	}
}
