// The small rules of Core that have a right answer of their own: reading Markdown, times, and the forms.
import XCTest

final class MarkdownTests: XCTestCase {
	private func plain(_ nodes: [Inline]) -> String {
		nodes.map { node in
			switch node {
			case .text(let text), .code(let text): text
			case .strong(let inner), .em(let inner), .strike(let inner), .link(let inner, _): plain(inner)
			}
		}.joined()
	}

	func testAListEndsWhereItsKindChanges() {
		let blocks = Markdown.parse("- one\n- two\n1. first")
		guard blocks.count == 2, case .list(false, let bullets) = blocks[0], case .list(true, let numbers) = blocks[1] else { return XCTFail("\(blocks)") }
		XCTAssertEqual(bullets.map { plain($0.inline) }, ["one", "two"])
		XCTAssertEqual(numbers.map { plain($0.inline) }, ["first"])
	}

	func testAnItemSetInIsOneLevelDeeper() {
		guard case .list(_, let items)? = Markdown.parse("- a\n  - b\n- c").first else { return XCTFail() }
		XCTAssertEqual(items.map(\.depth), [0, 1, 0])
	}

	func testUnderscoresInsideANameAreNotEmphasis() {
		let nodes = Markdown.parseInline("set my_var_name and _this_ too")
		XCTAssertEqual(plain(nodes), "set my_var_name and this too")
		guard nodes.count == 3, case .text("set my_var_name and ") = nodes[0], case .em = nodes[1] else { return XCTFail("\(nodes)") }
	}

	// An h and a ! are settled without trying the patterns unless a URL or an image could start there.
	func testAnHStartsOnlyAURLAndAnExclamationMarkOnlyAnImage() {
		let nodes = Markdown.parseInline("oh hello! which https://example.com/a has ![a chart](https://example.com/c.png)")
		XCTAssertEqual(plain(nodes), "oh hello! which https://example.com/a has a chart")
		guard nodes.count == 4, case .text("oh hello! which ") = nodes[0], case .link(_, "https://example.com/a") = nodes[1],
		      case .text(" has ") = nodes[2], case .link(_, "https://example.com/c.png") = nodes[3] else { return XCTFail("\(nodes)") }
	}

	func testNothingInsideBackticksIsFormatting() {
		let nodes = Markdown.parseInline("run `a **b** c` now")
		guard nodes.count == 3, case .code("a **b** c") = nodes[1] else { return XCTFail("\(nodes)") }
	}

	func testAFenceLeftOpenRunsToTheEnd() {
		// A reply still being written looks like this.
		let blocks = Markdown.parse("Here:\n```swift\nlet a = 1\nlet b = 2")
		guard blocks.count == 2, case .code("swift", "let a = 1\nlet b = 2") = blocks[1] else { return XCTFail("\(blocks)") }
	}

	func testATableMayFollowALineOfTextDirectly() {
		let blocks = Markdown.parse("Results:\n| name | count |\n|---|---|\n| a | 1 |\n| b | 2 |\nDone.")
		guard blocks.count == 3, case .paragraph = blocks[0], case .table(let head, let rows) = blocks[1], case .paragraph = blocks[2] else { return XCTFail("\(blocks)") }
		XCTAssertEqual(head.map(plain), ["name", "count"])
		XCTAssertEqual(rows.map { $0.map(plain) }, [["a", "1"], ["b", "2"]])
	}

	func testOnlyWebAndMailLinksOpen() {
		XCTAssertNotNil(Markdown.safeLink("https://example.com/a"))
		XCTAssertNotNil(Markdown.safeLink("MAILTO:ada@example.com"))
		XCTAssertNil(Markdown.safeLink("javascript:alert(1)"))
		XCTAssertNil(Markdown.safeLink("file:///etc/passwd"))
		XCTAssertNil(Markdown.safeLink("tinyharness://oauth?code=1"))
	}

	func testABareAddressLosesTheSentencesFullStop() {
		let nodes = Markdown.parseInline("See https://example.com/docs.")
		guard nodes.count == 3, case .link(_, "https://example.com/docs") = nodes[1], case .text(".") = nodes[2] else { return XCTFail("\(nodes)") }
	}
}

