// The transcript's arithmetic: what is on show stays put while the rows around it are measured.
import XCTest

final class RowLayoutTests: XCTestCase {
	private func guessed(_ count: Int, _ height: CGFloat = 40) -> RowLayout { RowLayout((0 ..< count).map { _ in (height, false) }) }

	func testMeasuringAboveLeavesTheHeldRowWhereItStands() {
		var list = guessed(100)
		let hold = list.hold(at: 2010)
		XCTAssertEqual(hold, .init(row: 50, top: -10))
		for row in 0 ..< 50 { list.set(row, 900) }
		let offset = list.offset(of: hold)
		XCTAssertEqual(offset, 50 * 900 + 10)
		XCTAssertEqual(list.tops[50] - offset, -10)
	}

	func testMeasuringBelowMovesNothing() {
		var list = guessed(100)
		let hold = list.hold(at: 2010)
		list.set(50, 700)
		list.set(80, 3)
		XCTAssertEqual(list.offset(of: hold), 2010)
	}

	func testRowsOfNoHeightAreNeverHeldInPlaceOfOneOnShow() {
		var list = guessed(4)
		list.set(3, 0)
		XCTAssertEqual(list.row(at: 500), 2)
		list.set(0, 0)
		XCTAssertEqual(list.row(at: 0), 1)
	}

	func testStaysWithinItsEnds() {
		let list = guessed(10)
		XCTAssertEqual(list.end(300), 100)
		XCTAssertEqual(list.end(1000), 0)
		XCTAssertEqual(list.clamped(-50, view: 300), 0)
		XCTAssertEqual(list.clamped(5000, view: 300), 100)
		XCTAssertEqual(list.rows(from: -500, to: 100), 0 ..< 3)
		XCTAssertEqual(list.rows(from: 390, to: 9000), 9 ..< 10)
		XCTAssertEqual(RowLayout().rows(from: 0, to: 100), 0 ..< 0)
	}

	func testCodeIsColoredByTokens() {
		func kinds(_ text: String, _ lang: String) -> [String] {
			CodeColors.marks(text, lang: lang).map { "\($0.kind) \((text as NSString).substring(with: $0.range))" }
		}
		XCTAssertEqual(kinds("await sleep(2) // return \"x\"", "ts"), ["keyword await", "number 2", "comment // return \"x\""])
		XCTAssertEqual(kinds("const url = \"https://a.b\" // go", "js"), ["keyword const", "string \"https://a.b\"", "comment // go"])
		XCTAssertEqual(kinds("echo ${#a} # done", "bash"), ["comment # done"])
		XCTAssertEqual(kinds("SELECT 1 -- one", "sql"), ["keyword SELECT", "number 1", "comment -- one"])
		XCTAssertEqual(kinds("+new\n-old\n same", "diff"), ["added +new", "removed -old"])
		XCTAssertEqual(kinds("await 2", ""), [])
	}
}
