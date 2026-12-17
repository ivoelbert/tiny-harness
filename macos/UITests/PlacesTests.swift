// Signing in, the sheets, projects, and the calendar.
import XCTest

final class PlacesTests: AppTestCase {
	func testSigningInOpensTheWindow() {
		launch(state: "signed-out")
		let github = app.buttons["Continue with GitHub"]
		appears(github, "The way in")
		XCTAssertTrue(app.buttons["Continue with Google"].exists)
		github.click()
		appears(sidebar("Projects"), "The signed-in window", timeout: 10)
		menu("tiny-harness", "Sign Out")
		appears(app.buttons["Continue with GitHub"], "Signing in again")
	}

	func testUpdatingShowsDownloadProgressThenInstallation() throws {
		launch(size: "760x620", more: ["TH_DEMO_UPDATE": "1"])
		let update = app.buttons["Update tiny-harness"]
		appears(update, "The available update")
		update.click()
		let download = app.progressIndicators["Downloading"]
		appears(download, "Download progress")
		let start = try XCTUnwrap(download.value as? Double)
		XCTAssertFalse(update.exists)
		let advanced = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value > %f", start), object: download)
		XCTAssertEqual(XCTWaiter().wait(for: [advanced], timeout: 3), .completed, "The download did not advance.")
		appears(words("Installing…"), "Installation")
	}

	func testEverySheetClosesOnEscape() {
		launch()
		for item in ["Claude Plan…", "Connections…", "Debug…"] {
			menu("tiny-harness", item)
			appears(app.sheets.firstMatch, "The sheet of \(item)")
			app.typeKey(.escape, modifierFlags: [])
			goes(app.sheets.firstMatch, "The sheet of \(item)")
		}
		for item in ["New Project…", "New Schedule…"] {
			menu("File", item)
			appears(app.sheets.firstMatch, "The sheet of \(item)")
			app.typeKey(.escape, modifierFlags: [])
			goes(app.sheets.firstMatch, "The sheet of \(item)")
		}
	}

	func testChatGPTConnectionAndModelChoice() {
		launch(state: "no-codex,gemini", size: "760x620")
		menu("tiny-harness", "Connect ChatGPT…")
		let signIn = app.sheets.buttons["Sign In with ChatGPT"]
		appears(signIn, "Browser sign-in")
		XCTAssertFalse(app.sheets.buttons["Copy Command"].exists)
		signIn.click()
		appears(app.sheets.staticTexts["Finish signing in with OpenAI"], "Waiting for the browser")
		appears(app.sheets.staticTexts["ChatGPT Is Connected"], "The connected plan")
		app.sheets.buttons["Done"].click()
		goes(app.sheets.firstMatch, "The ChatGPT sheet")
		let chip = app.buttons["model"]
		chip.click()
		app.popovers.buttons["gpt-6.3-astra"].click()
		app.popovers.buttons["Max"].click()
		XCTAssertTrue(chip.label.contains("GPT-6.3 Astra"), chip.label)
		XCTAssertTrue(chip.label.contains("Max"), chip.label)
	}

	func testChatGPTRetryAfterCloudflareAndCancel() {
		launch(state: "codex-ended,codex-cloudflare", size: "760x520", more: ["TH_DEMO_SHEET": "codex"])
		app.sheets.buttons["Sign In with ChatGPT"].click()
		let retry = app.sheets.buttons["Sign In to Cloudflare"]
		appears(retry, "Cloudflare sign-in")
		retry.click()
		appears(app.sheets.buttons["Reopen Browser"], "The OpenAI link")
		app.sheets.buttons["Cancel"].click()
		goes(app.sheets.firstMatch, "Cancelled sign-in")
		menu("tiny-harness", "Reconnect ChatGPT…")
		appears(app.sheets.buttons["Sign In with ChatGPT"], "A fresh sign-in")
	}

	func testGeminiPlanAndNeonEffort() {
		launch(state: "no-gemini")
		menu("tiny-harness", "Connect Gemini…")
		let code = app.sheets.textFields["gemini-code"]
		appears(code, "The Google code field")
		code.click()
		app.typeText("demo-code\r")
		appears(app.sheets.staticTexts["Gemini Is Connected"], "The connected plan")
		app.sheets.buttons["Done"].click()
		goes(app.sheets.firstMatch, "The Gemini sheet")
		let chip = app.buttons["model"]
		chip.click()
		app.popovers.buttons["Max"].click()
		app.popovers.buttons["neon"].click()
		XCTAssertTrue(chip.label.contains("Gemini 4 Neon"), chip.label)
		XCTAssertTrue(chip.label.contains("Extra high"), chip.label)
		XCTAssertFalse(app.popovers.buttons["Max"].exists)
		app.popovers.buttons["Low"].click()
		app.typeKey(.escape, modifierFlags: [])
		XCTAssertTrue(chip.label.contains("Low"), chip.label)
	}