// What a person sent. test/message.test.ts asks the same of the page's reader.
final class MessageTests: XCTestCase {
	// What a message shows, with [kind ...] around what is formatted.
	private func shown(_ nodes: [Inline]) -> String {
		nodes.map { node in
			switch node {
			case .text(let text): text
			case .code(let text): "[code \(text)]"
			case .strong(let inner): "[strong \(shown(inner))]"
			case .em(let inner): "[em \(shown(inner))]"
			case .strike(let inner): "[strike \(shown(inner))]"
			case .link(let inner, let href): "[\(href) \(shown(inner))]"
			}
		}.joined()
	}
	private func inline(_ text: String) -> String { shown(MessageText.parseInline(text)) }
	private func blocks(_ text: String) -> [String] { described(MessageText.parse(text)) }
	private func described(_ blocks: [MessageBlock]) -> [String] {
		blocks.map { block in
			switch block.kind {
			case .text(let nodes): shown(nodes)
			case .list(let items): items.map { String(repeating: "  ", count: $0.depth) + ($0.marker.isEmpty ? "-" : $0.marker) + " " + shown($0.inline) }.joined(separator: "|")
			case .code(let lang, let text): "<\(lang)>\(text)"
			case .quote(let inner): "quote: " + described(inner).joined(separator: "|")
			}
		}
	}

	func testMarksAPersonMeansAreFormatted() {
		XCTAssertEqual(inline("run `npm test` **now**, *please* ~~later~~"), "run [code npm test] [strong now], [em please] [strike later]")
		XCTAssertEqual(inline("**bold with `code` and *more* in it**"), "[strong bold with [code code] and [em more] in it]")
		XCTAssertEqual(inline("(**a**) “*b*”: **Note:** 这是**重点**"), "([strong a]) “[em b]”: [strong Note:] 这是[strong 重点]")
		XCTAssertEqual(inline("look in **src/** and **.env**"), "look in [strong src/] and [strong .env]")
		XCTAssertEqual(inline("don`t use `foo`s 🎉 **ok**"), "don`t use [code foo]s 🎉 [strong ok]")
	}

	func testCodeGlobsPathsAndArithmeticAreShownAsTyped() {
		for text in [
			"fix __init__ and _private_ in snake_case", "def f(*args, **kwargs): g(*args, **kwargs)", "2*3*4 and 2 * 3 * 4 and 2**3**4",
			"src/*.ts and test/*.ts", "*.ts, lib/*", "**/*.ts, test/**", "only *test*.js", "SELECT *, count(*) FROM t", "*/5 * * * *", "char *p, *q; (*p) = (*q)",
			#"C:\*foo\* \_bar"#, #"\*not em\*"#, "***", "/* a comment */", "don`t and won`t", "html`x`", "~/a and ~/b", "a unclosed ` tick", "[x](foo.md) [y](javascript:alert)",
		] { XCTAssertEqual(inline(text), text) }
	}

	func testLinks() {
		XCTAssertEqual(inline("[the `docs`](https://example.com/a_(b)) or https://example.org/x_y_z."),
			"[https://example.com/a_(b) the [code docs]] or [https://example.org/x_y_z https://example.org/x_y_z].")
		XCTAssertEqual(inline("[https://a.com](https://b.com)"), "[https://b.com https://a.com]")
	}

	func testLinesBlankLinesAndIndentationStay() {
		for text in ["one\ntwo\n\n\nthree", "if x:\n    return\n        y", "# TODO remove this", "| a | b |\n|---|---|\n| 1 | 2 |", "a\n---\nb", "* * *", ">= 5\n>>> print()", "+ added"] {
			XCTAssertEqual(blocks(text), [text])
		}
		let read = MessageText.parse("a\n\n- b\n\n\n- c\nd")
		XCTAssertEqual(read.map(\.gap), [0, 1, 0])
		guard case .list(let items) = read[1].kind else { return XCTFail("\(read)") }
		XCTAssertEqual(items.map(\.gap), [0, 2])
	}

	func testListsKeepTheirNumbersAndWhatBelongsToAnItem() {
		XCTAssertEqual(blocks("Do:\n1) a\n5) b\n  - c\n- d"), ["Do:", "1) a|5) b|  - c|- d"])
		XCTAssertEqual(blocks("- a\n  more\n      code\nafter"), ["- a\nmore\n    code", "after"])
	}

