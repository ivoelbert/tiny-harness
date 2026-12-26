import XCTest

// Projects with other people in them, on the demo's "team": Max is in the person's harness project, and Jin's
// Website has the person in it.
@MainActor
final class SharingTests: XCTestCase {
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

	private func project(_ app: AppModel, _ id: String) throws -> Project { try XCTUnwrap(app.projects.first { $0.id == id }) }

	func testACoworkersSessionIsListedAndRunsOnTheirPlan() async throws {
		let app = await TestApp.make(["team", "no-claude", "gemini"])
		let row = try XCTUnwrap(app.sessions.first { $0.id == "s-max" })
		XCTAssertEqual(row.owner?.name, "Max Weber")
		let group = try XCTUnwrap(app.listing.groups.first { $0.id == "p-harness" })
		XCTAssertTrue(group.families.contains { $0.id == "s-max" })
		XCTAssertTrue(app.find("weber").sessions.contains { $0.id == "s-max" })

		app.open("s-max")
		await TestApp.wait("history") { app.current.ready }
		let session = app.current!
		XCTAssertEqual(session.host?.name, "Max Weber")
		XCTAssertFalse(session.connected, "The person has no Claude plan, and needs none here.")
		XCTAssertLessThanOrEqual(session.models.count, 1, "Only the owner chooses the model.")
		let messages = session.items.filter { $0.kind == .user }
		XCTAssertEqual(messages.first?.meta.hasPrefix("Max Weber"), true)
		XCTAssertFalse(messages.last?.meta.contains("Ada") ?? true, "One's own message needs no name.")

		session.draft = "And on the oldest Node?"
		await session.send()
		await TestApp.wait("the turn") { !session.running }
		XCTAssertEqual(session.items.filter { $0.kind == .user }.count, 3)
		XCTAssertNil(app.sheet, "Nobody asks a guest to connect a plan.")
		XCTAssertTrue(reported.isEmpty)
	}

	func testAForkOfACoworkersSessionIsThePersonsOwn() async throws {
		let app = await TestApp.make(["team", "gemini"])
		app.open("s-max")
		await TestApp.wait("history") { app.current.ready }
		let turn = try XCTUnwrap(app.current.items.compactMap(\.forkTurn).last)
		await app.current.fork(turn)
		let copy = try XCTUnwrap(app.sessions.first { $0.id == app.shown })
		XCTAssertNotEqual(copy.id, "s-max")
		XCTAssertNil(copy.owner)
		XCTAssertFalse(copy.shared)
		XCTAssertEqual(copy.model, "opus")
	}

	func testSharingASessionLastsUntilItMoves() async throws {
		let app = await TestApp.make(["team"])
		let shared = { app.sessions.first { $0.id == "s-flaky" }?.shared }
		XCTAssertEqual(shared(), false, "Sessions are private until their owner shares them.")
		await app.setShared("s-flaky", true)
		await app.refresh()
		XCTAssertEqual(shared(), true)
		await app.move("s-flaky", to: "p-notes")
		XCTAssertEqual(shared(), false)
		await app.refresh()
		XCTAssertEqual(shared(), false)
	}

	func testARefusedShareGoesBack() async throws {
		let app = await TestApp.make(["team"])
		// The Worker refuses it, because the session is Max's.
		await app.setShared("s-max", false)
		XCTAssertEqual(app.sessions.first { $0.id == "s-max" }?.shared, true)
		XCTAssertEqual(reported.count, 1)
	}

