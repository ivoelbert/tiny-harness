import XCTest

@MainActor
final class SecretTests: XCTestCase {
	nonisolated func testNamesAndSingleLineByteLimit() {
		XCTAssertTrue(ProjectSecret.validName("_A1"))
		XCTAssertTrue(ProjectSecret.validName(String(repeating: "A", count: 64)))
		for name in ["", "A\n", "A-b", "a", "1KEY", "Å", String(repeating: "A", count: 65)] {
			XCTAssertFalse(ProjectSecret.validName(name))
		}
		let limit = String(repeating: "é", count: 2048)
		XCTAssertTrue(ProjectSecret.validValue(limit))
		for value in ["", "  ", "a\nb", "a\rb", "a\0b", limit + "a"] { XCTAssertFalse(ProjectSecret.validValue(value)) }
	}

	func testProjectChangesRequireTheListedVersionAndConfirmationToDelete() async throws {
		let app = await TestApp.make()
		let project = "p-site"
		let added = ProjectSecret(name: "SITE_TOKEN", version: nil)
		try await app.changeSecret(added, in: project, action: .save, value: UUID().uuidString)
		let response = try await app.api.object("GET", "/projects/\(project)/secrets")
		let row = try XCTUnwrap((response["secrets"] as? [[String: Any]])?.first)
		XCTAssertEqual(Set(row.keys), ["name", "version"])
		let first = try await app.secrets(in: project)
		let stored = try XCTUnwrap(first.first)
		XCTAssertEqual(stored.name, added.name)
		XCTAssertNotNil(stored.version)
		try await app.changeSecret(stored, in: project, action: .save, value: UUID().uuidString)
		let next = try await app.secrets(in: project)
		let replacement = try XCTUnwrap(next.first)
		XCTAssertNotEqual(stored.version, replacement.version)
		for stale in [added, stored] {
			do {
				try await app.changeSecret(stale, in: project, action: .save, value: UUID().uuidString)
				XCTFail("A stale version should never overwrite a secret.")
			} catch is APIError {}
		}

		let confirm = Platform.confirm
		defer { Platform.confirm = confirm }
		Platform.confirm = { question in
			XCTAssertTrue(question.title.contains("SITE_TOKEN"))
			XCTAssertTrue(question.title.contains("Website"))
			return false
		}
		try await app.changeSecret(replacement, in: project, action: .delete)
		let kept = try await app.secrets(in: project)
		XCTAssertEqual(kept, next)
		Platform.confirm = { _ in true }
		try await app.changeSecret(replacement, in: project, action: .delete)
		let remaining = try await app.secrets(in: project)
		XCTAssertTrue(remaining.isEmpty)
	}

	func testCardAnswersReplayInPlaceWithoutSendingMessages() async throws {
		let app = await TestApp.make(["secret-request"])
		app.open("s-secrets")
		let session = app.current!
		await TestApp.wait("the requests") { session.ready }
		let requests = session.items.compactMap(\.secret)
		let removal = try XCTUnwrap(requests.first(where: \.remove))
		let addition = try XCTUnwrap(requests.first { !$0.remove && !$0.ephemeral })
		let temporary = try XCTUnwrap(requests.first(where: \.ephemeral))
		let count = session.items.count
		session.draft = "Check again"
		try await session.answer(addition, action: .save, value: UUID().uuidString)
		do {
			try await session.answer(temporary, action: .save, value: UUID().uuidString)
			XCTFail("A temporary request cannot save a project secret.")
		} catch is APIError {}
		try await session.answer(temporary, action: .ephemeral, value: UUID().uuidString)
		try await session.answer(removal, action: .dismiss)
		XCTAssertEqual(session.draft, "Check again")
		XCTAssertEqual(session.items.count, count)
		XCTAssertEqual(session.items.compactMap { $0.secret?.answer }, [.dismiss, .save, .ephemeral])
		let listed = try await app.secrets(in: addition.projectId)
		XCTAssertTrue(listed.contains(removal.secret))
		XCTAssertTrue(listed.contains { $0.name == addition.secret.name })
		XCTAssertFalse(listed.contains { $0.name == temporary.secret.name })

		let replay = SessionModel(id: session.id, projectId: session.projectId, model: session.model, effort: session.effort, app: app)
		replay.follow()
		defer { replay.unfollow() }
		await TestApp.wait("the answers") { replay.ready }
		XCTAssertEqual(replay.items.compactMap(\.secret), session.items.compactMap(\.secret))
		XCTAssertEqual(replay.items.count, count)
	}

	func testStaleDeletionRequestDoesNotDeleteAReplacementAndCanStillBeDismissed() async throws {
		let app = await TestApp.make(["secret-request"])
		app.open("s-secrets")
		let session = app.current!
		await TestApp.wait("the requests") { session.ready }
		let removal = try XCTUnwrap(session.items.compactMap(\.secret).first(where: \.remove))
		try await app.changeSecret(removal.secret, in: removal.projectId, action: .save, value: UUID().uuidString)
		let confirm = Platform.confirm
		defer { Platform.confirm = confirm }
		Platform.confirm = { _ in true }
		do {
			try await session.answer(removal, action: .delete)
			XCTFail("A replacement must invalidate a pending deletion.")
		} catch is APIError {}
		XCTAssertTrue(session.items.compactMap(\.secret).contains(removal))
		try await session.answer(removal, action: .dismiss)
		let listed = try await app.secrets(in: removal.projectId)
		XCTAssertTrue(listed.contains { $0.name == removal.secret.name && $0.version != removal.secret.version })
	}
}