	func testCodeBetweenFencesAlsoWhenTheFencesShareItsLines() {
		XCTAssertEqual(blocks("Look:\n```js\n  a *b* c\n\n# d\n```\nok"), ["Look:", "<js>  a *b* c\n\n# d", "ok"])
		XCTAssertEqual(blocks("```select *\nfrom x```\nok"), ["<>select *\nfrom x", "ok"])
		XCTAssertEqual(blocks("- run\n  ```\n  a\n    b\n  ```\n2. then"), ["- run", "<>a\n  b", "2. then"])
		XCTAssertEqual(blocks("```sh\nnpm test\n"), ["<sh>npm test"])
		XCTAssertEqual(blocks("```\n```\nok"), ["```\n```\nok"])
		XCTAssertEqual(blocks("```not closed\nok"), ["```not closed\nok"])
		XCTAssertEqual(blocks("```a b```"), ["[code a b]"])
	}

	func testQuotations() {
		XCTAssertEqual(blocks("> a\n>\n> **b**\nno"), ["quote: a\n\n[strong b]", "no"])
		_ = MessageText.parse(String(repeating: "> ", count: 10_000) + "a")
	}

	// A person can paste a log. Reading it takes time in proportion to its length, whatever it holds.
	func testALongMessageIsReadQuickly() {
		for piece in ["**a ", "*a ", "`a ", "``` a b\n", "[a](https://", "~~a ", "((", "- a\n", "> a\n", String(repeating: "x", count: 80) + "\n"] {
			let text = String(repeating: piece, count: 200_000 / piece.count)
			let start = Date()
			_ = MessageText.parse(text)
			XCTAssertLessThan(Date().timeIntervalSince(start), 5, piece)
		}
	}
}

final class WordsTests: XCTestCase {
	func testDurations() {
		XCTAssertEqual(Words.duration(59_400), "59s")
		XCTAssertEqual(Words.duration(61_000), "1m 01s")
		XCTAssertEqual(Words.duration(3_660_000), "1h 01m")
		XCTAssertEqual(Words.short(340), "0.3s")
		XCTAssertEqual(Words.short(3_140), "3.1s")
		XCTAssertEqual(Words.short(75_000), "1m 15s")
	}

	func testATitleCutAtEightyCharactersSaysSo() {
		XCTAssertEqual(Words.title(nil), "New session")
		XCTAssertEqual(Words.title(""), "New session")
		XCTAssertEqual(Words.title("Say hello"), "Say hello")
		XCTAssertEqual(Words.title(String(repeating: "a", count: 80)), String(repeating: "a", count: 80) + "…")
		XCTAssertEqual(Words.plural(1, "thread"), "1 thread")
		XCTAssertEqual(Words.plural(0, "thread"), "0 threads")
	}
}

@MainActor
final class ScheduleRulesTests: XCTestCase {
	func testATimeReadsHoweverItIsTyped() {
		XCTAssertEqual(Times.time("9"), "09:00")
		XCTAssertEqual(Times.time("930"), "09:30")
		XCTAssertEqual(Times.time(" 9:30 "), "09:30")
		XCTAssertEqual(Times.time("23:59"), "23:59")
		XCTAssertEqual(Times.time("1745"), "17:45")
		XCTAssertNil(Times.time("24:00"))
		XCTAssertNil(Times.time("9:60"))
		XCTAssertNil(Times.time("9:3:0"))
		XCTAssertNil(Times.time("nine"))
		XCTAssertNil(Times.time(""))
	}

	private func form() async -> ScheduleForm {
		let app = await TestApp.make()
		app.choose(model: "sonnet", effort: "low")
		var form = ScheduleForm(app: app, project: "p-site")
		form.name = "  Close stale issues "
		form.prompt = "Close issues older than two months."
		return form
	}

	private func message(_ form: ScheduleForm) -> String? {
		do { _ = try form.body(); return nil } catch { return error.localizedDescription }
	}

	func testANewScheduleRunsOnWeekdaysAtNineInItsProject() async throws {
		let body = try await form().body()
		XCTAssertEqual(body["name"] as? String, "Close stale issues")
		XCTAssertEqual(body["projectId"] as? String, "p-site")
		XCTAssertEqual(body["model"] as? String, "sonnet")
		XCTAssertEqual(body["on"] as? Bool, true)
		let rule = body["repeat"] as? [String: Any]
		XCTAssertEqual(rule?["days"] as? [String], ["mon", "tue", "wed", "thu", "fri"])
		XCTAssertEqual(rule?["at"] as? String, "09:00")
		XCTAssertNil(rule?["hours"])
	}

