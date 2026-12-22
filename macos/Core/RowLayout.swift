// Where the rows of a long list stand when only those near the view have been measured. The arithmetic of the Mac's
// transcript (TinyHarness/Session/TranscriptList.swift), kept apart from views so that it can be tested.
//
// A row that has not been measured counts at an estimate, and an estimate is always wrong. A list that keeps a distance
// from its top therefore moves what is on show each time a row above it is measured. This one keeps a hold: one row, and
// where its top edge stands in the view. Rows are placed outward from the hold, so a corrected height moves only what is
// off screen and the scroll bar.
import CoreGraphics

struct RowLayout {
	struct Hold: Equatable {
		var row: Int
		// The row's top edge, down from the top of the view. Negative when the row begins above it.
		var top: CGFloat
	}

	private(set) var heights: [CGFloat] = []
	private(set) var measured: [Bool] = []
	// Each row's top edge, then the height of all of them.
	private(set) var tops: [CGFloat] = [0]

	var count: Int { heights.count }
	var height: CGFloat { tops[count] }

	init(_ rows: [(height: CGFloat, measured: Bool)] = []) {
		heights = rows.map(\.height)
		measured = rows.map(\.measured)
		place()
	}

	private mutating func place() {
		tops = [0]
		tops.reserveCapacity(heights.count + 1)
		for height in heights { tops.append(tops[tops.count - 1] + height) }
	}

	// True when the row was not that tall before.
	@discardableResult
	mutating func set(_ row: Int, _ height: CGFloat) -> Bool {
		measured[row] = true
		guard abs(heights[row] - height) > 0.01 else { return false }
		heights[row] = height
		place()
		return true
	}

	// The row across a distance from the top of the list. The ends stand for everything past them.
	func row(at y: CGFloat) -> Int {
		var low = 0, high = max(0, count - 1)
		while low < high {
			let middle = (low + high + 1) / 2
			if tops[middle] <= y { low = middle } else { high = middle - 1 }
		}
		// A row of no height covers nothing, so the one that begins at the same place and has a height stands for it.
		while low > 0, heights[low] == 0 { low -= 1 }
		return low
	}

	func hold(at offset: CGFloat) -> Hold {
		let row = row(at: offset)
		return Hold(row: row, top: tops[row] - offset)
	}

	// How far the list is scrolled when the hold stands where it says.
	func offset(of hold: Hold) -> CGFloat { tops[hold.row] - hold.top }

	func end(_ view: CGFloat) -> CGFloat { max(0, height - view) }

	// Within the list's two ends.
	func clamped(_ offset: CGFloat, view: CGFloat) -> CGFloat { min(max(0, offset), end(view)) }

	func rows(from: CGFloat, to: CGFloat) -> Range<Int> {
		guard count > 0 else { return 0 ..< 0 }
		return row(at: from) ..< row(at: max(from, to)) + 1
	}
}
