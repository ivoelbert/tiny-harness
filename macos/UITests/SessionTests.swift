// The window, its sidebar, and a session: what the pointer and the keyboard do.
import XCTest

final class SessionTests: AppTestCase {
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

	func testDeletingAsksFirst() {
		launch()
		sidebar("Say hello").rightClick()
		app.outlines.menuItems["Delete Session…"].click()
		let cancel = app.sheets.buttons["Cancel"]
		appears(cancel, "The question")
		cancel.click()
		XCTAssertTrue(sidebar("Say hello").exists)

		sidebar("Say hello").rightClick()
		app.outlines.menuItems["Delete Session…"].click()
		let delete = app.sheets.buttons["Delete Session"]
		appears(delete, "The question")
		delete.click()
		goes(sidebar("Say hello"), "The deleted session's row")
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