	func testDebugRetriesTheCloudflareReading() {
		launch(state: "billing-failed")
		app.descendants(matching: .any)["account"].firstMatch.click()
		app.menuItems["Debug…"].firstMatch.click()
		appears(app.sheets.descendants(matching: .any)["sheet-error"], "Why the reading failed")
		app.sheets.buttons["Try Again"].click()
		appears(words("$12.75"), "The total after retrying")
		app.sheets.buttons["Done"].click()
		goes(app.sheets.firstMatch, "Cloudflare spend")
	}

	func testConnectingClaudeWithACode() {
		launch(state: "no-claude")
		menu("tiny-harness", "Connect Claude…")
		let code = app.sheets.textFields["claude-code"]
		appears(code, "The code's field")
		let connect = app.sheets.buttons["Connect"]
		XCTAssertFalse(connect.isEnabled, "Connect is offered with no code.")
		code.click()
		// A code Claude refuses is said in the sheet, which stays open for another.
		app.typeText("wrong\r")
		appears(app.sheets.descendants(matching: .any)["sheet-error"], "Why the code was refused")
		code.click()
		app.typeText("abc123\r")
		appears(app.sheets.staticTexts["Claude Is Connected"], "The connected plan")
		app.sheets.buttons["Done"].click()
		goes(app.sheets.firstMatch, "The sheet")
	}

