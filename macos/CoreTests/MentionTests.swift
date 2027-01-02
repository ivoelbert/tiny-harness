import XCTest

// Messages that name people, on the demo's "team": Max is in the person's harness project.
@MainActor
final class MentionTests: XCTestCase {
	private var reported: [String] = []
	private var asked: [Question] = []
	private var agree = true

	override func setUp() async throws {
		Platform.report = { [weak self] in self?.reported.append($0) }
		Platform.confirm = { [weak self] in
			self?.asked.append($0)
			return self?.agree ?? false
		}
	}

	override func tearDown() async throws { Platform.isActive = { true } }

	private func person(_ id: String, _ name: String) -> Person { Person(id: id, name: name) }
	private func people(_ members: [Person]) throws -> [Addressee] {
		var project = try JSONDecoder().decode(Project.self, from: Data(#"{"id": "p", "name": "P"}"#.utf8))
		project.members = members
		return Mentions.people(in: project, me: "me")
	}

	// The same cases as test/mentions.test.ts.
	func testATextNamesPeopleAndNothingElse() throws {
		let crowd = try people([person("ivo", "Ivo Elbert"), person("ana", "Ana Ruiz"), person("bo", "Bo"), person("me", "Max")])
		XCTAssertEqual(crowd.map(\.handle), ["Ivo", "Ana", "Bo"])
		for (text, expected) in [
			("@Ana look", "ana"), ("hey @ana, and @BO.", "ana,bo"), ("(@Ana Ruiz)", "ana"), ("@Ana’s fix", "ana"), ("@tiny fix it, @Ana review", "ana,tiny"),
			("Ana look", ""), ("@Anabel", ""), ("me@ana.com", ""), ("npm i @ana/ui", ""), ("@ana.dev", ""), ("`@Ana`", ""), ("```\n@Ana\n```", ""), ("```\n@Ana", ""), ("@Max", ""),
		] {
			let found = Mentions.named(in: text, crowd)
			XCTAssertEqual((found.people.map(\.id) + (found.tiny ? ["tiny"] : [])).joined(separator: ","), expected, text)
		}
		let twins = try people([person("1", "Ana Ruiz"), person("2", "Ana Gil"), person("3", "Tiny Tim"), person("4", "a+b (x)")])
		XCTAssertEqual(twins.map(\.handle), ["Ana Ruiz", "Ana Gil", "Tiny Tim", "a+b"])
		XCTAssertEqual(Mentions.named(in: "@Ana or @Ana Gil", twins).people.map(\.id), ["2"])
		XCTAssertFalse(Mentions.named(in: "@Tiny Tim", twins).tiny)

		for (text, expected) in [("Fix it", "tiny"), ("@Ana look", "ana"), ("@Tiny fix it, @Ana review", "ana,tiny"), ("@Tiny go ahead", "tiny")] {
			let route = Mentions.route(text, crowd)
			XCTAssertEqual((route.to.map(\.id) + (route.tiny ? ["tiny"] : [])).joined(separator: ","), expected, text)
		}

		let sent = "🙂 `@Ana` @ana, @Ana Ruiz and @Tiny, not @Bo or @ana/ui"
		XCTAssertEqual(Mentions.all(in: sent, Mentions.recipients([("ana", "Ana Ruiz")])).map { (sent as NSString).substring(with: $0.range) }, ["@ana", "@Ana Ruiz", "@Tiny"])

		func at(_ text: String) -> String? { Mentions.mention(in: text, before: (text as NSString).length).map { "\($0.start) \($0.query)" } }
		XCTAssertEqual(at("Hey @an"), "4 an")
		XCTAssertEqual(at("🙂 @"), "3 ")
		XCTAssertEqual(at("@Ana Ru"), "0 Ana Ru")
		XCTAssertEqual(at("cc @cy.lee@ex"), "3 cy.lee@ex")
		for text in ["me@an", "@an/", "`@an", "@Ana, look", "no"] { XCTAssertNil(at(text), text) }
		XCTAssertEqual(Mentions.suggested("ru", crowd).map(\.id), ["ana"])
		XCTAssertEqual(Mentions.words(to: [("me", "Max")], me: "me", tiny: true), "To you and Tiny")
		XCTAssertEqual(Mentions.list(["Ivo", "Ana", "Bo", "Jo"], and: "Tiny"), "Ivo, Ana, 2 more and Tiny")
	}

	func testSomeoneInvitedIsNamedByTheirAddressUntilTheyJoin() throws {
		var project = try JSONDecoder().decode(Project.self, from: Data(#"{"id": "p", "name": "P", "invites": [{"id": "i1", "email": "cy.lee@example.org"}, {"id": "i2", "email": "ana@example.org"}, {"id": "i3", "email": "tiny@example.org"}]}"#.utf8))
		XCTAssertEqual(Mentions.people(in: project, me: "me").map(\.id), ["i1", "i2", "i3"], "Also before anyone else is in the project.")
		project.members = [person("ana", "Ana Ruiz"), person("me", "Max")]
		let crowd = Mentions.people(in: project, me: "me")
		XCTAssertEqual(crowd.map(\.handle), ["Ana", "cy.lee", "ana@example.org", "tiny@example.org"])
		for (text, expected) in [
			("@cy.lee look", "i1"), ("ask @cy.lee.", "i1"), ("@cy.lee@example.org look", "i1"), ("@ana look", "ana"), ("@ana@example.org look", "i2"), ("@ana@other.org look", ""), ("@cy look", ""), ("cy.lee@example.org", ""),
		] { XCTAssertEqual(Mentions.route(text, crowd).to.map(\.id).joined(separator: ","), expected, text) }
		XCTAssertEqual(Mentions.suggested("cy.l", crowd).map(\.id), ["i1"])

		let sent = [(id: "i1", name: "cy.lee@example.org")]
		XCTAssertEqual(Mentions.all(in: "@cy.lee look", Mentions.recipients(sent)).count, 1)
		XCTAssertEqual(Mentions.words(to: Mentions.joined(sent, in: project), me: "me", tiny: false), "To cy.lee@example.org")
		project.members.append(Person(id: "cy", name: "Cy Lee", invite: "i1"))
		XCTAssertEqual(Mentions.words(to: Mentions.joined(sent, in: project), me: "me", tiny: false), "To Cy Lee")
		XCTAssertEqual(Mentions.words(to: Mentions.joined(sent, in: project), me: "cy", tiny: false), "To you")
		XCTAssertNil(Mentions.recipients(sent)[0].now, "Until they join, their address is all there is.")
		XCTAssertEqual(Mentions.all(in: "Hello @cy.lee !", Mentions.recipients(sent, in: project)).map(\.person.now), ["Cy"])
		project.members.append(person("cy2", "Cy Gil"))
		XCTAssertEqual(Mentions.recipients(sent, in: project)[0].now, "Cy Lee", "As the project names them.")
	}

	func testAMessageFromBeforeSomeoneJoinedShowsTheirName() async throws {
		let app = await TestApp.make(["team", "answered"])
		app.open("s-changelog")
		await TestApp.wait("history") { app.current.ready }
		let sent = try XCTUnwrap(app.current.items.last)
		XCTAssertEqual(sent.meta, "To Max Weber")
		XCTAssertEqual(sent.to.map(\.now), ["Max"])
		XCTAssertTrue(sent.text.hasPrefix("Hello @m.weber!"), "What was typed is kept.")
	}

	func testAMessageCanGoToSomeoneInvitedToAProjectOfOne() async throws {
		let app = await TestApp.make(["team"])
		_ = try await app.invite("cy.lee@example.com", to: "p-notes")
		app.open(nil, projectId: "p-notes")
		let session = app.current!
		session.draft = "@cy.lee welcome, start here"
		await session.send()
		XCTAssertTrue(asked.last?.message.contains("so cy.lee can open it once they join?") ?? false)
		XCTAssertTrue(app.sessions.first { $0.id == session.id }?.shared ?? false)
		XCTAssertTrue(app.projects.first { $0.id == "p-notes" }?.takesShares ?? false, "Sharing can be taken back.")
		XCTAssertEqual(session.items.last { $0.kind == .user }?.meta, "To cy.lee@example.com")
		XCTAssertFalse(session.running)
		XCTAssertTrue(reported.isEmpty)
	}

	func testThePickerTypesANameAndStaysClosedOnceDeclined() throws {
		let crowd = try people([person("ana", "Ana Ruiz"), person("bo", "Bo")])
		let picker = MentionPicker()
		var typed: [String] = []
		picker.type = { typed.append("\($0.location) \($0.length) \($1)") }
		picker.update("Hey @", caret: 5, crowd)
		XCTAssertEqual(picker.found.map(\.name), ["Ana Ruiz", "Bo", "Tiny"])
		picker.move(-1)
		XCTAssertEqual(picker.index, 2)
		picker.update("Hey @b", caret: 6, crowd)
		picker.choose()
		XCTAssertEqual(typed, ["4 2 @Bo "])
		XCTAssertTrue(picker.found.isEmpty)
		picker.update("@a", caret: 2, crowd)
		picker.decline()
		picker.update("@an", caret: 3, crowd)
		XCTAssertTrue(picker.found.isEmpty)
		picker.update("@an @", caret: 5, crowd)
		XCTAssertFalse(picker.found.isEmpty)
	}

	func testNamingSomeoneInAPrivateSessionSharesItAndLeavesTheAgentAlone() async throws {
		let app = await TestApp.make(["team"])
		app.open("s-flaky")
		await TestApp.wait("history") { app.current.ready }
		let session = app.current!, row = { app.sessions.first { $0.id == "s-flaky" }! }
		session.draft = "@Max does this look right?"
		XCTAssertFalse(session.route.tiny)
		agree = false
		await session.send()
		XCTAssertEqual(asked.last?.confirm, "Share and Send")
		XCTAssertEqual(session.draft, "@Max does this look right?")
		XCTAssertFalse(row().shared)
		agree = true
		await session.send()
		XCTAssertTrue(row().shared)
		XCTAssertFalse(session.running)
		let sent = try XCTUnwrap(session.items.last)
		XCTAssertEqual(sent.meta, "To Max Weber")
		XCTAssertFalse(sent.theirs)
		XCTAssertEqual(sent.chat?.canAsk, true)

		// Asking the agent about it adds no second message.
		let count = session.items.filter { $0.kind == .user }.count
		await session.ask(sent)
		await TestApp.wait("the turn") { !session.running && session.items.last?.kind == .end }
		XCTAssertEqual(session.items.filter { $0.kind == .user }.count, count)
		let after = try XCTUnwrap(session.items.last { $0.kind == .user })
		XCTAssertEqual([after.meta, String(after.chat?.canAsk == true)], ["To Max Weber and Tiny", "false"])

		session.draft = "@Tiny run it again, @Max please watch"
		await session.send()
		XCTAssertEqual(asked.count, 2, "A shared session asks nothing.")
		XCTAssertTrue(session.items.last { $0.kind == .user }?.meta.hasPrefix("To Max Weber and Tiny") ?? false)
		await TestApp.wait("the turn") { !session.running }
		XCTAssertTrue(reported.isEmpty)
	}

	func testTinyNamesSomeoneAndOffersToShareAPrivateSession() async throws {
		let app = await TestApp.make(["team"])
		app.open("s-flaky")
		await TestApp.wait("history") { app.current.ready }
		let session = app.current!, before = session.items.last { $0.kind == .reply }?.id
		session.draft = "Run the tests and notify Max"
		await session.send()
		await TestApp.wait("the turn") { !session.running && session.items.last?.kind == .end }
		let end = try XCTUnwrap(session.items.last)
		XCTAssertEqual([end.to.map(\.handle), session.items.last { $0.kind == .reply }?.to.map(\.handle)], [["Max"], ["Max"]])
		XCTAssertEqual(session.items.first { $0.id == before }?.to, [], "Only the answer that told them.")
		XCTAssertTrue(session.isPrivate)
		agree = false
		await session.share(with: end.to)
		XCTAssertEqual(asked.last?.confirm, "Share and Notify")
		XCTAssertTrue(session.isPrivate)
		agree = true
		await session.share(with: end.to)
		XCTAssertFalse(session.isPrivate)
		XCTAssertTrue(reported.isEmpty)
	}

	func testAMentionNotifiesAndCanBeAnswered() async throws {
		let (app, demo) = await TestApp.pair(["team"])
		var posted: [String] = []
		app.post = { posted.append("\($0.session): \($0.subtitle): \($0.body)") }
		Platform.isActive = { false }
		await app.setMuted("s-max", true)
		await demo.mention()
		await app.refresh()
		let row = { app.sessions.first { $0.id == "s-max" }! }
		await TestApp.wait("the notification") { posted.count == 1 }
		XCTAssertEqual(posted, ["s-max: Max Weber mentioned you: @Ada does every night sound right, or is once a week enough?"], "It gets through a mute.")
		XCTAssertEqual(row().work, .unread)
		await app.refresh()
		XCTAssertEqual(posted.count, 1)
		await demo.mention("@Ada are you there?")
		await app.refresh()
		await TestApp.wait("the second notification") { posted.count == 2 }
		XCTAssertEqual(posted.count, 2, "Each mention is news, also while the last is unread.")

		Platform.isActive = { true }
		app.open("s-max")
		await TestApp.wait("history") { app.current.ready && row().mention == nil }
		let session = app.current!
		XCTAssertEqual(session.items.last?.meta, "Max Weber · To you")
		XCTAssertEqual(session.items.last?.theirs, true)
		session.draft = "Every night is fine"
		XCTAssertTrue(session.route.tiny, "An answer names the person, as any message to them does.")
		session.draft = "@Max every night is fine"
		await session.send()
		XCTAssertFalse(session.running)
		XCTAssertEqual(session.items.last?.meta, "To Max Weber")
	}

	func testANewSessionCanStartWithAMessageToSomeone() async throws {
		let app = await TestApp.make(["team", "no-claude"])
		app.open(nil, projectId: "p-harness")
		let session = app.current!
		session.draft = "@Max shall we move the docs?"
		await session.send()
		let row = try XCTUnwrap(app.sessions.first { $0.id == session.id })
		XCTAssertTrue(row.shared)
		XCTAssertFalse(row.running || session.running)
		XCTAssertNil(app.sheet, "It needs no plan.")
		XCTAssertFalse(session.welcoming)
	}
}
