// The window, its sidebar, and a session: what the pointer and the keyboard do.
import XCTest

final class SessionTests: AppTestCase {
	func testForkOpensTheReplyInANewSessionAndBackKeepsTheDraft() {
		launch(open: "s-hello", size: "760x620")
		composer.click()
		app.typeText("Work on the PR")
		let fork = app.buttons["Fork"]
		appears(fork, "Fork beside the reply")
		fork.click()
		titled("Fork of Say hello")
		appears(transcript("Hello! What should we work on?"), "The inherited reply")
		XCTAssertEqual(composer.value as? String, "")
		app.typeKey("[", modifierFlags: .command)
		titled("Say hello")
		XCTAssertEqual(composer.value as? String, "Work on the PR")
	}

	func testAClickOpensASessionAndTheArrowKeysWalkTheList() {
		launch()
		sidebar("Say hello").click()
		titled("Say hello")
		appears(transcript("Hello! What should we work on?"), "The session's reply")
		// The list keeps the keyboard after a click, so the arrows move through it, opening each session passed.
		app.typeKey(.upArrow, modifierFlags: [])
		titled("Count last week’s signups in the warehouse")
		app.typeKey(.downArrow, modifierFlags: [])
		titled("Say hello")
	}

	func testReturnOnASessionGoesOnToWriteInIt() {
		launch()
		sidebar("Say hello").click()
		titled("Say hello")
		app.typeKey(.return, modifierFlags: [])
		app.typeText("typed without clicking")
		XCTAssertEqual(composer.value as? String, "typed without clicking")
	}

	func testSendingRunsATurnAndStoppingEndsIt() {
		launch()
		sidebar("Say hello").click()
		titled("Say hello")
		composer.click()
		XCTAssertFalse(act.isEnabled, "Send is offered with nothing written.")
		app.typeText("slow run")
		XCTAssertEqual(act.label, "Send")
		XCTAssertTrue(act.isEnabled)
		app.typeKey(.return, modifierFlags: [])
		// The message moves to the conversation at once, and the one button turns into Stop.
		appears(transcript("slow run"), "The message")
		XCTAssertEqual(composer.value as? String, "")
		appears(app.buttons["Stop"], "Stop")
		appears(app.descendants(matching: .any)["status"], "The running turn's status")
		act.click()
		appears(app.descendants(matching: .any)["turn-stopped"], "The mark of a stopped turn")
		XCTAssertEqual(act.label, "Send")

		// Shift-Return is a new line, and Return sends.
		composer.click()
		app.typeText("first line")
		app.typeKey(.return, modifierFlags: .shift)
		app.typeText("second line")
		XCTAssertEqual(composer.value as? String, "first line\nsecond line")
		app.typeKey(.return, modifierFlags: [])
		appears(transcript("You wrote: first line"), "The reply", timeout: 10)
	}

	func testQueueAndReturnLeaveStopInPlaceAndCommandPeriodClearsTheQueue() {
		launch(open: "t-docs", size: "760x620")
		appears(app.buttons["Stop"], "The running thread's Stop button")
		let queue = app.buttons["Queue"]
		XCTAssertFalse(queue.exists)
		composer.click()
		app.typeText("Check the examples")
		appears(queue, "Queue next to Stop")
		XCTAssertEqual(act.label, "Stop")
		app.typeKey(.return, modifierFlags: [])
		let first = app.buttons["Remove from queue: Check the examples"]
		appears(first, "The first follow-up")
		XCTAssertEqual(composer.value as? String, "")
		XCTAssertFalse(queue.exists)
		app.typeText("Review the docs")
		queue.click()
		let second = app.buttons["Remove from queue: Review the docs"]
		appears(second, "The second follow-up")
		first.click()
		goes(first, "The cancelled message")
		XCTAssertTrue(second.exists)
		XCTAssertEqual(act.label, "Stop")
		app.typeKey(".", modifierFlags: .command)
		appears(app.descendants(matching: .any)["turn-stopped"], "The stopped thread")
		goes(second, "The remaining follow-up")
		XCTAssertEqual(act.label, "Send")
	}

	// ---- A long transcript, which draws only the rows near the screen ----

	// The first text of the transcript whose top edge is on show, and where that edge is on the screen.
	private func reading() -> (text: String, top: CGFloat)? {
		let area = window.frame
		for view in app.textViews.allElementsBoundByIndex where view.identifier != "composer" {
			let top = view.frame.minY
			if let text = view.value as? String, !text.isEmpty, top > area.minY + 80, top < area.maxY - 220 { return (text, top) }
		}
		return nil
	}

