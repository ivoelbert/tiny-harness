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

	func testGuestsCannotReadOrChangeSpending() async throws {
		let app = await TestApp.make(["guest"])
		XCTAssertEqual(app.me?.billing, false)
		do {
			let _: Bill = try await app.api.get("/billing/cloudflare")
			XCTFail("A guest read spending.")
		} catch let error as APIError {
			XCTAssertEqual(error.status, 404)
		}
		do {
			_ = try await app.api.setSpendingLimit(0)
			XCTFail("A guest changed the shared limit.")
		} catch let error as APIError {
			XCTAssertEqual(error.status, 404)
		}
	}

	func testNamespaceUsageIsSeparateFromCloudflareAndOwnerOnly() async throws {
		let app = await TestApp.make(["namespace-failed"])
		let bill: Bill = try await app.api.get("/billing/cloudflare")
		XCTAssertEqual(bill.namespaceUsage, true)
		do {
			let _: NamespaceUsage = try await app.api.get("/billing/namespace")
			XCTFail("Expected a failed usage request.")
		} catch let error as APIError { XCTAssertEqual(error.status, 502) }
		let saved = try await app.api.setSpendingLimit(0)
		XCTAssertEqual(saved.total, 12.75)
		let usage: NamespaceUsage = try await app.api.get("/billing/namespace")
		XCTAssertEqual(usage.runtime, "4 h 43 min")
		XCTAssertEqual(usage.unitMinutes, 16980)
		for state in ["guest", "no-namespace"] {
			let other = await TestApp.make([state])
			do {
				let _: NamespaceUsage = try await other.api.get("/billing/namespace")
				XCTFail("Unexpected access to Namespace usage.")
			} catch let error as APIError { XCTAssertEqual(error.status, 404) }
		}
	}

	func testSharedSpendingLimit() async throws {
		let app = await TestApp.make()
		XCTAssertEqual(Bill.cents("12.43"), 1243)
		XCTAssertEqual(Bill.cents("0,01"), 1)
		XCTAssertNil(Bill.cents("1.001"))
		XCTAssertNil(Bill.cents("-1"))
		XCTAssertNil(Bill.cents(""))
		let saved = try await app.api.setSpendingLimit(0)
		XCTAssertEqual(saved.spending.limitCents, 0)
		let fetched: Bill = try await app.api.get("/billing/cloudflare")
		XCTAssertEqual(fetched.spending.limitCents, 0)
		XCTAssertEqual(fetched.total, 12.75)
		let removed = try await app.api.setSpendingLimit(nil)
		XCTAssertNil(removed.spending.limitCents)
	}

	func testPendingCloudflareReportHasNoTotal() async throws {
		let app = await TestApp.make(["billing-pending"])
		let bill: Bill = try await app.api.get("/billing/cloudflare")
		XCTAssertNil(bill.total)
		XCTAssertNil(bill.latest)
		XCTAssertEqual(bill.items.map(\.name), ["Workers plan"])
	}

	// ---- The list ----

	func testSessionsListByProjectWithThreadsUnderTheirSession() async {
		let app = await TestApp.make()
		XCTAssertEqual(app.listing.groups.map(\.id), ["p-harness", "p-site", ""])
		let harness = app.listing.groups[0].families
		XCTAssertEqual(harness.map(\.id), ["r-nightly", "s-flaky", "s-nightly", "s-changelog"])
		XCTAssertEqual(harness[1].threads.map(\.id), ["t-audit", "t-docs"])
		// s-flaky itself is idle. It is at work because its thread t-docs is.
		XCTAssertFalse(harness[1].session.running)
		XCTAssertEqual(harness[1].work(folded: true), .working)
		XCTAssertNil(harness[1].work(folded: false))
		XCTAssertNil(harness[2].work(folded: true))
	}

	func testUnreadShowsBeforeWorkInAFoldedSessionAndOpeningReadsIt() async throws {
		let app = await TestApp.make(["marks"])
		func row(_ id: String) -> SessionRow? { app.sessions.first { $0.id == id } }
		let family = try XCTUnwrap(app.listing.groups[0].families.first { $0.id == "s-flaky" })
		XCTAssertEqual(family.work(folded: true), .unread)
		XCTAssertNil(family.work(folded: false))
		app.open("t-audit")
		await TestApp.wait("the thread to be read") { row("t-audit")?.unread == false }
		await app.refresh()
		XCTAssertEqual(row("t-audit")?.unread, false)
		// A dot put back on the open session stays until it is opened again.
		await app.setUnread("t-audit", true)
		await app.refresh()
		XCTAssertEqual(row("t-audit")?.unread, true)
		app.open("s-flaky")
		app.open("t-audit")
		await TestApp.wait("the thread to be read again") { row("t-audit")?.unread == false }
	}

	func testOlderSessionsFoldAndUnreadOnesStayInReach() async throws {
		let app = await TestApp.make(["marks"])
		var harness: SessionGroup { app.listing.groups[0] }
		XCTAssertEqual(harness.older.map(\.id), ["s-old", "s-older"].sorted { a, b in harness.older.firstIndex { $0.id == a }! < harness.older.firstIndex { $0.id == b }! })
		XCTAssertFalse(app.showsOlder(harness))
		await app.setUnread("s-old", true)
		XCTAssertTrue(harness.families.contains { $0.id == "s-old" })
		// Reading it leaves the row under the pointer that chose it.
		app.open("s-old")
		await TestApp.wait("it to be read") { app.sessions.first { $0.id == "s-old" }?.unread == false }
		XCTAssertTrue(harness.families.contains { $0.id == "s-old" })
		app.open("s-older")
		XCTAssertTrue(app.showsOlder(harness))

		let (above, below) = app.unread(beyond: ["s-nightly", "s-changelog"], in: app.listing.groups)
		XCTAssertEqual(above, ["t-audit"])
		XCTAssertEqual(below, ["s-pricing", "s-warehouse"])
		app.fold("s-flaky", true)
		XCTAssertEqual(app.unread(beyond: ["s-nightly"], in: app.listing.groups).above, ["s-flaky"])
	}

	func testMutingARunMutesItsScheduleAndUnmutingBringsNothingBack() async throws {
		let app = await TestApp.make()
		func row() -> SessionRow { app.sessions.first { $0.id == "r-nightly" }! }
		await app.setUnread("r-nightly", true)
		await app.setMuted("r-nightly", true)
		XCTAssertTrue(row().mutesSchedule && row().muted && !row().unread)
		await app.refresh()
		await app.setMuted("r-nightly", false)
		await app.refresh()
		XCTAssertFalse(row().muted || row().unread)
	}

	func testWhatTurnsUnreadInTheBackgroundNotifiesOnce() async throws {
		let app = await TestApp.make()
		var posted: [String] = []
		app.post = { posted.append($0.session) }
		Platform.isActive = { false }
		defer { Platform.isActive = { true } }
		let session = await opened("s-copy", in: app)
		session.draft = "Shorter, please."
		await session.send()
		await TestApp.wait("the answer to be unread") { app.sessions.first { $0.id == "s-copy" }?.unread == true }
		await app.refresh()
		await TestApp.wait("the notification") { !posted.isEmpty }
		XCTAssertEqual(posted, ["s-copy"])
		Platform.isActive = { true }
		await app.refresh()
		await TestApp.wait("the answer to be read") { app.sessions.first { $0.id == "s-copy" }?.unread == false }
		await app.setMuted("s-copy", true)
		Platform.isActive = { false }
		session.draft = "And again."
		await session.send()
		await TestApp.wait("the turn to end") { !session.running && session.ready }
		await app.refresh()
		XCTAssertEqual(posted, ["s-copy"])
	}

	func testActivityAndRefreshKeepSessionsAndProjectsInPlace() async {
		let app = await TestApp.make()
		let before = app.listing.groups.map { $0.families.map(\.id) }
		app.touched("s-copy")
		app.runningChanged("s-copy", true)
		XCTAssertEqual(app.listing.groups.map { $0.families.map(\.id) }, before)
		app.sessions.reverse()
		XCTAssertEqual(app.listing.groups.map { $0.families.map(\.id) }, before)
		await app.refresh()
		XCTAssertEqual(app.listing.groups.map { $0.families.map(\.id) }, before)
	}

	func testAScheduledRunKeepsItsPlaceAndMarkWhenThePersonReplies() async {
		let app = await TestApp.make()
		let place = app.listing.groups.map { $0.families.map(\.id) }
		XCTAssertEqual(place.first?.first, "r-nightly")
		app.showSchedules()
		let session = await opened("r-nightly", in: app)
		session.draft = "Which package should I update first?"
		await session.send()
		let row = app.sessions.first { $0.id == session.id }
		XCTAssertEqual(row?.expires, false)
		XCTAssertEqual(row?.origin, .schedule)
		XCTAssertEqual(app.listing.groups.map { $0.families.map(\.id) }, place)
		app.goBack()
		XCTAssertTrue(app.showingSchedules)
	}

	func testAScheduledRunCanBeKeptOrArchived() async {
		let app = await TestApp.make()
		await app.keep("r-nightly")
		await app.refresh()
		XCTAssertEqual(app.sessions.first { $0.id == "r-nightly" }?.expires, false)
		await app.setArchived("r-nightly", true)
		await app.refresh()
		XCTAssertEqual(app.listing.archived.map(\.id), ["r-nightly"])
		XCTAssertTrue(reported.isEmpty)
	}

	func testADueScheduleAddsItsSessionWithoutOpeningTheCalendar() async {
		let app = await TestApp.make()
		// The Worker already has the new run. The app still knows only when it was due.
		app.sessions.removeAll { $0.run }
		app.schedules.all[0].next = Date.now.timeIntervalSince1970 * 1000 - 1
		await app.schedules.load()
		await TestApp.wait("the new run in the list") { app.listing.groups.first?.families.first?.id == "r-nightly" }
	}

	func testFoldedThreadsStillShowTheOneThatIsOpen() async {
		let app = await TestApp.make()
		app.fold("s-flaky", true)
		let family = app.listing.groups[0].families[1]
		XCTAssertTrue(app.isFolded(family))
		app.open("t-audit")
		XCTAssertFalse(app.isFolded(family))
		app.open("s-hello")
		XCTAssertTrue(app.isFolded(family))
	}

	func testFindReadsASessionsProjectNameAndIncludesRuns() async {
		let app = await TestApp.make()
		let website = app.find("website")
		XCTAssertEqual(website.projects.map(\.id), ["p-site"])
		XCTAssertEqual(Set(website.sessions.map(\.id)), ["s-pricing", "s-copy"])
		XCTAssertEqual(app.find("HELLO").sessions.map(\.id), ["s-hello"])
		XCTAssertEqual(app.find("Check dependencies for updates").sessions.map(\.id), ["r-nightly"])
		XCTAssertTrue(app.find("   ").sessions.isEmpty)
	}

	// ---- Places ----

	func testBackAndForwardWalkThePlacesTheWindowShowed() async {
		let app = await TestApp.make()
		app.open("s-hello")
		app.show(.projects)
		app.showProject("p-site")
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

	func testANewSessionStartsInTheProjectOfTheOpenSession() async {
		let app = await TestApp.make()
		app.open("s-flaky")
		XCTAssertEqual(app.projectHere, "p-harness")
		// The project's page is already a new session in it, so the next one has no project. The draft stays behind.
		app.fresh(app.projectHere, carry: false)
		XCTAssertEqual(app.projectShown?.id, "p-harness")
		app.current.draft = "Make the header smaller"
		XCTAssertNil(app.projectHere)
		app.fresh(app.projectHere, carry: false)
		XCTAssertNil(app.current.projectId)
		XCTAssertEqual(app.current.draft, "")
		app.goBack()
		XCTAssertEqual(app.projectShown?.id, "p-harness")
		XCTAssertEqual(app.current.draft, "Make the header smaller")
		// An archived project takes no new sessions.
		app.showProject("p-old")
		XCTAssertNil(app.projectHere)
		XCTAssertEqual(app.projectShown?.id, "p-old", "Its page still opens, to read and to restore it.")
		app.open("s-flaky")
		app.showSchedules()
		XCTAssertNil(app.projectHere)
	}

	func testOneTimeScheduleKeepsItsLocalDateWhenEditedAndPaused() async throws {
		let app = await TestApp.make()
		var form = ScheduleForm(app: app)
		form.name = "Review"
		form.prompt = "Review changes."
		form.kind = .once
		form.date = Times.add(Date(), days: 100)
		form.at = "09:30"
		let saved = try await app.schedules.save(nil, form.body())
		let next = Times.date(try XCTUnwrap(saved.next))
		XCTAssertTrue(Times.calendar.isDate(next, inSameDayAs: form.date))
		let edit = ScheduleForm(app: app, schedule: saved)
		XCTAssertEqual(edit.kind, .once)
		XCTAssertTrue(Times.calendar.isDate(edit.date, inSameDayAs: form.date))
		XCTAssertEqual(edit.at, "09:30")
		await app.schedules.setOn(saved.id, false)
		let paused = try XCTUnwrap(app.schedules.byId(saved.id))
		XCTAssertNil(paused.next)
		XCTAssertEqual(paused.settings?.repeat, saved.settings?.repeat)
	}

	func testSchedulesKeepTheChosenModelAndLimitNeonEffortLikeTheComposer() async throws {
		let app = await TestApp.make(["gemini", "codex"])
		app.choose(model: "gpt-6.2-sol", effort: "max")
		var form = ScheduleForm(app: app)
		form.name = "Daily digest"
		form.prompt = "Summarize new issues."
		let saved = try await app.schedules.save(nil, form.body())
		XCTAssertEqual(saved.settings?.model, "gpt-6.2-sol")
		XCTAssertEqual(saved.settings?.effort, "max")

		app.choose(model: "opus", effort: "low")
		var edit = ScheduleForm(app: app, schedule: saved)
		XCTAssertEqual(edit.model, "gpt-6.2-sol")
		edit.model = "neon"
		XCTAssertEqual(edit.effort, "xhigh")
		XCTAssertEqual(app.provider(for: edit.model)?.efforts, ["low", "medium", "high", "xhigh"])
		let updated = try await app.schedules.save(saved.id, edit.body())
		XCTAssertEqual(updated.settings?.model, "neon")
		XCTAssertEqual(updated.settings?.effort, "xhigh")
	}

	func testStartingAProposalReplacesItWithTheProposedSchedule() async throws {
		let app = await TestApp.make()
		let schedule = try XCTUnwrap(app.schedules.byId("sch-proposed"))
		let info = try XCTUnwrap(schedule.info)
		XCTAssertEqual(app.schedules.status(of: info), .waiting)
		await app.schedules.answer(info, start: true)
		XCTAssertEqual(app.schedules.status(of: info), .started)
		XCTAssertNil(app.schedules.byId(schedule.id)?.proposal)
		XCTAssertEqual(app.schedules.byId(schedule.id)?.settings, schedule.proposal?.settings)
	}

	func testAProposedDeletionAsksFirstAndTakesTheScheduleOnlyThen() async throws {
		let app = await TestApp.make(["schedule-deletion"])
		let info = try XCTUnwrap(app.schedules.byId("sch-digest")?.info)
		XCTAssertTrue(info.remove)
		let confirm = Platform.confirm
		defer { Platform.confirm = confirm }
		Platform.confirm = { _ in false }
		await app.schedules.answer(info, start: true)
		XCTAssertEqual(app.schedules.status(of: info), .waiting)
		XCTAssertNotNil(app.schedules.byId("sch-digest"))
		Platform.confirm = { _ in true }
		await app.schedules.answer(info, start: true)
		XCTAssertEqual(app.schedules.status(of: info), .started)
		XCTAssertNil(app.schedules.byId("sch-digest"))
	}

	func testDismissingAProposedDeletionKeepsTheSchedule() async throws {
		let app = await TestApp.make(["schedule-deletion"])
		app.open("s-delete")
		await TestApp.wait("history") { app.current.ready }
		let info = try XCTUnwrap(app.current.items.compactMap(\.proposal).first)
		XCTAssertTrue(info.remove)
		await app.schedules.answer(info, start: false)
		XCTAssertEqual(app.schedules.status(of: info), .dismissed)
		XCTAssertNil(app.schedules.byId("sch-digest")?.proposal)
		XCTAssertNotNil(app.schedules.byId("sch-digest")?.settings)
	}

	func testScheduleProposalsShowTheProposedModelWhenRecorded() async {
		let app = await TestApp.make(["gemini"])
		XCTAssertEqual(app.schedules.byId("sch-proposed")?.info?.meta(in: app), "Opus 5.6 · High effort")
		let session = SessionModel(id: "replay", projectId: nil, model: "opus", effort: "low", app: app)
		var event = ["type": "harness.schedule", "schedule": "daily", "proposal": "first"]
		session.apply(event)
		XCTAssertEqual(session.items.last?.proposal?.meta(in: app), "")
		event["model"] = "neon"
		session.apply(event)
		XCTAssertEqual(session.items.last?.proposal?.meta(in: app), "Gemini 4 Neon")
		event["effort"] = "xhigh"
		session.apply(event)
		XCTAssertEqual(session.items.last?.proposal?.meta(in: app), "Gemini 4 Neon · Extra high effort")
	}

	// ---- A turn ----

	private func opened(_ id: String, in app: AppModel) async -> SessionModel {
		app.open(id)
		let session = app.current!
		await TestApp.wait("the session's history") { session.ready }
		return session
	}

	func testForkKeepsOnlyTheChosenHistoryAndOpensAnIdleSessionInTheSameProject() async {
		let app = await TestApp.make()
		let original = await opened("s-changelog", in: app)
		XCTAssertEqual(original.items.compactMap(\.forkTurn), [1, 2])
		original.draft = "Work on the PR"
		await original.fork(1)
		let fork = app.current!
		XCTAssertEqual(fork.draft, "")
		XCTAssertNotEqual(fork.id, original.id)
		XCTAssertEqual(fork.projectId, "p-harness")
		XCTAssertEqual(fork.model, original.model)
		await TestApp.wait("the fork’s history") { fork.ready }
		XCTAssertEqual(app.sessions.first { $0.id == fork.id }?.title, "Fork of Summarize the changelog since 2.0")
		XCTAssertEqual(fork.items.compactMap(\.forkTurn), [1])
		XCTAssertEqual(fork.items.filter { $0.kind == .reply }.map(\.text), original.items.filter { $0.kind == .reply }.dropLast().map(\.text))
		XCTAssertFalse(fork.running)
		fork.draft = "Investigate the other bug"
		await fork.send()
		await TestApp.wait("the fork’s next save") { fork.items.last?.forkTurn == 2 }
		app.goBack()
		XCTAssertTrue(app.current === original)
		XCTAssertEqual(original.draft, "Work on the PR")
		XCTAssertFalse(original.items.contains { $0.text.contains("Investigate the other bug") })
	}

	func testForkRequiresAMatchingUnexpiredSaveAndRecoversFromARefusal() async {
		let app = await TestApp.make()
		let session = await opened("s-hello", in: app)
		session.apply(["type": "harness.turn_end", "turn": 2, "exitCode": 0])
		XCTAssertNil(session.items.last?.forkTurn)
		session.apply(["type": "harness.saved", "turn": 2, "until": 1.0])
		XCTAssertNil(session.items.last?.forkTurn)
		await session.fork(2)
		XCTAssertTrue(app.current === session)
		XCTAssertNil(session.forking)
		XCTAssertEqual(reported, ["The saved workspace for this reply is no longer available."])
	}

	func testActivityCountsAllCallsAndShowsFailuresOnlyOnIndividualSteps() async {
		let app = await TestApp.make()
		let session = await opened("s-flaky", in: app)
		let cards = session.items.filter { $0.kind == .steps }
		XCTAssertEqual(cards.map { $0.activity.label }, ["3 commands · 5 calls · 2 threads", "1 command · 1 GitHub call · 1 thread"])
		session.apply(["type": "harness.user", "text": "Check the discussion"])
		let read: [String: Any] = ["type": "harness.mcp", "server": "slack", "tool": "slack_read_thread", "ok": false]
		session.apply(read)
		session.apply(read)
		session.apply(["type": "assistant", "message": ["content": [["type": "tool_use", "id": "check", "input": ["command": "git status", "description": "Checking the changes"]]]]])
		XCTAssertEqual(session.items.last?.activity.label, "1 command · 2 Slack reads · Checking the changes")
		XCTAssertEqual(session.items.last?.activity.running, true)
		let group = session.items.last?.steps.first
		XCTAssertEqual(group?.meta, "2 calls")
		XCTAssertEqual(group?.failed, false)
		XCTAssertEqual(group?.calls.map(\.ok), [false, false])
		session.apply(["type": "user", "message": ["content": [["type": "tool_result", "tool_use_id": "check", "is_error": true]]]])
		session.apply(read)
		XCTAssertEqual(session.items.last?.activity.label, "1 command · 3 Slack reads · Checking the changes")
		session.apply(["type": "harness.turn_end", "exitCode": 0])
		let ended = session.items.last { $0.kind == .steps }
		XCTAssertEqual(ended?.activity.label, "1 command · 3 Slack reads")
		XCTAssertEqual(ended?.activity.running, false)
		XCTAssertEqual(ended?.steps.first { $0.kind == .command }?.failed, true)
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
		XCTAssertEqual(added[1].steps.map(\.title), ["Listing the workspace"])
		XCTAssertEqual(added[1].steps[0].output, "README.md\nsrc\ntest")
		XCTAssertFalse(added[1].steps[0].running)
		XCTAssertEqual(added[2].text, "This is the demo, so nothing ran. You wrote: Count the files")
		// The demo's turn took 1400 ms over two steps.
		XCTAssertEqual(added[3].text, "1s · 2 steps")
		// The reply that streamed in was replaced by its final copy, not shown twice.
		XCTAssertEqual(session.live, "")
		XCTAssertTrue(reported.isEmpty)
	}

	private func sampleImage() throws -> Data {
		let icon = TestApp.fixtures.deletingLastPathComponent().appending(path: "TinyHarness/Assets.xcassets/AppIcon.appiconset/icon-512@2x.png")
		return try Data(contentsOf: icon)
	}

	func testDictationKeepsTheDraftUnsentAndUploadsOnlyAudio() async throws {
		let app = await TestApp.make()
		app.fresh(nil, carry: false)
		let session = app.current!
		session.draft = "Keep this"
		session.dictating = true
		await session.send()
		XCTAssertEqual(session.draft, "Keep this")
		XCTAssertNil(session.id)
		let pcm = Data([10, 20, 30, 40])
		let request = app.api.request("POST", "/api/dictation", pcm)
		XCTAssertEqual(request.value(forHTTPHeaderField: "content-type"), "audio/pcm")
		XCTAssertEqual(request.httpBody, pcm)
	}

	func testTheChosenMicrophoneIsRememberedAndNeverSwappedForAnother() async {
		let app = await TestApp.make()
		XCTAssertNil(app.microphone)
		let desk = Microphone(id: "b", name: "Desk Mic")
		app.microphone = desk
		let later = AppModel(transport: app.api.transport, web: Demo.web, defaults: app.defaults, token: .some("demo"))
		XCTAssertEqual(later.microphone, desk)
		let inputs = [Microphone(id: "a", name: "MacBook Pro Microphone"), Microphone(id: "new", name: "Desk Mic")]
		XCTAssertEqual(Microphone.find(desk, in: inputs)?.id, "new")
		XCTAssertNil(Microphone.find(desk, in: [inputs[0]]))
		later.microphone = nil
		XCTAssertNil(app.microphone)
	}

	func testReplyAttachmentsStayBetweenParagraphsAndOutsideFoldedCommands() async {
		let app = await TestApp.make()
		let session = SessionModel(id: "s-hello", projectId: nil, model: "opus", effort: "low", app: app)
		let files: [[String: Any]] = [
			["line": 1, "label": "Before", "mime": "image/png"],
			["line": 2, "label": "After", "mime": "image/jpeg"],
			["line": 4, "label": "Demo", "mime": "video/mp4", "duration": 6],
			["line": 5, "label": "CSV", "mime": "application/octet-stream"],
			["line": 6, "label": "Draft", "error": "File unavailable"],
		]
		let text = "Compare\r\n![Before](a.png)\r\n![After](b.jpg)\r\nRecording\r\n![Demo](clip.mp4)\r\n[CSV](data.csv)\r\n![Draft](missing.png)"
		let blocks: [[String: Any]] = [
			["type": "tool_use", "name": "Bash", "id": "t"],
			["type": "text", "text": text, "attachments": files],
		]
		session.apply(["type": "assistant", "message": ["content": blocks]], replay: true)
		XCTAssertEqual(session.items.map(\.text), ["", "Compare", "", "Recording", "", "", ""])
		XCTAssertEqual(session.items.first?.kind, .steps)
		XCTAssertEqual(session.items.flatMap(\.files).map(\.label), ["Before", "After", "Demo", "CSV", "Draft"])
		XCTAssertEqual(session.items.flatMap(\.files).first(where: \.video)?.duration, 6)
		XCTAssertEqual(session.items.last?.files.first?.error, "File unavailable")
	}

	func testPastedImagesFollowTheDraftAndReplayAsPreviews() async throws {
		let app = await TestApp.make()
		let png = try sampleImage()
		app.fresh(nil, carry: false)
		app.current.paste([png])
		let image = try XCTUnwrap(app.current.draftImages.first)
		XCTAssertTrue(app.hasBlankDraft(nil))
		app.fresh("p-harness", carry: true)
		let session = app.current!
		XCTAssertFalse(app.hasBlankDraft(nil))
		XCTAssertEqual(session.draftImages.map(\.id), [image.id])
		XCTAssertEqual(image.preview.size, CGSize(width: 200, height: 200))
		XCTAssertLessThanOrEqual(image.preview.data.count, 18_000)
		let encoded = await image.data.value
		let full = try XCTUnwrap(encoded.flatMap { Data(base64Encoded: $0) })
		XCTAssertTrue(full.starts(with: [0xff, 0xd8]))
		XCTAssertLessThanOrEqual(full.count, 750_000)
		XCTAssertNotEqual(full, image.preview.data)

		session.draft = "no branch"
		await session.send()
		XCTAssertEqual(session.draft, "no branch")
		XCTAssertEqual(session.draftImages.map(\.id), [image.id])
		XCTAssertTrue(session.items.isEmpty)
		session.draft = ""
		await session.send()
		XCTAssertFalse(session.hasDraft)
		await TestApp.wait("the image-only turn") { !session.running }
		XCTAssertEqual(session.items.first?.previews, [image.preview])
		session.paste([png, png, png, png])
		let previews = session.draftImages.map(\.preview.data)
		XCTAssertEqual(previews.count, 4)
		XCTAssertTrue(session.hasDraft)
		session.paste([png])
		XCTAssertEqual(reported, ["You can send up to 4 images in one message."])
		reported.removeAll()
		session.draft = "Compare these"
		await session.send()
		await TestApp.wait("the comparison") { !session.running }

		let replay = SessionModel(id: session.id, projectId: session.projectId, model: session.model, effort: session.effort, app: app)
		replay.follow()
		defer { replay.unfollow() }
		await TestApp.wait("the replay") { replay.ready }
		let messages = replay.items.filter { $0.kind == .user }
		XCTAssertEqual(messages.map(\.text), ["", "Compare these"])
		XCTAssertEqual(messages.flatMap(\.previews).map(\.data), [image.preview.data] + previews)
		XCTAssertTrue(reported.isEmpty)
	}

	func testWorkspaceSetupAndTheConfirmedTurnShareOneClock() async throws {
		let app = await TestApp.make()
		// Leave the stream closed so we can deliver the confirmation after the POST.
		let session = SessionModel(id: "s-flaky", projectId: "p-harness", model: "opus", effort: "low", app: app)
		session.ready = true
		session.setup = ("acme/harness", "main")
		session.draft = "Check the project"
		await session.send()
		let sent = try XCTUnwrap(session.startedAt)
		XCTAssertEqual(session.status, "Preparing workspace")
		session.apply(["type": "harness.caught_up", "running": false])
		session.apply(["type": "harness.user", "text": "Check the project"], at: (sent.timeIntervalSince1970 + 5) * 1000)
		XCTAssertEqual(session.startedAt, sent)
		XCTAssertEqual(session.status, "Working")
		XCTAssertEqual(session.items.map(\.text), ["Check the project"])

		session.apply(["type": "harness.followup", "followupId": "next", "text": "Continue"])
		XCTAssertEqual(session.startedAt, sent)
		session.apply(["type": "harness.turn_end", "exitCode": 0, "continuing": true])
		session.apply(["type": "harness.user", "followupId": "next", "text": "Continue"], at: 123000)
		XCTAssertEqual(session.startedAt, Date(timeIntervalSince1970: 123))
	}

	func testFollowUpsJoinTheRunningTurnAndKeepItsModel() async {
		let app = await TestApp.make()
		let session = await opened("s-hello", in: app)
		let before = session.items.count
		session.draft = "Finish background work"
		await session.send()
		await TestApp.wait("the background work") { session.status == "Finishing background work" }
		let start = session.startedAt
		XCTAssertTrue(session.showStatus)
		XCTAssertNotNil(start)
		app.choose(model: "sonnet", effort: "medium")
		session.draft = "Count them"
		await session.send()
		app.choose(model: "opus", effort: "max")
		session.draft = "Now explain"
		await session.send()
		XCTAssertEqual(session.items.suffix(2).map(\.text), ["Count them", "Now explain"])
		XCTAssertEqual(session.startedAt, start)
		XCTAssertEqual(session.status, "Finishing background work")
		XCTAssertEqual(session.draft, "")
		await TestApp.wait("the turn to end", seconds: 8) { !session.running }
		let added = session.items.dropFirst(before)
		let messages = added.filter { $0.kind == .user }
		XCTAssertEqual(messages.map(\.text), ["Finish background work", "Count them", "Now explain"])
		XCTAssertEqual(messages.map(\.meta), ["Opus 5.6 · Low effort", "Sonnet 5.6 · Medium effort from the next turn", "Opus 5.6 · Max effort from the next turn"])
		// Two results before the first exit still give just one end, with the last result's duration.
		XCTAssertEqual(added.filter { $0.kind == .end }.map(\.text), ["4s · 3 steps"])
		XCTAssertTrue(reported.isEmpty)
	}

	func testFollowUpStartsDirectlyWhenTheWorkerIsAlreadyIdle() async {
		let app = await TestApp.make()
		let session = await opened("s-hello", in: app)
		// The Mac still thinks a turn is running, but the Worker no longer has one.
		session.setRunning(true)
		session.draft = "List the files"
		await session.send()
		await TestApp.wait("the direct turn") { !session.running }
		XCTAssertEqual(session.items.filter { $0.kind == .user }.map(\.text), ["Hello!", "List the files"])
	}

	func testIdenticalFollowUpsReplayWithImagesWhileTheCommandKeepsRunning() async throws {
		let app = await TestApp.make()
		let thread = await opened("t-docs", in: app)
		let png = try sampleImage()
		thread.unfollow()
		for _ in 0 ..< 2 {
			thread.paste([png])
			thread.draft = "Check the examples"
			await thread.send()
		}
		let shown = thread.items.filter { $0.text == "Check the examples" }
		XCTAssertEqual(shown.count, 2)
		XCTAssertEqual(Set(shown.compactMap(\.followupId)).count, 2)
		XCTAssertEqual(shown.flatMap(\.previews).count, 2)
		XCTAssertTrue(thread.running)
		XCTAssertTrue(thread.items.last { $0.kind == .steps }?.steps.last?.running == true)
		// A fresh reader has only the stored log, not the first reader's optimistic sends.
		let replay = SessionModel(id: thread.id, projectId: thread.projectId, model: thread.model, effort: thread.effort, app: app)
		replay.follow()
		defer { replay.unfollow() }
		await TestApp.wait("the replay") { replay.ready }
		let copies = replay.items.filter { $0.text == "Check the examples" }
		XCTAssertEqual(copies.map(\.followupId), shown.map(\.followupId))
		XCTAssertEqual(copies.flatMap(\.previews).map(\.data), shown.flatMap(\.previews).map(\.data))
		await replay.stop()
		await TestApp.wait("the command to stop") { !replay.running }
		XCTAssertEqual(replay.items.last { $0.kind == .steps }?.steps.last?.running, false)
		XCTAssertEqual(replay.items.last?.kind, .stopped)
	}

	func testWaitingForThreadsKeepsTheTimerFollowUpAndStop() async throws {
		let app = await TestApp.make()
		let session = await opened("s-flaky", in: app)
		session.draft = "Please wait for threads"
		await session.send()
		await TestApp.wait("the parent to wait") { session.status == "Waiting for threads" }
		// The result's delayed status must not replace the more specific one.
		try await Task.sleep(for: .milliseconds(1200))
		XCTAssertTrue(session.showStatus)
		XCTAssertEqual(session.status, "Waiting for threads")
		let ends = session.items.count { $0.kind == .end }
		session.draft = "Still wait for threads"
		await session.send()
		await TestApp.wait("the follow-up to wake the parent and wait again") {
			session.items.count(where: { $0.kind == .end }) == ends + 1 && session.status == "Waiting for threads"
		}
		await session.stop()
		await TestApp.wait("the waiting turn to stop") { !session.running }
		XCTAssertEqual(session.items.last?.kind, .stopped)
	}

	func testWaitingForAJobSaysSoAndNamesWhatResumedIt() async {
		let app = await TestApp.make()
		let session = await opened("s-hello", in: app)
		session.apply(["type": "harness.user", "text": "Deploy and check"])
		session.apply(["type": "harness.waiting", "job": "0123456789ab"])
		XCTAssertTrue(session.running)
		XCTAssertEqual(session.status, "Waiting for a background job")
		session.apply(["type": "harness.turn_end", "exitCode": 0, "continuing": true])
		session.apply(["type": "harness.user", "text": "The background job finished.", "agent": true, "fromJob": true])
		XCTAssertEqual(session.items.last?.fromAgent, true)
		XCTAssertEqual(session.items.last?.meta, "Resumed after a background job")
	}

	func testApprovingACardContinuesWithoutAMessageFromThePerson() async {
		let app = await TestApp.make()
		let session = await opened("s-hello", in: app)
		session.apply(["type": "harness.user", "text": "Read the thread"])
		session.apply(["type": "harness.turn_end", "turn": 2, "exitCode": 0])
		let before = session.items.count
		session.apply(["type": "harness.user", "turn": 3, "text": "", "approved": true, "model": "opus", "effort": "high"])
		XCTAssertEqual(session.items.count, before)
		XCTAssertTrue(session.running)
		XCTAssertEqual(session.status, "Working")
	}

	func testLoadingHistoryLeavesTheRowAloneUntilItIsCaughtUp() async {
		let app = await TestApp.make()
		let index = app.sessions.firstIndex { $0.id == "s-hello" }!
		for listed in [true, false] {
			for now in [true, false] {
				app.sessions[index].running = listed
				// Leave the stream closed so we can deliver its events one at a time.
				let session = SessionModel(id: "s-hello", projectId: nil, model: "opus", effort: "low", app: app)
				app.current = session
				for turn in 1...3 {
					session.apply(["type": "harness.user", "turn": turn, "text": "Part \(turn)"], replay: true)
					XCTAssertEqual(app.sessions[index].running, listed)
					// Reading the list again meanwhile must not copy a turn that ended long ago.
					if turn == 2 {
						await app.refresh()
						XCTAssertEqual(app.sessions[index].running, listed)
					}
					session.apply(["type": "harness.turn_end", "turn": turn, "exitCode": 0], replay: true)
					XCTAssertEqual(app.sessions[index].running, listed)
				}
				session.apply(["type": "harness.caught_up", "running": now])
				XCTAssertEqual(app.sessions[index].running, now)
			}
		}
	}

	func testContinuingStaysBusyAndTheResumingThreadIsNotThePerson() async {
		let app = await TestApp.make()
		let session = await opened("s-hello", in: app)
		session.apply(["type": "harness.user", "text": "Ask a thread"])
		let note: [String: Any] = ["followupId": "a", "text": "Done", "model": "opus", "effort": "low", "agent": true, "fromThread": "Check docs"]
		session.apply(note.merging(["type": "harness.followup"]) { $1 })
		session.apply(["type": "harness.turn_end", "exitCode": 0, "continuing": true])
		XCTAssertTrue(session.showStatus)
		XCTAssertEqual(app.sessions.first { $0.id == session.id }?.running, true)
		session.apply(note.merging(["type": "harness.user"]) { $1 })
		let shown = session.items.filter { $0.text == "Done" }
		XCTAssertEqual(shown.map(\.fromAgent), [true])
		XCTAssertEqual(shown.map(\.meta), ["From thread “Check docs”"])
		session.apply(["type": "harness.turn_end", "exitCode": 0])
		XCTAssertFalse(session.showStatus)
	}

	func testARefusedFollowUpRestoresTheDraftWithoutEndingTheTurn() async throws {
		let app = await TestApp.make()
		let session = await opened("t-docs", in: app)
		// Another device disconnected while this one still believes the plan is connected.
		try await app.api.call("DELETE", "/claude")
		let status = session.status
		session.draft = "Add an example"
		await session.send()
		XCTAssertEqual(session.draft, "Add an example")
		XCTAssertFalse(session.items.contains { $0.text == "Add an example" })
		XCTAssertTrue(session.running)
		XCTAssertEqual(session.status, status)
		XCTAssertEqual(app.sheet, .plan(.claude))
	}

	func testAReplyBeingWrittenShowsEveryWordAndGivesWayToItsFinalCopy() async {
		let app = await TestApp.make()
		let session = await opened("s-hello", in: app)
		let words = { (text: String) -> [String: Any] in ["type": "stream_event", "event": ["type": "content_block_delta", "delta": ["type": "text_delta", "text": text]]] }
		session.apply(["type": "stream_event", "event": ["type": "content_block_start", "content_block": ["type": "text"]]])
		// Words arrive faster than the transcript is shown them, and none is lost.
		for word in ["One ", "two ", "three"] { session.apply(words(word)) }
		await TestApp.wait("the words") { session.live == "One two three" }
		let followup = ["type": "harness.followup", "followupId": "new", "text": "Keep going"]
		session.apply(followup)
		session.apply(followup)
		XCTAssertEqual(session.items.filter { $0.text == "Keep going" }.count, 1)
		XCTAssertEqual(session.live, "One two three")
		// Of two that arrive together the second waits its turn, and the final copy arrives before it is shown.
		session.apply(words(" four"))
		session.apply(words(" five"))
		session.apply(["type": "assistant", "message": ["content": [["type": "text", "text": "One two three four five"]]]])
		XCTAssertEqual(session.live, "")
		XCTAssertEqual(session.items.last?.text, "One two three four five")
		try? await Task.sleep(for: .milliseconds(150))
		XCTAssertEqual(session.live, "", "Words that were waiting to be shown came back after the reply's final copy.")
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

	// ---- Plans and the model catalog ----

	func testTheWorkerChoosesModelOrderLabelsEffortsAndCapabilities() async throws {
		let app = await TestApp.make(["codex"])
		var answer = try await app.api.object("GET", "/me")
		let catalog = try XCTUnwrap(answer["providers"] as? [[String: Any]])
		var changed = try XCTUnwrap(catalog.first { $0["id"] as? String == "codex" })
		changed["name"] = "Test plan"
		changed["models"] = [["value": "next", "label": "Next model", "hint": "A new choice"]]
		changed["efforts"] = ["low", "medium"]
		changed["images"] = false
		changed["forks"] = false
		changed["usageWindows"] = ["short": "Hourly"]
		answer["providers"] = [changed] + catalog.filter { $0["id"] as? String != "codex" }
		app.effort = "max"
		app.me = try JSONDecoder().decode(Me.self, from: JSONSerialization.data(withJSONObject: answer))
		XCTAssertEqual(app.plans, [.codex, .claude])
		XCTAssertEqual(app.planName(.codex), "Test plan")
		XCTAssertEqual(app.current.model, "next")
		XCTAssertEqual(app.current.models.first?.hint, "A new choice")
		XCTAssertEqual(app.current.effort, "medium")
		XCTAssertEqual(ScheduleForm(app: app).effort, "medium")
		XCTAssertEqual(app.meta("next", "low"), "Next model · Low effort")
		XCTAssertNil(app.provider(for: "gpt-6.3-astra"))
		app.current.paste([try sampleImage()])
		XCTAssertTrue(app.current.draftImages.isEmpty)
		XCTAssertEqual(reported, ["This model doesn’t accept images."])
		let session = SessionModel(id: "s-hello", projectId: nil, model: "next", effort: "high", app: app)
		await session.fork(1)
		XCTAssertNil(app.current.id)
		session.apply(["type": "rate_limit_event", "rate_limit_info": ["unifiedWindows": ["short": ["utilization": 0.23]]]])
		XCTAssertEqual(app.usage[.codex]?.first?.name, "Hourly")
		XCTAssertEqual(app.usage[.codex]?.first?.percent, 23)
		let other = await opened("s-flaky", in: app)
		other.apply(["type": "rate_limit_event", "provider": "codex", "rate_limit_info": ["unifiedWindows": ["short": ["utilization": 0.45]]]])
		XCTAssertEqual(app.usage[.codex]?.first?.percent, 45)
		await app.disconnect(.claude)
		XCTAssertNil(app.usage[.claude])
		XCTAssertEqual(app.usage[.codex]?.first?.percent, 45)
	}

	func testNewSessionsAndSchedulesPreferAConnectedPlanUnlessTheProjectChoseOne() async throws {
		let app = await TestApp.make(["claude-ended", "gemini", "codex"])
		XCTAssertEqual(app.current.model, "neon")
		app.model = "sonnet"
		app.effort = "max"
		app.fresh(nil, carry: false)
		XCTAssertEqual(app.current.model, "neon")
		XCTAssertEqual(app.current.effort, "xhigh")
		XCTAssertEqual(ScheduleForm(app: app).model, "neon")
		app.model = "gpt-6.2-sol"
		let project = try await app.saveProject(nil, ["name": "Review", "defaultModel": "sonnet"])
		app.fresh(project.id, carry: false)
		XCTAssertEqual(app.current.model, "sonnet")
		XCTAssertEqual(ScheduleForm(app: app, project: project.id).model, "sonnet")
		var form = ScheduleForm(app: app)
		XCTAssertEqual(form.model, "gpt-6.2-sol")
		form.projectId = project.id
		XCTAssertEqual(form.model, "sonnet")
		form.model = "neon"
		form.projectId = ""
		XCTAssertEqual(form.model, "neon")
		XCTAssertEqual(form.effort, "xhigh")
		app.current.draft = "Check this"
		await app.current.send()
		XCTAssertEqual(app.sheet, .plan(.claude))
		XCTAssertNil(app.current.id)
		app.fresh(nil, carry: false)
		XCTAssertEqual(app.current.model, "gpt-6.2-sol")
	}

	func testConnectingRefreshesOnlyAutomaticChoices() async {
		let app = await TestApp.make(["hide-claude", "no-gemini", "no-codex"])
		XCTAssertEqual(app.plans, [.gemini, .codex])
		XCTAssertEqual(app.current.model, "neon")
		app.model = "gpt-6.2-sol"
		app.fresh(nil, carry: false)
		XCTAssertEqual(app.current.model, "gpt-6.2-sol", "A saved offer wins when nothing is connected.")
		let connect = PlanConnect(app: app, plan: .gemini)
		await connect.prepare()
		connect.code = "demo-code"
		await connect.submit()
		XCTAssertEqual(app.current.model, "neon")
		var form = ScheduleForm(app: app)
		XCTAssertEqual(form.model, "neon")
		form.prompt = "Keep this schedule on Gemini"
		app.current.draft = "Keep this on Gemini"
		await app.disconnect(.gemini)
		XCTAssertEqual(app.current.model, "neon")
		XCTAssertEqual(form.model, "neon")
		XCTAssertEqual(ScheduleForm(app: app).model, "gpt-6.2-sol")
		let device = PlanConnect(app: app, plan: .codex)
		await device.prepareCodex()
		await device.prepareCodex()
		await app.refresh()
		XCTAssertEqual(form.model, "neon")
		form.prompt = ""
		XCTAssertEqual(form.model, "gpt-6.2-sol")
		await app.current.send()
		XCTAssertEqual(app.sheet, .plan(.gemini))
		XCTAssertEqual(app.current.draft, "Keep this on Gemini")
		app.current.draft = ""
		app.choose(model: "neon", effort: "high")
		await app.refresh()
		XCTAssertEqual(app.current.model, "neon", "An explicit choice also survives a refresh without a draft.")
	}

	func testUnknownModelsStayReadOnlyAndOnlyAnAbsentLegacyModelMeansOpus() async throws {
		let app = await TestApp.make(["codex", "no-claude"])
		let index = try XCTUnwrap(app.sessions.firstIndex { $0.id == "s-hello" })
		app.sessions[index].model = "retired"
		let retired = await opened("s-hello", in: app)
		XCTAssertNil(retired.plan)
		XCTAssertTrue(retired.models.isEmpty)
		app.choose(model: "sonnet", effort: "high")
		retired.draft = "Do not redirect"
		await retired.send()
		XCTAssertEqual(retired.model, "retired")
		XCTAssertEqual(retired.draft, "Do not redirect")
		XCTAssertNil(app.sheet)
		let legacy = try XCTUnwrap(app.sessions.firstIndex { $0.id == "s-copy" })
		app.sessions[legacy].model = nil
		let old = await opened("s-copy", in: app)
		XCTAssertEqual(old.model, "opus")
		XCTAssertEqual(old.plan, .claude)
		old.draft = "Keep going"
		await old.send()
		XCTAssertEqual(app.sheet, .plan(.claude))
	}

	func testNoOffersNeverCreatesASessionOrScheduleFromAnOldPreference() async {
		let app = await TestApp.make(["hide-claude"])
		app.model = "opus"
		app.fresh(nil, carry: false)
		XCTAssertTrue(app.current.models.isEmpty)
		XCTAssertNil(app.current.plan)
		app.current.draft = "Keep this"
		await app.current.send()
		XCTAssertNil(app.current.id)
		XCTAssertNil(app.sheet)
		XCTAssertEqual(app.current.draft, "Keep this")
		var form = ScheduleForm(app: app)
		form.name = "Review"
		form.prompt = "Check the latest changes"
		XCTAssertThrowsError(try form.body())
	}

	func testOldUsageMigratesOnlyToClaudeAndExpiresOnReconnect() async throws {
		let app = await TestApp.make(["codex"])
		let legacy = "usage:ada@example.com"
		let info = ["unifiedWindows": ["five_hour": ["utilization": 0.49], "day": ["utilization": 0.76]]]
		app.defaults.set(try JSONSerialization.data(withJSONObject: info), forKey: legacy)
		await app.refresh()
		XCTAssertNil(app.defaults.object(forKey: legacy))
		XCTAssertEqual(app.usage[.claude]?.first?.percent, 49)
		XCTAssertEqual(app.usage[.claude]?.last?.name, "day")
		XCTAssertEqual(app.usage[.claude]?.last?.percent, 76)
		XCTAssertNil(app.usage[.codex])
		app.me?[.claude]?.connectedAt = 1_800_000_000_000
		app.current.apply(["type": "rate_limit_event", "rate_limit_info": info], at: 1_799_999_999_999)
		XCTAssertNil(app.usage[.claude])
		app.current.apply(["type": "rate_limit_event", "rate_limit_info": info], at: 1_800_000_000_100)
		let older = ["unifiedWindows": ["five_hour": ["utilization": 0.12]]]
		app.current.apply(["type": "rate_limit_event", "rate_limit_info": older], at: 1_800_000_000_010)
		XCTAssertEqual(app.usage[.claude]?.first?.percent, 49)
	}

	func testUsageFollowsTheReportedProviderAndOnlyLegacyEventsInheritTheSession() async {
		let app = await TestApp.make(["codex"])
		let session = await opened("s-flaky", in: app)
		XCTAssertEqual(app.usage[.claude]?.first?.name, "5-hour limit")
		XCTAssertEqual(app.usage[.claude]?.first?.percent, 31)
		let unsupported = ["unifiedWindows": ["seven_day_opus": ["utilization": 0.68]]]
		session.apply(["type": "harness.usage", "provider": "codex", "rate_limit_info": unsupported])
		XCTAssertNil(app.usage[.codex], "The catalog didn't advertise this window for ChatGPT.")
		let info = ["unifiedWindows": ["five_hour": ["utilization": 0.12]]]
		session.apply(["type": "harness.usage", "provider": "codex", "rate_limit_info": info])
		session.apply(["type": "rate_limit_event", "provider": "unknown", "rate_limit_info": info])
		XCTAssertEqual(app.usage[.codex]?.first?.percent, 12)
		XCTAssertEqual(app.usage[.claude]?.first?.percent, 31)
		app.me?.profile?.email = "another@example.com"
		XCTAssertTrue(app.usage.isEmpty)
		await app.refresh()
		XCTAssertEqual(app.usage[.claude]?.first?.percent, 31)
		await app.disconnect(.claude)
		session.apply(["type": "rate_limit_event", "rate_limit_info": info])
		XCTAssertNil(app.usage[.claude])
	}

	func testWithoutAPlanTheWordsStayAndTheSelectedPlanOpensBeforeCreation() async {
		let app = await TestApp.make(["no-claude"])
		let session = app.current!
		XCTAssertNil(session.id)
		session.draft = "Hello there"
		await session.send()
		XCTAssertNil(session.id)
		XCTAssertEqual(session.draft, "Hello there")
		XCTAssertFalse(session.running)
		XCTAssertFalse(session.items.contains { $0.kind == .user })
		XCTAssertEqual(app.sheet, .plan(.claude))
		// The Claude sheet says why. An alert as well would say it twice.
		XCTAssertTrue(reported.isEmpty)
	}

	func testSettingsOpenInTheirWindowOrInASheetWithoutOne() async {
		let app = await TestApp.make()
		let show = Platform.showSettings
		defer { Platform.showSettings = show }
		Platform.showSettings = nil
		app.showSettings()
		XCTAssertEqual(app.sheet, .preferences)
		app.showSettings(.plans)
		XCTAssertEqual(app.sheet, .plans)
		app.sheet = nil
		var shown: [Sheet?] = []
		Platform.showSettings = { shown.append($0) }
		app.showSettings()
		app.showSettings(.billing)
		XCTAssertEqual(shown, [nil, .billing])
		XCTAssertNil(app.sheet)
	}

	func testDisconnectingOnePlanKeepsTheProviderListOpen() async {
		let app = await TestApp.make(["gemini", "no-codex"])
		app.sheet = .plans
		Platform.confirm = { _ in false }
		let cancelled = await app.disconnect(.claude)
		XCTAssertFalse(cancelled)
		XCTAssertEqual(app.connectedPlans, [.claude, .gemini])
		Platform.confirm = { _ in true }
		let disconnected = await app.disconnect(.claude)
		XCTAssertTrue(disconnected)
		XCTAssertEqual(app.sheet, .plans)
		XCTAssertEqual(app.plans, [.claude, .gemini, .codex])
		XCTAssertEqual(app.connectedPlans, [.gemini])
	}

	func testClaudePastesDirectlyIntoTheCLIAndWaitsForConfirmation() async {
		let app = await TestApp.make(["no-claude", "claude-refused"])
		let connect = PlanConnect(app: app, plan: .claude)
		await connect.prepare()
		XCTAssertEqual(connect.link?.host, "claude.ai")
		await connect.pasteClaude("incomplete")
		XCTAssertNotNil(connect.link)
		XCTAssertNotNil(connect.error)
		await connect.pasteClaude("demo#test")
		XCTAssertNil(connect.link)
		XCTAssertTrue(connect.error?.contains("new one") == true)
		XCTAssertNil(app.me?[.claude])

		let other = await TestApp.make(["claude-ended"])
		let reconnect = PlanConnect(app: other, plan: .claude)
		await reconnect.prepare()
		await reconnect.cancelClaude()
		await reconnect.pasteClaude("demo#cancelled")
		XCTAssertEqual(other.me?[.claude]?.state, "ended")
		await reconnect.prepare()
		await reconnect.pasteClaude("demo#test")
		XCTAssertEqual(other.me?[.claude]?.state, "connected")
		XCTAssertNil(other.me?[.claude]?.expiresAt)
	}

	func testCodexRequiresAnOfferAndDeviceSignInBeforeSending() async {
		let ordinary = await TestApp.make(["gemini"])
		ordinary.choose(model: "gpt-6.3-astra", effort: "max")
		XCTAssertEqual(ordinary.current.model, "opus")
		XCTAssertFalse(ordinary.plans.contains(.codex))

		let app = await TestApp.make(["no-codex", "codex-pending"])
		app.choose(model: "gpt-6.3-astra", effort: "max")
		let session = app.current!
		session.draft = "Keep this draft"
		await session.send()
		XCTAssertEqual(app.sheet, .plan(.codex))
		let connect = PlanConnect(app: app, plan: .codex)
		await connect.prepareCodex()
		XCTAssertEqual(connect.code, "DEMO-1234")
		XCTAssertNil(connect.link)
		await connect.prepareCodex()
		XCTAssertNil(connect.error)
		XCTAssertNil(app.me?[.codex])
		app.me = ordinary.me
		app.sheet = nil
		await session.send()
		XCTAssertTrue(session.planUnavailable)
		XCTAssertNil(session.id)
		XCTAssertEqual(session.draft, "Keep this draft")
		app.fresh("p-harness", carry: true)
		await app.current.send()
		XCTAssertEqual(app.current.model, "gpt-6.3-astra")
		XCTAssertNil(app.current.plan, "An unavailable model has no plan in this account’s catalog.")
		XCTAssertNil(app.current.id)
		XCTAssertEqual(app.current.draft, "Keep this draft")
	}

	func testChatGPTWaitsForBothBrowserApprovalAndCodexConfirmation() async {
		let app = await TestApp.make(["no-codex", "codex-pending"])
		let connect = PlanConnect(app: app, plan: .codex)
		let other = PlanConnect(app: app, plan: .codex)
		await connect.prepareCodex()
		await other.prepareCodex()
		XCTAssertEqual(connect.code, other.code)
		await other.cancelCodex()
		XCTAssertTrue(other.code.isEmpty)
		await connect.prepareCodex()
		XCTAssertTrue(connect.code.isEmpty)
		XCTAssertNotNil(connect.error)
		XCTAssertNil(app.me?[.codex])
	}

	func testChatGPTIsSharedAcrossDevicesAndOnlyGPTModelsCanContinueTheSession() async throws {
		let app = await TestApp.make(["no-claude", "gemini", "no-codex"])
		let phone = AppModel(transport: app.api.transport, web: Demo.web, defaults: UserDefaults(suiteName: UUID().uuidString)!, token: .some("demo"))
		await phone.start()
		let connect = PlanConnect(app: app, plan: .codex)
		await connect.prepareCodex()
		XCTAssertNil(app.me?[.codex])
		await connect.prepareCodex()
		await phone.refresh()
		XCTAssertEqual(phone.me?[.codex]?.state, "connected")
		// A stale sheet on another device must not replace an existing connection.
		let stale = PlanConnect(app: phone, plan: .codex)
		await stale.prepareCodex()
		XCTAssertTrue(stale.code.isEmpty)
		XCTAssertEqual(phone.me?[.codex]?.connectedAt, app.me?[.codex]?.connectedAt)
		phone.choose(model: "gpt-6.3-astra", effort: "max")
		XCTAssertEqual(ScheduleForm(app: phone).model, "gpt-6.3-astra")
		phone.current.draft = "slow task"
		await phone.current.send()
		let id = try XCTUnwrap(phone.current.id)
		await app.refresh()
		let session = await opened(id, in: app)
		XCTAssertEqual(session.models.map(\.value), ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol"])
		app.choose(model: "neon", effort: "high")
		app.choose(model: "opus", effort: "low")
		XCTAssertEqual(session.modelName, "GPT-6.3 Astra")
		XCTAssertEqual(session.effort, "max")
		app.choose(model: "gpt-6.2-sol", effort: "medium")
		session.draft = "next"
		await session.send()
		await TestApp.wait("GPT follow-up") { phone.current.items.last { $0.kind == .user }?.meta == "GPT-6.2 Sol · Medium effort from the next turn" }
		await app.disconnect(.codex)
		await TestApp.wait("stopped on both devices") { !session.running && !phone.current.running }
		XCTAssertEqual(app.connectedPlans, [.gemini])
		phone.current.draft = "keep me"
		await phone.current.send()
		XCTAssertEqual(phone.sheet, .plan(.codex))
		XCTAssertEqual(phone.current.draft, "keep me")
		phone.me = await TestApp.make().me
		XCTAssertTrue(phone.current.models.isEmpty)
	}

	func testReplacedGeminiSignInCannotUseTheNewAttempt() async {
		let app = await TestApp.make(["no-gemini", "no-claude"])
		let first = PlanConnect(app: app, plan: .gemini)
		let second = PlanConnect(app: app, plan: .gemini)
		await first.prepare()
		await second.prepare()
		first.code = "earlier-code"
		await first.submit()
		XCTAssertNil(first.link)
		XCTAssertTrue(first.error?.contains("expired") == true)
		XCTAssertEqual(first.code, "")
		XCTAssertNil(app.me?[.gemini])
		second.code = "current-code"
		await second.submit()
		XCTAssertEqual(second.code, "")
		XCTAssertEqual(app.connectedPlans, [.gemini])
		XCTAssertEqual(app.current.model, "neon")
	}

	func testUnavailableGeminiAndARefusedCodeKeepTheDraft() async {
		let ordinary = await TestApp.make()
		ordinary.defaults.set("neon", forKey: "model")
		ordinary.choose(model: "neon", effort: "low")
		XCTAssertEqual(ordinary.current.model, "opus")
		XCTAssertEqual(ordinary.model, "opus")
		XCTAssertFalse(ordinary.plans.contains(.gemini))

		let app = await TestApp.make(["no-gemini"])
		app.choose(model: "neon", effort: "max")
		let session = app.current!
		XCTAssertEqual(session.effort, "xhigh")
		session.draft = "Write a song"
		await session.send()
		XCTAssertEqual(app.sheet, .plan(.gemini))
		XCTAssertNil(session.id)
		let connect = PlanConnect(app: app, plan: .gemini)
		await connect.prepare()
		connect.code = "wrong"
		await connect.submit()
		XCTAssertEqual(connect.code, "")
		XCTAssertTrue(connect.error?.contains("Google") == true)
		XCTAssertEqual(connect.link?.host, "accounts.google.com")
		connect.code = "demo-code"
		await connect.edited(from: "", to: connect.code)
		XCTAssertEqual(app.me?[.gemini]?.state, "connected")
		XCTAssertEqual(session.draft, "Write a song")
		await app.disconnect(.gemini)
		XCTAssertTrue(app.plans.contains(.gemini))
		XCTAssertNil(app.me?[.gemini])
		XCTAssertEqual(app.me?[.claude]?.state, "connected")

		// Losing access while writing must not silently send the draft to another provider.
		app.me = ordinary.me
		app.sheet = nil
		await session.send()
		XCTAssertTrue(session.planUnavailable)
		XCTAssertNil(app.sheet)
		XCTAssertNil(session.id)
		XCTAssertEqual(session.draft, "Write a song")
		app.choose(model: "sonnet", effort: "medium")
		XCTAssertFalse(session.planUnavailable)
	}

	func testNeonSessionsShareAPlanAcrossDevicesButKeepTheirOwnProviderAndFollowUps() async throws {
		let app = await TestApp.make(["no-gemini", "no-claude"])
		let other = AppModel(transport: app.api.transport, web: Demo.web, defaults: UserDefaults(suiteName: UUID().uuidString)!, token: .some("demo"))
		await other.start()
		let connect = PlanConnect(app: app, plan: .gemini)
		await connect.prepare()
		connect.code = "demo-code"
		await connect.submit()
		let stale = PlanConnect(app: other, plan: .gemini)
		await stale.prepare()
		XCTAssertNil(stale.link)
		XCTAssertEqual(other.me?[.gemini]?.state, "connected")
		await other.refresh()
		XCTAssertEqual(other.me?[.gemini]?.state, "connected")
		other.choose(model: "neon", effort: "high")
		let a = other.current!
		a.draft = "slow task"
		await a.send()
		let id = try XCTUnwrap(a.id)
		other.choose(model: "opus", effort: "low")
		XCTAssertEqual(a.model, "neon")
		XCTAssertEqual(a.effort, "high")
		other.choose(model: "neon", effort: "medium")
		a.draft = "next"
		await a.send()
		await app.refresh()
		let reopened = await opened(id, in: app)
		XCTAssertEqual(reopened.items.last { $0.kind == .user }?.meta, "Gemini 4 Neon · Medium effort from the next turn")
		XCTAssertEqual(reopened.models.map(\.value), ["neon"])
		XCTAssertTrue(reopened.running)
		other.fresh(nil, carry: false)
		let b = other.current!
		XCTAssertEqual(b.model, "neon")
		XCTAssertEqual(ScheduleForm(app: other).model, "neon")
		b.draft = "another task"
		await b.send()
		await reopened.stop()
		await TestApp.wait("one stopped, the other completed") { !reopened.running && !b.running }
		XCTAssertEqual(reopened.items.last?.kind, .stopped)
		XCTAssertEqual(b.items.last?.kind, .end)
		await TestApp.wait("the Gemini workspace to save") { b.items.last?.forkTurn == 1 }
		await app.disconnect(.gemini)
		b.draft = "keep me"
		await b.send()
		XCTAssertEqual(other.sheet, .plan(.gemini))
		XCTAssertEqual(b.draft, "keep me")
		XCTAssertTrue(reported.isEmpty)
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

	func testKeepingAnEphemeralFamilyPreservesTheOpenThreadAndSlackLink() async throws {
		let app = await TestApp.make(["ephemeral", "archived"])
		let project = try XCTUnwrap(app.projects.first { $0.id == "p-harness" })
		let place = app.listing.groups.map { $0.families.map(\.id) }
		XCTAssertEqual(app.sessions.filter { $0.origin == .slack }.map(\.id).sorted(), ["s-changelog", "s-flaky"])
		XCTAssertEqual(app.listing.archived.map(\.id), ["s-hello"])
		XCTAssertEqual(Set(app.group(of: project).families.map(\.id)), ["r-nightly", "s-flaky", "s-nightly", "s-changelog"])
		XCTAssertEqual(app.find("flaky").sessions.map(\.id), ["s-flaky"])
		XCTAssertEqual(app.find("retry").sessions.map(\.id), ["t-audit", "t-docs"])
		app.fold("s-flaky", true)
		let thread = await opened("t-audit", in: app)
		thread.draft = "Which call sites?"
		let family = try XCTUnwrap(app.listing.groups.first?.families.first { $0.id == "s-flaky" })
		XCTAssertFalse(app.isFolded(family))
		XCTAssertEqual(family.work(folded: true), .working)
		let link = try XCTUnwrap(family.session.slackThread)
		await app.keep(family.id)
		XCTAssertEqual(app.sessions.filter(\.expires).map(\.id).sorted(), ["r-nightly", "s-changelog"])
		XCTAssertEqual(app.sessions.first { $0.id == family.id }?.origin, .slack)
		XCTAssertEqual(app.parent(of: thread.id)?.slackThread, link)
		await app.refresh()
		XCTAssertEqual(app.listing.groups.map { $0.families.map(\.id) }, place)
		XCTAssertEqual(app.listing.groups.first?.families.first { $0.id == family.id }?.threads.map(\.id), ["t-audit", "t-docs"])
		XCTAssertEqual(app.parent(of: thread.id)?.slackThread, link)
		XCTAssertTrue(app.current === thread)
		XCTAssertEqual(thread.draft, "Which call sites?")
	}

	func testPrivateFollowUpStaysEphemeralUntilTheAgentKeepsTheSession() async throws {
		let app = await TestApp.make(["ephemeral"])
		let session = await opened("s-changelog", in: app)
		let link = try XCTUnwrap(app.sessions.first { $0.id == session.id }?.slackThread)
		session.draft = "What changed in 2.1?"
		await session.send()
		await TestApp.wait("the private reply") { !session.running }
		XCTAssertTrue(session.items.contains { $0.kind == .user && $0.text == "What changed in 2.1?" })
		XCTAssertEqual(app.sessions.first { $0.id == session.id }?.expires, true)
		session.draft = "Please make changes"
		await session.send()
		await TestApp.wait("the agent to keep the session") { !session.running && app.sessions.first { $0.id == session.id }?.expires == false }
		let kept = app.listing.groups.flatMap(\.families).first { $0.id == session.id }
		XCTAssertEqual(kept?.session.slackThread, link)
		XCTAssertTrue(app.current === session)
		XCTAssertTrue(reported.isEmpty)
	}

	func testArchivingAnEphemeralSessionClearsItsExpiryEvenAfterRestore() async throws {
		let app = await TestApp.make(["ephemeral"])
		await app.setArchived("s-changelog", true)
		let archived = try XCTUnwrap(app.listing.archived.first?.session)
		XCTAssertEqual(archived.id, "s-changelog")
		XCTAssertNil(archived.ephemeralUntil)
		await app.setArchived(archived.id, false)
		await app.refresh()
		XCTAssertEqual(app.sessions.filter { $0.ephemeralUntil != nil }.map(\.id), ["s-flaky"])
		XCTAssertEqual(app.find("changelog").sessions.map(\.id), [archived.id])
	}

	func testArchivingWaitsForThreadsAndRestoresTheFamilyFromAThread() async throws {
		let app = await TestApp.make()
		let project = try XCTUnwrap(app.projects.first { $0.id == "p-harness" })
		let thread = await opened("t-docs", in: app)
		await app.setArchived("s-flaky", true)
		XCTAssertEqual(reported.count, 1)
		XCTAssertTrue(app.listing.archived.isEmpty)
		await thread.stop()
		await TestApp.wait("the thread to finish") { !thread.running }
		thread.draft = "Check the examples"
		let before = Date().timeIntervalSince1970 * 1000
		await app.setArchived("s-flaky", true)
		let archive = try XCTUnwrap(app.archive(for: thread.id))
		XCTAssertEqual(archive.id, "s-flaky")
		XCTAssertEqual(archive.deleteAt, before + 7 * 86_400_000, accuracy: 5000)
		await app.refresh()
		XCTAssertEqual(app.archive(for: "s-flaky")?.deleteAt, archive.deleteAt)
		XCTAssertEqual(app.listing.archived.map(\.id), ["s-flaky"])
		XCTAssertEqual(app.listing.archived.first?.threads.map(\.id), ["t-audit", "t-docs"])
		XCTAssertFalse(app.listing.groups.flatMap(\.families).contains { $0.id == "s-flaky" })
		XCTAssertEqual(Set(app.group(of: project).families.map(\.id)), ["r-nightly", "s-nightly", "s-changelog"])
		XCTAssertTrue(app.find("flaky").sessions.isEmpty)
		XCTAssertTrue(app.find("retry").sessions.isEmpty)
		await thread.send()
		XCTAssertEqual(thread.draft, "Check the examples")
		XCTAssertEqual(reported.count, 1, "The archived thread tried to send.")
		await app.setArchived(archive.id, false)
		XCTAssertNil(app.archive(for: thread.id))
		XCTAssertTrue(app.current === thread)
		XCTAssertEqual(thread.draft, "Check the examples")
		XCTAssertEqual(app.find("retry").sessions.map(\.id), ["t-audit", "t-docs"])
		XCTAssertEqual(app.group(of: project).families.count, 4)
	}

	func testArchivedThreadKeepsItsDeadlineAndRestoresAfterItsSession() async throws {
		let app = await TestApp.make()
		let thread = await opened("t-audit", in: app)
		thread.draft = "Check the examples"
		let before = Date().timeIntervalSince1970 * 1000
		await app.setArchived("t-audit", true)
		let archive = try XCTUnwrap(app.archive(for: thread.id))
		XCTAssertEqual(archive.id, "t-audit")
		XCTAssertEqual(archive.deleteAt, before + 7 * 86_400_000, accuracy: 5000)
		XCTAssertNil(app.archive(for: "s-flaky"))
		XCTAssertEqual(app.listing.archived.map(\.id), ["t-audit"])
		XCTAssertEqual(app.listing.groups.first?.families.first { $0.id == "s-flaky" }?.threads.map(\.id), ["t-docs"])
		XCTAssertEqual(app.find("retry").sessions.map(\.id), ["t-docs"])
		await thread.send()
		XCTAssertEqual(thread.draft, "Check the examples")
		XCTAssertTrue(reported.isEmpty)

		let sibling = await opened("t-docs", in: app)
		await sibling.stop()
		await TestApp.wait("the sibling to finish") { !sibling.running }
		await app.setArchived("s-flaky", true)
		await app.refresh()
		XCTAssertEqual(app.listing.archived.map(\.id).sorted(), ["s-flaky", "t-audit"])
		XCTAssertEqual(app.listing.archived.flatMap(\.threads).map(\.id), ["t-docs"])
		let first = try XCTUnwrap(app.archive(for: thread.id))
		XCTAssertEqual(first.id, "s-flaky")
		XCTAssertEqual(first.deleteAt, archive.deleteAt)
		await app.setArchived("t-audit", false)
		XCTAssertEqual(reported.count, 1)
		await app.setArchived(first.id, false)
		XCTAssertNil(app.archive(for: sibling.id))
		XCTAssertEqual(app.archive(for: thread.id)?.id, "t-audit")
		XCTAssertEqual(app.archive(for: thread.id)?.deleteAt, archive.deleteAt)
		await app.setArchived("t-audit", false)
		await app.refresh()
		XCTAssertTrue(app.listing.archived.isEmpty)
		XCTAssertEqual(app.listing.groups.first?.families.first { $0.id == "s-flaky" }?.threads.map(\.id), ["t-audit", "t-docs"])
		XCTAssertEqual(thread.draft, "Check the examples")
	}

	func testAgentSelfArchiveReachesTheOpenThreadAtTurnEnd() async {
		let app = await TestApp.make()
		let thread = await opened("t-audit", in: app)
		thread.draft = "archive me"
		await thread.send()
		await TestApp.wait("the thread to archive itself") { !thread.running && app.archive(for: thread.id) != nil }
		XCTAssertEqual(app.listing.archived.map(\.id), ["t-audit"])
		XCTAssertNil(app.archive(for: "s-flaky"))
		XCTAssertTrue(app.current === thread)
		XCTAssertTrue(reported.isEmpty)
	}

	func testOnlyWhatIsArchivedCanBeDeleted() async {
		let app = await TestApp.make()
		await app.delete("s-hello")
		await app.delete("t-audit")
		await app.delete("r-nightly")
		await app.refresh()
		XCTAssertTrue(app.sessions.contains { $0.id == "s-hello" })
		XCTAssertTrue(app.sessions.contains { $0.id == "t-audit" })
		XCTAssertTrue(app.sessions.contains { $0.id == "r-nightly" })
		await app.setArchived("t-audit", true)
		await app.delete("t-audit")
		XCTAssertFalse(app.sessions.contains { $0.id == "t-audit" })
	}

	func testDeletingASessionAsksAndTakesItsThreadsAlong() async {
		let app = await TestApp.make()
		let thread = await opened("t-docs", in: app)
		await thread.stop()
		await TestApp.wait("the thread to finish") { !thread.running }
		await app.setArchived("s-flaky", true)
		var asked: [Question] = []
		Platform.confirm = { question in
			asked.append(question)
			return false
		}
		await app.delete("s-flaky")
		XCTAssertEqual(asked.count, 1)
		XCTAssertTrue(asked.first?.message.contains("2 threads") == true)
		XCTAssertTrue(app.sessions.contains { $0.id == "s-flaky" })
		Platform.confirm = { _ in true }
		await app.delete("s-flaky")
		XCTAssertNil(app.shown)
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

	func testProjectDefaultModelFollowsTheProjectUnlessTheDraftHasAChoice() async throws {
		let app = await TestApp.make(["gemini"])
		app.model = "fable"
		let old = try XCTUnwrap(app.projects.first { $0.id == "p-harness" })
		XCTAssertNil(old.defaultModel)
		let project = try await app.saveProject(old, old.fields.merging(["defaultModel": "sonnet"]) { $1 })
		XCTAssertEqual(project.fields["defaultModel"] as? String, "sonnet")
		let existing = await opened("s-flaky", in: app)
		XCTAssertEqual(existing.model, "opus")

		app.fresh(project.id, carry: false)
		XCTAssertEqual(app.current.model, "sonnet")
		app.choose(effort: "max")
		app.current.draft = "Review the changes"
		let other = try await app.saveProject(nil, ["name": "Review", "defaultModel": "neon"])
		app.fresh(other.id, carry: true)
		XCTAssertEqual(app.current.draft, "Review the changes")
		XCTAssertEqual(app.current.model, "neon")
		XCTAssertEqual(app.current.effort, "xhigh")
		XCTAssertEqual(app.model, "fable")
		XCTAssertEqual(app.effort, "max")

		let cleared = try await app.saveProject(other, other.fields.merging(["defaultModel": NSNull()]) { $1 })
		XCTAssertNil(cleared.defaultModel)
		XCTAssertTrue(cleared.fields["defaultModel"] is NSNull)
		XCTAssertEqual(app.current.model, "fable")
		app.choose(model: "opus", effort: "medium")
		app.fresh(project.id, carry: true)
		XCTAssertEqual(app.current.model, "opus")
		XCTAssertEqual(app.current.draft, "Review the changes")
	}

	func testProjectMachineDefaultsAndSurvivesArchiveAndRestore() async throws {
		let app = await TestApp.make()
		let old = try XCTUnwrap(app.projects.first { $0.id == "p-harness" })
		XCTAssertEqual(old.machine, "standard-3")
		let edited = try await app.saveProject(old, old.fields.merging(["machine": "standard-1"]) { $1 })
		let archived = try await app.saveProject(edited, edited.fields.merging(["archived": true]) { $1 })
		XCTAssertTrue(archived.archived)
		let restored = try await app.saveProject(archived, archived.fields.merging(["archived": false]) { $1 })
		XCTAssertEqual(restored.machine, "standard-1")
		XCTAssertEqual(restored, edited)
	}

	func testMacOptInIsOnlySentWhenOfferedAndSurvivesArchive() async throws {
		let ordinary = await TestApp.make()
		let unavailable = try await ordinary.saveProject(nil, ["name": "Example", "mac": true])
		XCTAssertNil(unavailable.fields["mac"])

		let app = await TestApp.make(["mac"])
		XCTAssertEqual(app.me?.mac, true)
		let project = try await app.saveProject(nil, ["name": "Example", "mac": true])
		let archived = try await app.saveProject(project, project.fields.merging(["archived": true]) { $1 })
		XCTAssertEqual(archived.mac, true)
		let edited = try await app.saveProject(archived, archived.fields.merging(["mac": false]) { $1 })
		XCTAssertEqual(edited.mac, false)
	}

	func testConnectionCardSettlesOnceAndPreservesDraft() async throws {
		let app = await TestApp.make(["connect"])
		let session = await opened("s-connect", in: app)
		let card = try XCTUnwrap(session.items.compactMap(\.connection).first)
		XCTAssertTrue(session.canAnswer(card))
		session.draft = "Unsent"
		await session.answerConnection(card, use: true)
		XCTAssertEqual(session.items.compactMap { $0.connection?.answer }, [.use])
		XCTAssertTrue(app.mcp.connections(of: session).choice.allows("github"))
		XCTAssertFalse(session.canAnswer(card))
		XCTAssertEqual(session.draft, "Unsent")
	}

	func testMacRequestChangesOnlyProjectAccessAndReplaysWithoutTurningItBackOn() async throws {
		let app = await TestApp.make(["mac-request"])
		let session = await opened("s-mac", in: app)
		let info = try XCTUnwrap(session.items.compactMap(\.macRequest).first)
		let count = session.items.count
		session.draft = "Keep this draft"
		await session.answer(info, action: .enable)
		XCTAssertEqual(session.items.compactMap { $0.macRequest?.answer }, [.enable])
		XCTAssertEqual(session.items.count, count)
		XCTAssertEqual(session.draft, "Keep this draft")
		XCTAssertNil(session.mac)
		XCTAssertFalse(session.running)
		let project = try XCTUnwrap(app.project)
		XCTAssertEqual(project.mac, true)

		_ = try await app.saveProject(project, project.fields.merging(["mac": false]) { $1 })
		let replay = SessionModel(id: session.id, projectId: session.projectId, model: session.model, effort: session.effort, app: app)
		replay.follow()
		defer { replay.unfollow() }
		await TestApp.wait("the Mac answer") { replay.ready }
		XCTAssertEqual(replay.items.compactMap(\.macRequest), session.items.compactMap(\.macRequest))
		let answered = try XCTUnwrap(session.items.compactMap(\.macRequest).first)
		XCTAssertEqual(session.macStatus(for: answered), .previouslyEnabled)
		XCTAssertEqual(app.project?.mac, false)
	}

	func testMacCardCannotEnableAccessAfterAMoveOrARefusal() async throws {
		let app = await TestApp.make(["mac-request"])
		let session = await opened("s-mac", in: app)
		let info = try XCTUnwrap(session.items.compactMap(\.macRequest).first)
		await app.move("s-mac", to: "p-site")
		XCTAssertEqual(session.macStatus(for: info), .unavailable)
		await app.move("s-mac", to: info.projectId)
		// The project was archived elsewhere, but this device still offers the request.
		let project = try XCTUnwrap(app.project)
		try await app.api.call("PUT", "/projects/\(project.id)", project.fields.merging(["archived": true]) { $1 })
		await session.answer(info, action: .enable)
		let refused = try XCTUnwrap(session.items.compactMap(\.macRequest).first)
		XCTAssertFalse(refused.busy)
		XCTAssertEqual(session.macStatus(for: refused), .stale)
		XCTAssertEqual(reported.count, 1)
		XCTAssertNotEqual(app.project?.mac, true)
	}

	func testMacAnswersMatchOnePendingRequestAndLiveApprovalUpdatesTheProject() async throws {
		let app = await TestApp.make(["mac-request"])
		let session = await opened("s-mac", in: app)
		let info = try XCTUnwrap(session.items.compactMap(\.macRequest).first)
		await session.answer(info, action: .dismiss)
		let other = ["type": "harness.mac_request", "request": "other", "projectId": info.projectId, "projectName": info.projectName]
		session.apply(other)
		session.apply(other)
		let enable = ["type": "harness.mac_answer", "request": "other", "projectId": info.projectId, "action": "enable"]
		session.apply(enable.merging(["request": info.request]) { $1 })
		session.apply(enable.merging(["projectId": "p-site"]) { $1 })
		XCTAssertEqual(session.items.compactMap(\.macRequest).map(\.answer), [.dismiss, nil])
		XCTAssertNotEqual(app.project?.mac, true)
		session.apply(other.merging(["request": "latest"]) { $1 })
		XCTAssertEqual(session.items.compactMap(\.macRequest).map(session.macStatus), [.dismissed, .stale, .waiting])
		session.apply(enable.merging(["request": "latest"]) { $1 })
		XCTAssertEqual(session.items.compactMap(\.macRequest).map(\.answer), [.dismiss, nil, .enable])
		XCTAssertEqual(app.project?.mac, true)
	}

	func testMacFollowsTheSnapshotAndStopsIndependentlyOfTheTurn() async {
		let app = await TestApp.make(["mac"])
		let session = await opened("s-flaky", in: app)
		XCTAssertEqual(session.mac, .starting)
		let history = session.items
		session.apply(["type": "harness.mac", "state": "ready"])
		XCTAssertEqual(session.mac, .ready)
		session.apply(["type": "harness.caught_up"])
		XCTAssertNil(session.mac)
		session.apply(["type": "harness.mac", "state": "starting"])
		XCTAssertEqual(session.mac, .starting)
		session.apply(["type": "harness.mac", "state": "stopped"])
		XCTAssertNil(session.mac)
		session.apply(["type": "harness.caught_up", "mac": "ready", "running": true])
		XCTAssertEqual(session.mac, .ready)
		Platform.confirm = { _ in
			session.apply(["type": "harness.mac", "state": "stopped"])
			session.apply(["type": "harness.mac", "state": "starting"])
			return true
		}
		await session.stopMac()
		XCTAssertEqual(session.mac, .starting)
		Platform.confirm = { _ in true }
		await session.stopMac()
		XCTAssertNil(session.mac)
		XCTAssertTrue(session.running)
		XCTAssertEqual(session.items, history)
	}

	func testAPreviewStandsBesideTheConversationUntilItIsClosedOrEnds() async {
		let app = await TestApp.make(["mac"])
		let session = await opened("s-flaky", in: app)
		func show(_ id: String) { session.apply(["type": "harness.preview", "preview": id, "kind": "phone", "name": "iPhone 17 Pro"]) }
		app.previewsBeside = true
		show("one")
		XCTAssertEqual(session.items.last?.preview?.id, "one")
		XCTAssertEqual(session.previewBeside?.id, "one")
		session.togglePreview()
		XCTAssertNil(session.previewBeside)
		show("two")
		XCTAssertNil(session.previewBeside, "A closed preview does not come back by itself")
		session.togglePreview()
		XCTAssertEqual(session.previewBeside?.id, "two")
		session.apply(["type": "harness.preview_ended", "preview": "two"])
		XCTAssertNil(session.preview)
		XCTAssertNil(session.previewBeside)
		show("three")
		session.apply(["type": "harness.mac", "state": "stopped"])
		XCTAssertNil(session.preview)
		session.apply(["type": "harness.caught_up", "mac": "ready", "preview": ["preview": "four", "kind": "mac", "name": "Notes"]])
		XCTAssertEqual(session.preview?.kind, .mac)
		// A web app runs in the workspace, so the Mac takes only its own app along.
		session.apply(["type": "harness.preview", "preview": "five", "kind": "web", "name": "Garden"])
		session.apply(["type": "harness.mac", "state": "stopped"])
		session.apply(["type": "harness.preview_ended", "preview": "four"])
		XCTAssertEqual(session.previewBeside?.id, "five")
		// Nobody asked to see that a workspace is asleep. What is shown next opens again.
		session.apply(["type": "harness.caught_up", "preview": ["preview": "six", "kind": "web", "name": "Garden", "asleep": true]])
		XCTAssertEqual(session.preview?.id, "six")
		XCTAssertNil(session.previewBeside)
		show("seven")
		XCTAssertEqual(session.previewBeside?.id, "seven")
		// Without room it is a sheet, which only the person opens.
		app.previewsBeside = false
		XCTAssertNil(session.previewBeside)
		XCTAssertNil(app.sheet)
		session.togglePreview()
		XCTAssertEqual(app.sheet, .preview)
	}

	func testMacViewerKeepsTheSignInInAHostOnlyCookieAndNavigationOnOrigin() async throws {
		let api = API(base: URL(string: "https://example.com:8443")!, token: "demo")
		let viewer = try XCTUnwrap(MacViewer(api: api, session: "s-flaky"))
		XCTAssertEqual(viewer.url.absoluteString, "https://example.com:8443/mac.html#s-flaky")
		XCTAssertEqual(MacViewer(api: api, session: "s-flaky", page: "preview.html")?.url.absoluteString, "https://example.com:8443/preview.html#s-flaky")
		XCTAssertEqual(viewer.cookie.name, "__Host-th-session")
		XCTAssertEqual(viewer.cookie.domain, "example.com")
		XCTAssertEqual(viewer.cookie.path, "/")
		XCTAssertEqual(viewer.cookie.value, "demo")
		XCTAssertTrue(viewer.cookie.isSecure && viewer.cookie.isHTTPOnly)
		XCTAssertTrue(viewer.allows(viewer.url))
		XCTAssertFalse(viewer.allows(URL(string: "http://example.com:8443/")))
		XCTAssertFalse(viewer.allows(URL(string: "https://example.com/")))
		XCTAssertFalse(viewer.allows(URL(string: "https://other.example.com:8443/")))
		// Only a web app goes to other origins, in the page's frame or in its place.
		let other = URL(string: "https://p1.example.com/")
		XCTAssertFalse(viewer.allows(other, inFrame: true))
		let web = try XCTUnwrap(MacViewer(api: api, session: "s-flaky", page: "web-preview", framesApp: true))
		XCTAssertEqual(web.url.absoluteString, "https://example.com:8443/web-preview#s-flaky")
		XCTAssertTrue(web.allows(other, inFrame: true))
		XCTAssertTrue(web.allows(other))
		XCTAssertFalse(web.allows(URL(string: "file:///etc/hosts")))
	}

	func testSessionLinkWaitsForLaunchAndSignInAndSupersedesRestore() async {
		let app = await TestApp.make(["signed-out"])
		app.defaults.set("s-nightly", forKey: "open")
		XCTAssertTrue(app.openLink(DEFAULT_SERVER.appending(path: "s/s-flaky")))
		XCTAssertTrue(app.openLink(DEFAULT_SERVER.appending(path: "s/t-audit")))
		XCTAssertNil(app.shown)
		await app.signIn(with: "github")
		XCTAssertEqual(app.shown, "t-audit")
		XCTAssertEqual(app.moves, 1)
		XCTAssertFalse(app.canGoBack)
	}

	func testSessionLinksStayOnThisServerAndPreserveHistory() async {
		let app = await TestApp.make()
		app.open("s-nightly")
		app.sheet = .plans
		for url in ["https://other.example/s/s-flaky", "tinyharness://oauth?code=abc",
		            "https://user@SERVER/s/s-flaky", "http://SERVER/s/s-flaky", "https://SERVER:4000/s/s-flaky",
		            "https://SERVER/auth/native", "https://SERVER/s/", "https://SERVER/s/a/b",
		            "https://SERVER/s/a%2Fb", "tinyharness-session://other.example/s/s-flaky"] {
			XCTAssertFalse(app.openLink(URL(string: url.replacingOccurrences(of: "SERVER", with: DEFAULT_SERVER.host()!))!), url)
		}
		XCTAssertFalse(app.openLink(app.browserAddress("s-flaky")))
		XCTAssertEqual(app.sheet, .plans)
		XCTAssertTrue(app.openLink(URL(string: "tinyharness-session://\(DEFAULT_SERVER.host()!)/s/s-flaky")!))
		XCTAssertNil(app.sheet)
		XCTAssertEqual(app.shown, "s-flaky")
		app.goBack()
		XCTAssertEqual(app.shown, "s-nightly")
	}

	func testSessionLinkRefreshesForNewSlackSessionsAndHandlesMissingOnes() async {
		let app = await TestApp.make()
		app.sessions.removeAll { $0.id == "s-flaky" }
		XCTAssertTrue(app.openLink(URL(string: "/s/s-flaky?source=slack#reply", relativeTo: DEFAULT_SERVER)!.absoluteURL))
		await TestApp.wait("session refresh") { app.shown == "s-flaky" }
		app.openLink(DEFAULT_SERVER.appending(path: "s/missing"))
		await TestApp.wait("unavailable session") { !self.reported.isEmpty }
		XCTAssertEqual(app.shown, "s-flaky")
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