	func testANewProjectIsMadeWithReturnAndOpensASessionInIt() {
		launch()
		sidebar("Projects").click()
		app.buttons["new-project"].click()
		appears(app.sheets.textFields["project-name"], "The name's field")
		// The name has the keyboard when the sheet opens.
		app.typeText("Field notes\r")
		goes(app.sheets.firstMatch, "The sheet")
		titled("New Session")
		appears(words("Field notes"), "The new project's welcome")
		sidebar("Projects").click()
		appears(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Field notes")).firstMatch, "The project in the directory")
	}

	func testAProjectTakesARepositoryChosenFromGitHub() {
		launch()
		menu("File", "New Project…")
		appears(app.textFields["project-name"], "The name's field")
		app.typeText("Billing")
		app.buttons["choose-repo"].click()
		let search = app.textFields["repo-search"]
		appears(search, "The repository picker")
		appears(app.staticTexts["acme/website"], "The person's repositories")
		// Typing narrows the list, and the arrows walk it from the field.
		app.typeText("acme/b")
		goes(app.staticTexts["acme/website"], "A repository that does not match")
		app.typeKey(.downArrow, modifierFlags: [])
		app.typeKey(.return, modifierFlags: [])
		goes(search, "The picker")
		// The project's sheet is still open, now with the repository.
		appears(app.sheets.staticTexts["acme/billing"], "The chosen repository")
		app.sheets.buttons["Create"].click()
		goes(app.sheets.firstMatch, "The sheet")
		titled("New Session")
		let start = app.buttons["starting-point"]
		appears(start, "Where the new project's sessions start")
		XCTAssertTrue(start.label.contains("acme/billing"), start.label)
	}

	func testAProjectsMachineAndLiteralBashScriptAreSavedBehindTheDisclosure() {
		launch()
		sidebar("Projects").click()
		app.buttons["project-p-site"].click()
		titled("Website")
		let sheet = app.sheets.firstMatch
		let disclosure = sheet.disclosureTriangles.firstMatch
		// Only the leading chevron toggles a native macOS disclosure, not the label beside it.
		let chevron = CGVector(dx: 0.18, dy: 0.5)
		let machine = sheet.popUpButtons["project-machine"]
		let setup = sheet.textViews["project-setup"]
		app.buttons["Settings"].click()
		appears(disclosure, "Machine and Setup")
		XCTAssertFalse(setup.exists)
		disclosure.coordinate(withNormalizedOffset: chevron).click()
		appears(machine, "The machine sizes")
		XCTAssertEqual(machine.value as? String, "2 vCPU · 8 GiB (Default)")
		machine.click()
		app.menuItems["½ vCPU · 4 GiB"].click()
		setup.click()
		app.typeText("echo \"hello\"\rnode --version")
		sheet.buttons["Save"].click()
		goes(sheet, "The project settings")
		app.buttons["Settings"].click()
		appears(disclosure, "Machine and Setup")
		disclosure.coordinate(withNormalizedOffset: chevron).click()
		appears(setup, "The saved script")
		XCTAssertEqual(machine.value as? String, "½ vCPU · 4 GiB")
		XCTAssertEqual(setup.value as? String, "echo \"hello\"\nnode --version")
	}

	func testAProjectsPageOpensItsSessionsAndStartsOneThere() {
		launch()
		sidebar("Projects").click()
		app.buttons["project-p-site"].click()
		titled("Website")
		app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Tighten the landing page copy")).firstMatch.click()
		titled("Tighten the landing page copy")
		toolbar("Back").click()
		titled("Website")
		app.buttons["new-session-here"].click()
		titled("New Session")
		appears(words("Website"), "The project's welcome")
		appears(app.buttons["starting-point"], "Where the session starts")
	}

	func testAddingSlackOpensTheChannelPickerForThisProject() {
		launch(state: "slack-empty", more: ["TH_DEMO_PLACE": "project"])
		titled("harness")
		app.buttons["Channels"].click()
		let add = app.buttons["add-slack"]
		appears(add, "Slack authorization")
		add.click()
		let channel = app.descendants(matching: .any)["channel-C2"].firstMatch
		appears(channel, "The channel picker after authorization")
		channel.click()
		app.buttons["channels-done"].firstMatch.click()
		goes(channel, "The picker")
		appears(app.sheets.staticTexts["#engineering"], "The connected channel")
	}

	func testAddingAServerSaysWhatIsMissingThenSavesIt() {
		launch()
		menu("tiny-harness", "Connections…")
		let sheet = app.sheets.firstMatch
		appears(sheet.staticTexts["GitHub"], "The built-in services")
		sheet.buttons["add-server"].click()
		let save = sheet.buttons["save-server"]
		appears(save, "The form")
		save.click()
		appears(sheet.descendants(matching: .any)["sheet-error"], "What is missing")
		sheet.textFields["server-url"].click()
		app.typeText("https://mcp.tracker.example/mcp")
		// The name is taken from the address.
		XCTAssertEqual(sheet.textFields["server-name"].value as? String, "Tracker")
		save.click()
		appears(sheet.staticTexts["Tracker"], "The saved server")
	}

	func testTheCalendarTurnsItsMonthsAndListsItsDays() {
		launch()
		sidebar("Schedules").click()
		titled("Schedules")
		let month = app.staticTexts["month"]
		appears(month, "The month's name")
		let now = month.label
		appears(app.descendants(matching: .any)["month-grid"], "The month")
		app.buttons["Next month"].click()
		let turned = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label != %@", now), object: month)
		XCTAssertEqual(XCTWaiter().wait(for: [turned], timeout: 5), .completed, "The month did not turn.")
		app.buttons["Today"].click()
		let back = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", now), object: month)
		XCTAssertEqual(XCTWaiter().wait(for: [back], timeout: 5), .completed, "Today did not come back.")
		app.radioButtons["List"].click()
		appears(app.descendants(matching: .any)["agenda"], "The list")
		goes(app.descendants(matching: .any)["month-grid"], "The month")
	}

	func testAScheduleOpensWithItsRunsAndARunOpensItsSession() {
		launch()
		sidebar("Schedules").click()
		let row = app.buttons["schedule-sch-deps"]
		appears(row, "The schedule's row")
		row.click()
		let sheet = app.sheets.firstMatch
		appears(sheet.staticTexts["Check dependencies for updates"], "The schedule")
		let open = sheet.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Open the run")).firstMatch
		appears(open, "A run with a session")
		open.click()
		titled("Check dependencies for updates")
		// Back returns from the run to the calendar.
		toolbar("Back").click()
		titled("Schedules")
	}

	func testAnsweringAProposalStartsTheSchedule() {
		launch()
		sidebar("Schedules").click()
		let start = app.buttons["Start schedule"]
		appears(start, "The proposal")
		start.click()
		goes(start, "The proposal")
		appears(app.buttons["schedule-sch-proposed"], "The started schedule's row")
	}

	func testANewScheduleSaysWhatIsWrongThenSaves() {
		launch()
		sidebar("Schedules").click()
		menu("File", "New Schedule…")
		let sheet = app.sheets.firstMatch
		appears(sheet.textFields["schedule-name"], "The name's field")
		app.typeText("Weekly tidy")
		sheet.buttons["Create"].click()
		appears(sheet.descendants(matching: .any)["sheet-error"], "What is missing")
		sheet.textViews["schedule-prompt"].click()
		app.typeText("Tidy the issue tracker.")
		sheet.buttons["Create"].click()
		goes(sheet, "The sheet")
		appears(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Weekly tidy")).firstMatch, "The new schedule")
	}
}