	func testComingBackToASessionShowsWhereItWasBeingRead() {
		launch(open: "s-long")
		titled("Find what makes each request slow")
		let newest = transcript("make the change for part 12.")
		appears(newest, "The end of the session")
		scrollTranscript(by: 2600)
		XCTAssertFalse(newest.exists && newest.isHittable, "The transcript did not scroll.")
		guard let left = reading() else { return XCTFail("No text is on show.") }

		sidebar("Say hello").click()
		titled("Say hello")
		sidebar("Find what makes each request slow").click()
		titled("Find what makes each request slow")
		let again = app.textViews.matching(NSPredicate(format: "value == %@", left.text)).firstMatch
		appears(again, "The text that was being read")
		let inPlace = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in abs(again.frame.minY - left.top) <= 2 }, object: nil)
		XCTAssertEqual(XCTWaiter().wait(for: [inPlace], timeout: 5), .completed, "The text left at \(left.top) came back at \(again.frame.minY).")
	}

	func testAStepThatWasOpenedIsStillOpenAfterScrollingFarAway() {
		launch(open: "s-long")
		titled("Find what makes each request slow")
		appears(transcript("make the change for part 12."), "The end of the session")
		scrollTranscript(by: 500)
		// Each part of the session checks the history once. The last of those rows is in the last part.
		let rows = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Check the history"))
		XCTAssertFalse(rows.firstMatch.exists)
		let summaries = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "5 commands"))
		appears(summaries.firstMatch, "The folded steps")
		summaries.allElementsBoundByIndex.last!.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.5)).click()
		appears(rows.firstMatch, "A step")
		rows.allElementsBoundByIndex.last!.click()
		let command = transcript("git log --oneline -8 -- src/health.ts")
		appears(command, "The step's command")

		// To the start of the session, which is far enough that the row is no longer drawn.
		let start = transcript("Part 1: find out why the router is slow")
		for _ in 0 ..< 12 where !start.exists { scrollTranscript(by: 9000) }
		appears(start, "The start of the session")
		app.buttons["Scroll to the newest"].click()
		appears(transcript("make the change for part 12."), "The end of the session")
		scrollTranscript(by: 500)
		appears(command, "The command of the step that was opened")
	}

	func testCommandNStartsANewSessionReadyToWriteIn() {
		launch(open: "s-hello")
		titled("Say hello")
		app.typeKey("n", modifierFlags: .command)
		titled("New Session")
		app.typeText("a new idea")
		XCTAssertEqual(composer.value as? String, "a new idea")
		// The first message names the session, and the list shows it.
		app.typeKey(.return, modifierFlags: [])
		titled("a new idea", timeout: 10)
		appears(sidebar("a new idea"), "The new session's row")
	}

	func testCommandKFindsASessionAndReturnGoesOnToWriteInIt() {
		launch()
		app.typeKey("k", modifierFlags: .command)
		app.typeText("pricing")
		appears(sidebar("Screenshot the pricing page"), "The match")
		XCTAssertFalse(sidebar("Say hello").exists, "A session that does not match is still listed.")
		app.typeKey(.return, modifierFlags: [])
		titled("Screenshot the pricing page")
		// The list of sessions is back, and the keyboard is in the session found.
		appears(sidebar("Say hello"), "The list of sessions")
		XCTAssertEqual(find.value as? String, "")
		app.typeText("next")
		XCTAssertEqual(composer.value as? String, "next")
	}

	func testTheArrowsWalkFromFindThroughItsMatches() {
		launch()
		app.typeKey("k", modifierFlags: .command)
		app.typeText("retry")
		appears(sidebar("Update the retry docs"), "The matches")
		app.typeKey(.downArrow, modifierFlags: [])
		titled("Audit retry call sites")
		app.typeKey(.downArrow, modifierFlags: [])
		titled("Update the retry docs")
		// The words stay while the matches are walked, and Esc in the field clears them.
		XCTAssertEqual(find.value as? String, "retry")
		find.click()
		app.typeKey(.escape, modifierFlags: [])
		appears(sidebar("Say hello"), "The list of sessions")
	}

	func testFindSaysWhenNothingMatches() {
		launch()
		find.click()
		app.typeText("zebra")
		appears(sidebar("No matches. Try another name."), "The empty answer")
		app.typeKey(.return, modifierFlags: [])
		titled("New Session")
	}

	func testBackAndForwardReturnToWhereTheWindowWas() {
		launch(open: "s-hello")
		titled("Say hello")
		sidebar("Projects").click()
		titled("Projects")
		app.buttons["project-p-site"].click()
		titled("Website")
		app.typeKey("[", modifierFlags: .command)
		titled("Projects")
		toolbar("Back").click()
		titled("Say hello")
		toolbar("Forward").click()
		titled("Projects")
	}

	func testRenamingInTheListSavesOnReturnAndKeepsTheNameOnEscape() {
		launch()
		sidebar("Say hello").rightClick()
		app.outlines.menuItems["Rename"].click()
		let field = app.textFields["rename"]
		appears(field, "The name's field")
		app.typeKey("a", modifierFlags: .command)
		app.typeText("Greetings\r")
		appears(sidebar("Greetings"), "The new name")

		sidebar("Greetings").rightClick()
		app.outlines.menuItems["Rename"].click()
		appears(field, "The name's field")
		app.typeKey("a", modifierFlags: .command)
		app.typeText("Thrown away")
		app.typeKey(.escape, modifierFlags: [])
		goes(field, "The name's field")
		XCTAssertTrue(sidebar("Greetings").exists)
	}

	func testArchivingLeavesTheConversationReadableAndRestoresTheDraft() {
		launch(open: "s-hello", size: "760x620")
		composer.click()
		app.typeText("Keep this draft")
		sidebar("Say hello").rightClick()
		app.outlines.menuItems["Archive Session"].click()
		goes(sidebar("Say hello"), "The row in the collapsed archive")
		goes(composer, "The composer")
		appears(transcript("Hello! What should we work on?"), "The archived reply")
		app.buttons["Restore Session"].click()
		appears(sidebar("Say hello"), "The restored row")
		appears(composer, "The composer")
		XCTAssertEqual(composer.value as? String, "Keep this draft")
	}

	func testDeletingAsksFirst() {
		launch(state: "archived", open: "s-hello")
		appears(app.buttons["Restore Session"], "The archived session")
		menu("Session", "Delete Session…")
		let cancel = app.sheets.buttons["Cancel"]
		appears(cancel, "The question")
		cancel.click()
		titled("Say hello")

		menu("Session", "Delete Session…")
		let delete = app.sheets.buttons["Delete Session"]
		appears(delete, "The question")
		delete.click()
		titled("New Session")
		goes(app.buttons["Restore Session"], "The archived session")
	}

	func testTheModelMenuChoosesAndClosesOnEscape() {
		launch(open: "s-hello")
		let chip = app.buttons["model"]
		chip.click()
		let sonnet = app.popovers.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Sonnet")).firstMatch
		appears(sonnet, "The menu")
		let place = app.popovers.firstMatch.frame
		sonnet.click()
		XCTAssertTrue(chip.label.contains("Sonnet"), chip.label)
		app.popovers.buttons["Max"].click()
		XCTAssertTrue(chip.label.contains("Max"), chip.label)
		// Each choice changes the chip's width. The menu stays where it is, under the pointer.
		XCTAssertEqual(app.popovers.firstMatch.frame, place)
		app.typeKey(.escape, modifierFlags: [])
		goes(app.popovers.firstMatch, "The menu")
	}

	func testTheConnectionsMenuSwitchesAServerOffAndOpensItsSheet() {
		launch()
		let chip = app.buttons["connections"]
		XCTAssertEqual(chip.label, "3 connections")
		chip.click()
		// Each connection is a real switch, which the Mac reads as a checkbox that is 1 when on.
		let slack = app.popovers.checkBoxes["Slack"]
		appears(slack, "The menu")
		XCTAssertEqual(slack.value as? Int, 1)
		let place = app.popovers.firstMatch.frame
		slack.click()
		// The menu stays open, so several can be switched, and the chip keeps count.
		XCTAssertEqual(slack.value as? Int, 0)
		XCTAssertEqual(chip.label, "2 of 3 connections")
		// The chip grew with its words. The menu stays where it is, under the pointer.
		XCTAssertEqual(app.popovers.firstMatch.frame, place)
		app.popovers.buttons["Manage connections"].click()
		goes(app.popovers.firstMatch, "The menu")
		appears(app.sheets.staticTexts["Account Connections"], "The connections sheet")
	}

	func testWithoutAPlanSendingOpensClaudeAndKeepsTheWords() {
		launch(state: "no-claude")
		appears(app.descendants(matching: .any)["connect-card"], "The card that offers to connect")
		composer.click()
		app.typeText("hello\r")
		appears(app.sheets.firstMatch, "The Claude sheet")
		appears(app.sheets.staticTexts["Connect Your Claude Plan"], "The sheet's heading")
		app.typeKey(.escape, modifierFlags: [])
		goes(app.sheets.firstMatch, "The Claude sheet")
		XCTAssertEqual(composer.value as? String, "hello")
	}
}
