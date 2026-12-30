// Workflows: what the Worker answers is read whole, a run lights the way it went, and what waits for the person is
// counted until they answered it.
import XCTest

@MainActor
final class WorkflowTests: XCTestCase {
	func testARunLightsOnlyTheWayItWent() async throws {
		let app = await TestApp.make()
		let sort = try XCTUnwrap(app.workflows.ready.first { $0.name == "Sort new issues" })
		let steps = try XCTUnwrap(sort.settings?.steps), run = try XCTUnwrap(sort.runs?.first)
		let light = FlowLight(steps, run)
		XCTAssertEqual(["s1", "s2", "s3", "s5"].map(light.state), [.done, .done, .off, .done])
		XCTAssertEqual([0, 1, 2].map { light.took("s1", $0) }, [true, false, false])
		XCTAssertTrue(light.wentOn("s1"))
		XCTAssertFalse(FlowLight(steps, nil).isLit)

		// The last run of this one failed at a step that repeats, and its first is still to come after it.
		let update = try XCTUnwrap(app.workflows.ready.first { $0.name == "Update dependencies" })
		let failed = FlowLight(try XCTUnwrap(update.settings?.steps), update.runs?.first)
		XCTAssertEqual(["s1", "s2", "s4", "s7"].map(failed.state), [.done, .done, .failed, .ahead])
	}

	func testWhatWaitsIsCountedUntilThePersonAnswers() async throws {
		let app = await TestApp.make(["flows"])
		XCTAssertEqual(app.workflows.needs.map(\.title).sorted(), ["Should this go out?", "Start “Answer bug reports”?", "Update dependencies stopped halfway"])
		// Only what has a time is on the calendar, and no workflow waits there.
		XCTAssertEqual(app.schedules.all.filter(\.isWorkflow).map(\.name), ["Update dependencies", "Changelog"])
		XCTAssertFalse(app.schedules.waiting.contains(where: \.isWorkflow))

		app.open("s-flow")
		await TestApp.wait("the question") { app.current.ready }
		func question() -> FlowQuestion? { app.current.items.compactMap { if case .question(let question) = $0.flow { question } else { nil } }.last }
		XCTAssertFalse(app.current.running)
		let first = try XCTUnwrap(question())
		await app.current.answer(first, "Change something", note: "Leave out dictation")
		await TestApp.wait("the next question") { question()?.request != first.request }
		await app.current.answer(try XCTUnwrap(question()), "Post it")
		await TestApp.wait("the end") { app.current.items.last?.kind == .end }
		XCTAssertEqual(app.current.items.last?.text, "Done · Post it")
		XCTAssertFalse(app.workflows.needs.contains { $0.title == "Should this go out?" })

		app.open("s-stuck")
		await TestApp.wait("the failed run") { app.current.ready }
		XCTAssertEqual(app.current.items.last?.flow, .again)
		await app.current.tryAgain()
		await TestApp.wait("the rest of the run") { app.current.items.last?.kind == .end }
		XCTAssertFalse(app.current.items.contains { $0.flow == .again })
	}

	func testAProposedWorkflowStartsAndSwitchesOffWithoutTheCalendar() async throws {
		let app = await TestApp.make(["flows"])
		app.open("s-propose")
		await TestApp.wait("the card") { app.current.ready }
		let info = try XCTUnwrap(app.current.items.compactMap(\.proposal).first)
		XCTAssertEqual(info.steps?.every.count, 7)
		await app.schedules.answer(info, start: true)
		XCTAssertEqual(app.schedules.status(of: info), .started)
		XCTAssertFalse(app.schedules.all.contains { $0.id == info.schedule })
		await app.schedules.setOn(info.schedule, false)
		let off = try XCTUnwrap(app.workflows.byId(info.schedule)?.settings)
		XCTAssertFalse(off.on)
		XCTAssertEqual(off.repeat.event, "issue_labeled")
		app.openSchedule(info.schedule)
		XCTAssertEqual(app.place, .workflow(info.schedule))
	}

	func testDescribingANewWorkflowSendsItAndKeepsTheDraftInItsProject() async throws {
		let app = await TestApp.make()
		app.fresh("p-harness", carry: false)
		app.current.draft = "Half a thought"
		app.show(.workflows)
		let workflows = app.workflows!
		XCTAssertEqual(workflows.target, "p-harness")
		await workflows.make()
		XCTAssertEqual(app.place, .workflows, "Nothing was written.")

		workflows.describe()
		workflows.target = nil
		XCTAssertNil(workflows.target, "No project is a choice too.")
		workflows.target = "p-harness"
		workflows.idea = " every Friday, write the release notes "
		await workflows.make()
		await TestApp.wait("the session") { app.shown != nil }
		XCTAssertEqual(app.current.items.first?.text, "Make a workflow: every Friday, write the release notes")
		XCTAssertEqual(app.current.projectId, "p-harness")
		XCTAssertEqual(workflows.idea, "")
		XCTAssertFalse(workflows.describing)
		app.fresh("p-harness", carry: false)
		XCTAssertEqual(app.current.draft, "Half a thought")
	}

	func testANewWorkflowWaitsForAPlan() async throws {
		let app = await TestApp.make(["no-claude"])
		app.show(.workflows)
		app.workflows.idea = "every Friday, write the release notes"
		await app.workflows.make()
		XCTAssertEqual(app.place, .workflows)
		XCTAssertNotNil(app.sheet)
		XCTAssertEqual(app.workflows.idea, "every Friday, write the release notes")
	}

	func testChangingAWorkflowKeepsTheDraftInItsProject() async throws {
		let app = await TestApp.make()
		app.fresh("p-harness", carry: false)
		app.current.draft = "Half a thought"
		let id = try XCTUnwrap(app.workflows.ready.first?.id)
		app.showWorkflow(id)
		let sent = await app.workflows.ask(id, "ask me first")
		XCTAssertTrue(sent)
		await TestApp.wait("the session") { app.shown != nil }
		XCTAssertEqual(app.current.items.first?.text, "Change the workflow “Sort new issues”: ask me first")
		app.fresh("p-harness", carry: false)
		XCTAssertEqual(app.current.draft, "Half a thought")
	}
}