	func testAdminsConfigureAProjectAndDevelopersOnlyWorkInIt() async throws {
		let app = await TestApp.make(["team", "developer"])
		let harness = try project(app, "p-harness")
		XCTAssertFalse(app.manages(harness))
		XCTAssertTrue(app.manages(try project(app, "p-notes")), "The owner of a project always manages it.")
		func refused(_ work: () async throws -> Void) async {
			do { try await work(); XCTFail("A developer changed the project.") } catch {}
		}
		await refused { _ = try await app.saveProject(harness, harness.fields.merging(["name": "Mine"]) { $1 }) }
		await refused { try await app.changeSecret(ProjectSecret(name: "TOKEN", version: nil), in: "p-harness", action: .save, value: "x") }
		await refused { _ = try await app.invite("new@example.com", to: "p-harness") }
		await refused { try await app.setRole(.admin, of: harness.members[0], in: "p-harness") }
		try await app.mcp.load("p-harness")
		XCTAssertFalse(app.mcp.servers(for: "p-harness").contains { app.canDeclare($0, in: harness) })
		// The default model is each person's own.
		try await app.chooseModel("sonnet", in: harness)
		XCTAssertEqual(try project(app, "p-harness").defaultModel, "sonnet")
		try await app.chooseModel(nil, in: project(app, "p-harness"))
		XCTAssertNil(try project(app, "p-harness").defaultModel)
		XCTAssertEqual(try project(app, "p-harness").name, harness.name)
	}

	func testAnAdminChoosesWhatOthersCanDo() async throws {
		let app = await TestApp.make(["team"])
		let max = try project(app, "p-harness").members[0]
		XCTAssertEqual(max.role, .developer)
		try await app.setRole(.admin, of: max, in: "p-harness")
		XCTAssertEqual(try project(app, "p-harness").members[0].role, .admin)
		await app.refresh()
		XCTAssertEqual(try project(app, "p-harness").members[0].role, .admin)
		let asDefault = try await app.invite("one@example.com", to: "p-harness")
		let asAdmin = try await app.invite("two@example.com", as: .admin, to: "p-harness")
		XCTAssertEqual([asDefault?.role, asAdmin?.role], [.developer, .admin])
		let again = try await app.invite("one@example.com", as: .admin, to: "p-harness")
		XCTAssertEqual(again?.id, asDefault?.id, "Inviting someone again keeps their link.")
		XCTAssertEqual(again?.role, .admin)
		// A refused change goes back.
		let stranger = try project(app, "p-site").members[0]
		do { try await app.setRole(.admin, of: stranger, in: "p-site"); XCTFail("A developer changed a role.") } catch {}
		XCTAssertEqual(try project(app, "p-site").members[0].role, .developer)
	}

	func testPeopleAreInvitedAndRemovedByTheOwner() async throws {
		let app = await TestApp.make(["team"])
		XCTAssertFalse(try project(app, "p-notes").isTeam)
		let sent = try await app.invite(" Jin@example.com ", to: "p-notes")
		let invite = try XCTUnwrap(sent)
		XCTAssertEqual(invite.email, "jin@example.com")
		XCTAssertTrue(app.invitationLink(invite).hasSuffix("/join/\(invite.id)"))
		XCTAssertFalse(try project(app, "p-notes").isTeam, "Nobody is in a project before they answer.")
		try await app.suggest([], in: project(app, "p-notes"))
		XCTAssertEqual(try project(app, "p-notes").invites, [invite], "Saving settings keeps who is invited.")
		try await app.takeBack(invite, from: "p-notes")
		await app.refresh()
		XCTAssertTrue(try project(app, "p-notes").invites.isEmpty)

		let harness = try project(app, "p-harness")
		app.open("s-max")
		let removed = try await app.removePerson(harness.members[0], from: harness)
		XCTAssertTrue(removed)
		XCTAssertEqual(asked.last?.title, "Remove Max Weber?")
		XCTAssertFalse(try project(app, "p-harness").isTeam)
		await app.refresh()
		XCTAssertFalse(app.sessions.contains { $0.id == "s-max" })
		XCTAssertNil(app.shown, "The window leaves a session that is no longer shared.")
	}