	func testDaysAreSentInTheWeeksOrderWhateverOrderTheyWereChosenIn() async throws {
		var form = await form()
		form.days = ["sat", "mon", "sun"]
		form.at = "1830"
		let rule = try form.body()["repeat"] as? [String: Any]
		XCTAssertEqual(rule?["days"] as? [String], ["sun", "mon", "sat"])
		XCTAssertEqual(rule?["at"] as? String, "18:30")
	}

	func testEachWayToRepeatSendsOnlyItsOwnRule() async throws {
		var form = await form()
		form.kind = .hours
		form.hours = 4
		var rule = try form.body()["repeat"] as? [String: Any]
		XCTAssertEqual(rule?["hours"] as? Int, 4)
		XCTAssertNil(rule?["days"])
		form.kind = .month
		form.monthDay = " 31 "
		rule = try form.body()["repeat"] as? [String: Any]
		XCTAssertEqual(rule?["monthDay"] as? Int, 31)
		XCTAssertNil(rule?["hours"])
		form.projectId = ""
		XCTAssertTrue(try form.body()["projectId"] is NSNull)
	}

	func testWhatIsWrongIsSaidInWords() async {
		let valid = await form()
		var form = valid
		form.name = "   "
		XCTAssertEqual(message(form), "Give the schedule a name.")
		form = valid
		form.prompt = "\n"
		XCTAssertEqual(message(form), "Write what each run should do.")
		form = valid
		form.at = "25:00"
		XCTAssertEqual(message(form), "Enter the time on a 24-hour clock, such as 09:00.")
		form = valid
		form.days = []
		XCTAssertEqual(message(form), "Choose at least one day.")
		form.kind = .month
		form.monthDay = "32"
		XCTAssertEqual(message(form), "Enter a day of the month from 1 to 31.")
		form.monthDay = "0"
		XCTAssertEqual(message(form), "Enter a day of the month from 1 to 31.")
	}
}

final class ServerFormTests: XCTestCase {
	func testTheAgentsKeyForAServer() {
		XCTAssertEqual(MCP.key("GlideOS"), "glideos")
		XCTAssertEqual(MCP.key("Café Crème"), "cafe-creme")
		// It starts with a letter and has no hyphen at either end.
		XCTAssertEqual(MCP.key("  2 Fast & Furious! "), "fast-furious")
		XCTAssertEqual(MCP.key(String(repeating: "ab-", count: 20)).count, 32)
		XCTAssertEqual(MCP.key("123"), "")
	}

	func testANameComesFromTheAddressUntilOneIsTyped() {
		var form = ServerForm()
		form.url = "https://mcp.glideapps.dev/mcp"
		XCTAssertEqual(form.name, "Glideapps")
		XCTAssertEqual(form.address, "tiny mcp list glideapps")
		form.url = "https://api.linear.app/mcp"
		XCTAssertEqual(form.name, "Linear")
		form.name = "My tracker"
		form.url = "https://www.example.com/mcp"
		XCTAssertEqual(form.name, "My tracker")
		XCTAssertEqual(form.address, "tiny mcp list my-tracker")
	}

	func testWhatIsSaved() {
		var form = ServerForm()
		XCTAssertNil(form.entry)
		XCTAssertEqual(form.address, "tiny mcp list example")
		form.url = " https://mcp.warehouse.example/mcp "
		form.tools = "run_query, list_tables ,,"
		// A value typed and then hidden again by switching the token off is not sent.
		form.value = "Bearer abc"
		var entry = form.entry
		XCTAssertEqual(entry?.title, "Warehouse")
		XCTAssertEqual(entry?.url, "https://mcp.warehouse.example/mcp")
		XCTAssertEqual(entry?.tools, ["run_query", "list_tables"])
		XCTAssertEqual(entry?.headers, [:])
		form.token = true
		form.header = "  "
		form.tools = " "
		entry = form.entry
		XCTAssertEqual(entry?.headers, ["Authorization": "Bearer abc"])
		XCTAssertNil(entry?.tools)
		form.header = "X-Api-Key"
		XCTAssertEqual(form.entry?.headers, ["X-Api-Key": "Bearer abc"])
	}

	func testWhatAServersRowSays() {
		XCTAssertEqual(MCP.host("https://mcp.warehouse.example/mcp?x=1"), "mcp.warehouse.example")
		XCTAssertEqual(MCP.host(nil), "the provider")
		XCTAssertEqual(MCP.host("not an address"), "the provider")
	}
}
