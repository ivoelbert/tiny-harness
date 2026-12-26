import XCTest

@MainActor
final class ToolTests: XCTestCase {
	private func opened(_ state: Set<String> = ["tools"]) async throws -> (AppModel, SessionModel) {
		let app = await TestApp.make(state)
		app.open("s-tools")
		let session = app.current!
		await TestApp.wait("the proposals") { session.ready }
		return (app, session)
	}
	private func proposal(_ name: String, in session: SessionModel) throws -> ToolProposal {
		try XCTUnwrap(session.items.compactMap(\.tool).first { $0.name == name })
	}
	private func names(_ app: AppModel) -> [String] { app.projects.first { $0.id == "p-harness" }!.tools.map(\.label) }

	func testAnswersChangeTheProjectOnceAndAReplayDoesNotBringARemovedToolBack() async throws {
		let (app, session) = try await opened()
		XCTAssertEqual(names(app), ["Postgres 17", "Protobuf compiler 31.1"])
		await session.answer(try proposal("Bun", in: session), .dismiss)
		await session.answer(try proposal("Postgres", in: session), .add)
		XCTAssertEqual(session.toolStatus(for: try proposal("Bun", in: session)), .dismissed)
		XCTAssertEqual(session.toolStatus(for: try proposal("Postgres", in: session)), .added)
		XCTAssertEqual(names(app), ["Postgres 18", "Protobuf compiler 31.1"])

		let confirm = Platform.confirm
		defer { Platform.confirm = confirm }
		let project = try XCTUnwrap(app.projects.first { $0.id == "p-harness" })
		let listed = try await app.tools(in: project.id)
		let postgres = try XCTUnwrap(listed.first { $0.name == "Postgres" })
		XCTAssertEqual(postgres.status, .preparing)
		Platform.confirm = { _ in false }
		let kept = try await app.removeTool(postgres, from: project)
		XCTAssertNil(kept)
		Platform.confirm = { _ in true }
		let left = try await app.removeTool(postgres, from: project)
		XCTAssertEqual(left?.map(\.name), ["Protobuf compiler"])

		let replay = SessionModel(id: session.id, projectId: session.projectId, model: session.model, effort: session.effort, app: app)
		replay.follow()
		defer { replay.unfollow() }
		await TestApp.wait("the answers") { replay.ready }
		XCTAssertEqual(replay.items.compactMap(\.tool), session.items.compactMap(\.tool))
		XCTAssertEqual(names(app), ["Protobuf compiler 31.1"])
	}

	func testOnlyAnAdminOfTheProjectInUseCanAnswer() async throws {
		let (app, session) = try await opened(["tools", "team", "developer"])
		let info = try proposal("Bun", in: session)
		XCTAssertEqual(session.toolStatus(for: info), .needsAdmin)
		await session.answer(info, .add)
		XCTAssertNil(try proposal("Bun", in: session).answer)
		await app.move("s-tools", to: "p-notes")
		XCTAssertEqual(session.toolStatus(for: info), .unavailable("No longer available"))
	}

	func testARefusedAnswerSaysWhyAndEndsTheWait() async throws {
		let (app, session) = try await opened()
		let info = try proposal("Bun", in: session)
		// Answered on another device whose event has not arrived here.
		_ = try await app.api.object("POST", "/sessions/s-tools/tool", ["request": info.request, "action": "dismiss"])
		let index = try XCTUnwrap(session.items.firstIndex { $0.tool?.request == info.request })
		await TestApp.wait("the stream") { session.items[index].tool?.answer == .dismiss }
		session.items[index].tool = info
		await session.answer(info, .add)
		XCTAssertEqual(session.toolStatus(for: try proposal("Bun", in: session)), .unavailable("This proposal is no longer waiting."))
	}

	func testAnUnknownStateStillLists() throws {
		let json = #"{"id":"a","name":"Bun","version":"1.5.0","script":"true","check":"bun --version","state":"queued"}"#
		let tool = try JSONDecoder().decode(ProjectTool.self, from: Data(json.utf8))
		XCTAssertNil(tool.status)
		XCTAssertEqual(tool.label, "Bun 1.5.0")
	}
}