	func testLeavingAProjectKeepsOnesOwnSessions() async throws {
		let app = await TestApp.make(["team"])
		app.show(.project("p-site"))
		let site = try project(app, "p-site")
		let left = try await app.removePerson(site.members[0], from: site)
		XCTAssertTrue(left)
		XCTAssertEqual(asked.last?.confirm, "Leave Project")
		XCTAssertFalse(app.projects.contains { $0.id == "p-site" })
		XCTAssertEqual(app.place, .projects)
		let kept = try XCTUnwrap(app.sessions.first { $0.id == "s-pricing" })
		XCTAssertNil(kept.projectId)
	}

	func testSuggestionsAreForEveryoneAndConnectionsAreNot() async throws {
		let app = await TestApp.make(["team"])
		let harness = try project(app, "p-harness")
		XCTAssertEqual(harness.suggested.map(\.name), ["posthog", "linear"])
		try await app.suggest(harness.suggested.filter { $0.name != "linear" }, in: harness)
		XCTAssertEqual(try project(app, "p-harness").suggested.map(\.title), ["PostHog"])
		XCTAssertEqual(try project(app, "p-harness").members.count, 1, "Saving settings keeps the people.")
		try await app.mcp.load("p-harness")
		XCTAssertFalse(app.mcp.servers(for: "p-harness").contains { $0.name == "posthog" }, "A suggestion connects nobody by itself.")
	}

	func testSchedulesArePrivateUntilShared() async throws {
		let app = await TestApp.make(["team"])
		let schedules = app.schedules!
		XCTAssertEqual(schedules.byId("sch-max")?.owner?.name, "Max Weber")
		XCTAssertNotEqual(schedules.byId("sch-deps")?.settings?.shared, true)
		await schedules.setShared("sch-deps", true)
		XCTAssertEqual(schedules.byId("sch-deps")?.settings?.shared, true)
		// The switch that turns it off must not make it private again.
		await schedules.setOn("sch-deps", false)
		XCTAssertEqual(schedules.byId("sch-deps")?.settings?.shared, true)
		app.showSchedules()
		await TestApp.wait("the calendar") { schedules.data[schedules.month] != nil }
		XCTAssertTrue(schedules.data[schedules.month]!.planned.keys.contains("sch-max") || schedules.data[schedules.month]!.runs.contains { $0.schedule == "sch-max" })

		var form = ScheduleForm(app: app, schedule: schedules.byId("sch-deps"))
		XCTAssertEqual(try form.body()["shared"] as? Bool, true)
		form.projectId = "p-notes"
		XCTAssertNil(form.team)
		XCTAssertEqual(try form.body()["shared"] as? Bool, false)
		form.projectId = "p-site"
		XCTAssertEqual(try form.body()["shared"] as? Bool, false, "Another project's people were never chosen.")
	}

	func testAProposedScheduleCanBeSharedAsItStarts() async throws {
		let app = await TestApp.make(["team"])
		let info = try XCTUnwrap(app.schedules.waiting.first?.info)
		XCTAssertFalse(app.schedules.shares(info))
		app.schedules.share(info, true)
		await app.schedules.answer(info, start: true)
		XCTAssertEqual(app.schedules.byId(info.schedule)?.settings?.shared, true)
	}

	func testOnlyTheOwnerAnswersWhatASharedSessionsAgentAsks() async throws {
		let app = await TestApp.make(["team"])
		app.open("s-max")
		await TestApp.wait("history") { app.current.ready }
		XCTAssertTrue(app.current.items.contains { $0.kind == .proposal })
		XCTAssertFalse(app.schedules.fresh.contains("pr-shuffle"))
		let event: [String: Any] = ["type": "harness.connection", "request": "c1", "kind": "mcp", "name": "posthog", "title": "PostHog", "projectId": "p-harness", "projectName": "harness"]
		app.current.apply(event)
		let card = try XCTUnwrap(app.current.items.last?.connection)
		XCTAssertFalse(app.current.canAnswer(card))
	}
}
