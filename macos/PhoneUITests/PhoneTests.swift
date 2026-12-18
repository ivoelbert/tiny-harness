// What a person does on the iPhone, done in the real app: opening and leaving a session, writing to the agent, and
// getting to every place from the list.
import XCTest

final class PhoneTests: PhoneTestCase {
	func testDebugIsHiddenWithoutBillingAccess() {
		launch(state: "no-billing")
		app.buttons["account"].firstMatch.tap()
		appears(button("Connections"), "The account menu")
		XCTAssertFalse(button("Debug").exists)
	}

	func testDebugShowsThePlanWhileUsageIsPending() {
		launch(state: "billing-pending")
		app.buttons["account"].firstMatch.tap()
		button("Debug").tap()
		appears(app.staticTexts["Cloudflare Spend"], "The spend sheet")
		appears(app.staticTexts["Total, Pending"], "No usage reading yet")
		appears(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Workers plan,'")).firstMatch, "The fixed charge")
		button("Done").tap()
		goes(app.staticTexts["Cloudflare Spend"], "The spend sheet")
	}

	func testForkOpensTheReplyAndBackReturnsToTheOriginal() {
		launch(open: "s-hello")
		let fork = button("Fork")
		appears(fork, "Fork beside the reply")
		fork.tap()
		appears(bar("Fork of Say hello"), "The fork")
		appears(transcript("Hello! What should we work on?"), "The inherited reply")
		back()
		appears(bar("Say hello"), "The original session")
		back()
		appears(bar("Sessions"), "The list")
		appears(button("Fork of Say hello"), "The fork’s row")
	}

	func testATapOpensASessionAndBackReturnsToTheList() {
		launch()
		session("s-changelog").tap()
		appears(bar("Summarize the changelog since 2.0"), "The session")
		appears(composer, "The composer")
		// Opening a session to read it leaves the keyboard away.
		XCTAssertFalse(app.keyboards.firstMatch.exists, "The keyboard came up without being asked.")
		back()
		appears(bar("Sessions"), "The list")
		// The same session opens again, and the one before it is not left on top.
		session("s-copy").tap()
		appears(bar("Tighten the landing page copy"), "The second session")
		back()
		appears(bar("Sessions"), "The list")
	}

	func testSendingRunsATurnAndStoppingEndsIt() {
		launch()
		session("s-copy").tap()
		appears(composer, "The composer")
		composer.tap()
		composer.typeText("Check the tests")
		holds(composer, "Check the tests")
		act.tap()
		appears(transcript("You wrote: Check the tests"), "The agent's reply")
		appears(app.descendants(matching: .any)["turn-end"].firstMatch, "The turn's end")
		XCTAssertEqual(composer.value as? String ?? "", "", "The composer kept the words it sent.")

		composer.tap()
		composer.typeText("A slow one")
		holds(composer, "A slow one")
		act.tap()
		appears(app.descendants(matching: .any)["status"].firstMatch, "The running turn")
		XCTAssertEqual(act.label, "Stop")
		act.tap()
		appears(app.descendants(matching: .any)["turn-stopped"].firstMatch, "The stopped turn")
		XCTAssertEqual(act.label, "Send")
	}

	func testANewSessionOpensReadyToWriteInAndJoinsTheList() {
		launch()
		app.buttons["new-session"].firstMatch.tap()
		appears(bar("New Session"), "The new session")
		appears(app.keyboards.firstMatch, "The keyboard")
		composer.typeText("Start something")
		holds(composer, "Start something")
		act.tap()
		appears(transcript("You wrote: Start something"), "The agent's reply")
		// The screen stays the same one while the session gets its id, and Back goes to a list that holds it.
		back()
		appears(bar("Sessions"), "The list")
		appears(app.staticTexts["Start something"].firstMatch, "The new session's row")
	}

	func testProjectsAndSchedulesOpenFromTheListAndASessionOpensFromItsProject() {
		launch()
		button("Projects").tap()
		appears(bar("Projects"), "The projects")
		app.buttons["project-p-site"].firstMatch.tap()
		appears(bar("Website"), "The project")
		button("Screenshot the pricing page").tap()
		appears(bar("Screenshot the pricing page"), "The project's session")
		back()
		appears(bar("Website"), "The project")
		back()
		appears(bar("Projects"), "The projects")
		back()
		appears(bar("Sessions"), "The list")
		button("Schedules").tap()
		appears(bar("Schedules"), "The calendar")
		appears(app.descendants(matching: .any)["agenda"].firstMatch, "The calendar's list")
	}

	func testScheduledRunOpensFromTheSessionsList() {
		launch()
		app.swipeUp()
		XCTAssertFalse(session("r-nightly").exists)
		button("Scheduled Runs").tap()
		app.swipeUp()
		appears(session("r-nightly"), "The schedule's session")
		session("r-nightly").tap()
		appears(bar("Check dependencies for updates"), "The run")
	}

	func testTheSchedulePromptStartsFolded() {
		launch(more: ["TH_DEMO_SHEET": "schedule"])
		appears(button("Prompt"), "The prompt disclosure")
		let prompt = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "npm outdated")).firstMatch
		XCTAssertFalse(prompt.exists)
		button("Prompt").tap()
		appears(prompt, "The saved prompt")
	}

	func testProjectChannelsReuseTheSlackWorkspace() {
		launch()
		button("Projects").tap()
		app.buttons["project-p-site"].firstMatch.tap()
		appears(bar("Website"), "The project")
		button("Channels").tap()
		let choose = app.buttons["choose-T1"].firstMatch
		appears(choose, "The workspace already authorized in another project")
		choose.tap()
		let channel = app.switches["channel-C1"].firstMatch
		appears(channel, "The channel picker")
		// SwiftUI exposes the entire row as a switch, but only the trailing control toggles it.
		channel.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
		XCTAssertEqual(channel.value as? String, "1")
		app.buttons["channels-done"].firstMatch.tap()
		goes(channel, "The picker")
		appears(app.staticTexts["#design"].firstMatch, "The channel connected to Website")
	}

	func testTheKeyboardLeavesTheEndOfTheConversationInView() {
		launch(open: "s-flaky")
		let end = transcript("Pull request #447 is open.")
		appears(end, "The end of the conversation")
		composer.tap()
		appears(app.keyboards.firstMatch, "The keyboard")
		// The composer rose with the keyboard, and the last reply rose with it instead of staying under it.
		let above = XCTNSPredicateExpectation(predicate: NSPredicate { [composer] _, _ in end.exists && end.frame.maxY <= composer.frame.minY && end.frame.minY > 100 }, object: nil)
		XCTAssertEqual(XCTWaiter().wait(for: [above], timeout: 5), .completed, "The last reply is at \(end.frame), and the composer at \(composer.frame).")
	}

	func testAThreadOpensFromTheConversationAndBackReturnsToIt() {
		launch(open: "s-flaky")
		appears(bar("Fix the flaky checkout test"), "The session")
		let summary = button("1 command · 1 GitHub call · 1 thread")
		appears(summary, "The folded steps")
		XCTAssertFalse(button("Commit and push the fix").exists)
		XCTAssertGreaterThanOrEqual(summary.frame.height, 44)
		summary.tap()
		// A row a finger acts on is as tall as a finger needs.
		XCTAssertGreaterThanOrEqual(button("Commit and push the fix").frame.height, 44)
		app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Threads")).firstMatch.tap()
		let thread = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Audit retry call sites")).firstMatch
		appears(thread, "The thread's row")
		thread.tap()
		appears(bar("Audit retry call sites"), "The thread")
		back()
		appears(bar("Fix the flaky checkout test"), "The session")
	}

	func testRenamingAsksForTheNameAndDeletingAsksFirst() {
		launch()
		session("s-copy").press(forDuration: 1)
		button("Rename").tap()
		let alert = app.alerts["Rename Session"]
		appears(alert, "The rename alert")
		// The alert opens with the keyboard in its field, after the name.
		alert.textFields.firstMatch.typeText(" again")
		holds(alert.textFields.firstMatch, "copy again")
		alert.buttons["Rename"].tap()
		appears(app.staticTexts["Tighten the landing page copy again"].firstMatch, "The new name")

		session("s-copy").swipeLeft()
		button("Archive").tap()
		goes(session("s-copy"), "The session in the collapsed archive")
		app.swipeUp()
		button("Archived").tap()
		appears(session("s-copy"), "The archived session")
		// Expanding adds the last row under the floating Find field.
		app.swipeUp()
		session("s-copy").press(forDuration: 1)
		button("Delete Session").tap()
		let sure = app.alerts.firstMatch
		appears(sure, "The question")
		sure.buttons["Cancel"].tap()
		goes(sure, "The question")
		XCTAssertTrue(session("s-copy").exists, "Cancel deleted the session.")
		session("s-copy").press(forDuration: 1)
		button("Delete Session").tap()
		app.alerts.firstMatch.buttons["Delete Session"].tap()
		goes(session("s-copy"), "The deleted session")
	}

	func testDeletingTheOpenSessionReturnsToTheList() {
		launch()
		session("s-pricing").tap()
		appears(bar("Screenshot the pricing page"), "The session")
		app.navigationBars.buttons["Session"].firstMatch.tap()
		button("Archive Session").tap()
		appears(button("Restore Session"), "Restore in place of the composer")
		goes(composer, "The composer")
		app.navigationBars.buttons["Session"].firstMatch.tap()
		button("Delete Session").tap()
		app.alerts.firstMatch.buttons["Delete Session"].tap()
		appears(bar("Sessions"), "The list")
		goes(session("s-pricing"), "The deleted session")
	}

	func testANewProjectOpensWithTheKeyboardInItsNameAndStartsASessionThere() {
		launch()
		button("Projects").tap()
		app.buttons["new-project"].firstMatch.tap()
		appears(app.navigationBars["New Project"], "The sheet")
		appears(app.keyboards.firstMatch, "The keyboard")
		app.typeText("Field notes")
		holds(app.textFields["project-name"], "Field notes")
		app.navigationBars["New Project"].buttons["Create"].tap()
		appears(bar("New Session"), "The new project's first session")
		back()
		appears(bar("Projects"), "The projects")
		appears(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Field notes")).firstMatch, "The new project's row")
	}

	func testTheModelMenuOpensOverTheComposerAndChooses() {
		launch(open: "s-long-title")
		appears(composer, "The composer")
		let chip = app.buttons["model"].firstMatch
		chip.tap()
		let sonnet = button("Sonnet")
		appears(sonnet, "The menu")
		// The menu is whole and above its chip, not squeezed under it at the foot of the screen.
		XCTAssertLessThan(sonnet.frame.maxY, chip.frame.minY)
		XCTAssertGreaterThan(sonnet.frame.height, 30)
		sonnet.tap()
		XCTAssertTrue(chip.label.contains("Sonnet"), "The chip reads “\(chip.label)”.")
	}

	func testChatGPTReconnectAndModelChoice() {
		launch(state: "codex-ended,no-claude,gemini")
		app.buttons["account"].firstMatch.tap()
		button("Reconnect ChatGPT").tap()
		appears(button("Copy Command"), "The Cloudflare command")
		button("Check Connection").tap()
		appears(app.staticTexts["ChatGPT Is Connected"], "The reconnected plan")
		app.buttons["Done"].firstMatch.tap()
		app.buttons["new-session"].firstMatch.tap()
		let chip = app.buttons["model"].firstMatch
		appears(chip, "The model menu")
		chip.tap()
		appears(button("Max"), "The effort scale")
		XCTAssertTrue(app.buttons["opus"].firstMatch.isHittable)
		XCTAssertLessThan(button("Max").frame.maxY, chip.frame.minY)
		app.buttons["gpt-6.2-sol"].firstMatch.tap()
		button("Max").tap()
		XCTAssertTrue(chip.label.contains("GPT-6.2 Sol"), chip.label)
		XCTAssertTrue(chip.label.contains("Max"), chip.label)
	}

	func testGeminiPlanAndNeonEffort() {
		launch(state: "gemini,no-claude")
		app.buttons["account"].firstMatch.tap()
		button("Gemini Plan").tap()
		appears(app.staticTexts["Gemini Is Connected"], "The Google plan")
		app.buttons["Done"].firstMatch.tap()
		app.buttons["new-session"].firstMatch.tap()
		let chip = app.buttons["model"].firstMatch
		appears(chip, "The model menu")
		chip.tap()
		app.buttons["neon"].firstMatch.tap()
		XCTAssertFalse(app.buttons["Max"].exists)
		button("Extra high").tap()
		XCTAssertTrue(chip.label.contains("Gemini 4 Neon"), chip.label)
		XCTAssertTrue(chip.label.contains("Extra high"), chip.label)
	}

	func testGeminiReconnectWaitsForConsentAndDisconnectAsksFirst() {
		launch(state: "gemini-ended")
		app.buttons["account"].firstMatch.tap()
		button("Reconnect Gemini").tap()
		let code = app.textFields["gemini-code"]
		appears(code, "The Google code field")
		XCTAssertFalse(code.isEnabled)
		button("Start Sign-In").tap()
		code.tap()
		code.typeText("demo-code\n")
		appears(app.staticTexts["Gemini Is Connected"], "The reconnected plan")
		button("Disconnect").tap()
		app.alerts.buttons["Disconnect"].firstMatch.tap()
		goes(app.staticTexts["Gemini Is Connected"], "The plan sheet")
		app.buttons["account"].firstMatch.tap()
		appears(button("Connect Gemini"), "Sign-in after disconnecting")
	}

	func testWithoutAPlanTheListOffersToConnectAndTheSheetCloses() {
		launch(state: "no-claude")
		app.buttons["connect-claude"].firstMatch.tap()
		appears(app.textFields["claude-code"], "The code field")
		app.buttons["Not Now"].firstMatch.tap()
		goes(app.textFields["claude-code"], "The sheet")
	}

	func testSigningInOpensTheList() {
		launch(state: "signed-out")
		app.buttons["Continue with GitHub"].firstMatch.tap()
		appears(bar("Sessions"), "The list of sessions")
	}
}
