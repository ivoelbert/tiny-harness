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

		let replyTo = Mentions.answering(.init(from: "ivo", to: ["me", "ana"]), me: "me", crowd)
		XCTAssertEqual(replyTo.map(\.id), ["ivo", "ana"])
		for (text, replies, chosen, expected) in [
			("Fix it", false, nil, "tiny"), ("@Ana look", false, nil, "ana"), ("@Tiny fix it, @Ana review", false, nil, "ana,tiny"), ("Looks good", true, nil, "ivo,ana"),
			("@Bo what do you think?", true, nil, "bo"), ("@Tiny go ahead", true, nil, "tiny"), ("Go", true, .tiny, "tiny"), ("Go", true, .both, "ivo,ana,tiny"), ("Go", false, .people, "tiny"),
		] as [(String, Bool, Route.Choice?, String)] {
			let route = Mentions.route(text, crowd, replyTo: replies ? replyTo : [], chosen: chosen)
			XCTAssertEqual((route.to.map(\.id) + (route.tiny ? ["tiny"] : [])).joined(separator: ","), expected, text)
		}

		func at(_ text: String) -> String? { Mentions.mention(in: text, before: (text as NSString).length).map { "\($0.start) \($0.query)" } }
		XCTAssertEqual(at("Hey @an"), "4 an")
		XCTAssertEqual(at("🙂 @"), "3 ")
		XCTAssertEqual(at("@Ana Ru"), "0 Ana Ru")
		for text in ["me@an", "@an/", "`@an", "@Ana, look", "no"] { XCTAssertNil(at(text), text) }
		XCTAssertEqual(Mentions.suggested("ru", crowd).map(\.id), ["ana"])
		XCTAssertEqual(Mentions.words(to: [("me", "Max")], me: "me", tiny: true), "To you and Tiny")
		XCTAssertEqual(Mentions.list(["Ivo", "Ana", "Bo", "Jo"], and: "Tiny"), "Ivo, Ana, 2 more and Tiny")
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
		XCTAssertEqual(session.route.choice, .people)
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
		XCTAssertEqual(sent.chat?.canAsk, true)
		XCTAssertEqual(session.route.choice, .tiny, "One's own message is nobody to answer.")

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

	func testAMentionNotifiesAndItsReaderAnswersThePerson() async throws {
		let (app, demo) = await TestApp.pair(["team"])
		var posted: [String] = []
		app.post = { posted.append("\($0): \($2)") }
		Platform.isActive = { false }
		await app.setMuted("s-max", true)
		await demo.mention()
		await app.refresh()
		let row = { app.sessions.first { $0.id == "s-max" }! }
		XCTAssertEqual(posted, ["s-max: Max Weber mentioned you."], "It gets through a mute.")
		XCTAssertEqual(row().work, .unread)
		await app.refresh()
		XCTAssertEqual(posted.count, 1)
		await demo.mention("@Ada are you there?")
		await app.refresh()
		XCTAssertEqual(posted.count, 2, "Each mention is news, also while the last is unread.")

		Platform.isActive = { true }
		app.open("s-max")
		await TestApp.wait("history") { app.current.ready && row().mention == nil }
		let session = app.current!
		XCTAssertEqual(session.items.last?.meta, "Max Weber · To you")
		XCTAssertEqual(session.route, Route(audience: [Addressee(id: "u-max", name: "Max Weber", handle: "Max")], choice: .people))
		session.draft = "Every night is fine"
		await session.send()
		XCTAssertFalse(session.running)
		XCTAssertEqual(session.items.last?.meta, "To Max Weber")
		XCTAssertEqual(session.route.audience, [])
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
