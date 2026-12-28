// A project's emblem: four shapes, each one of ten cuts of a square, always in ink. It is kept as four digits, one for
// each quarter from the top left across. A project starts with the one its id gives, so it is the same on every device
// and after a rename, until an admin chooses another. public/emblem.js is the twin of this file: change them together.
// Design/Marks.swift draws it.
import Foundation

enum Emblem {
	static func known(_ emblem: String) -> Bool { emblem.utf8.count == 4 && emblem.utf8.allSatisfy { (48 ... 57).contains($0) } }

	// The emblem an id gives. Neighbors in the order of the digits differ.
	static func given(_ id: String) -> String {
		var hash: UInt32 = 2_166_136_261
		for byte in id.utf8 { hash = (hash ^ UInt32(byte)) &* 16_777_619 }
		var digits = "", last: UInt32 = 10
		for _ in 0 ..< 4 {
			hash = (hash ^ (hash >> 13)) &* 1_274_126_177
			var cut = hash % 10
			if cut == last { cut = (cut + 3) % 10 }
			digits += "\(cut)"
			last = cut
		}
		return digits
	}

	// Others to choose from, all different and none of `besides`.
	static func more(_ count: Int, besides: [String] = []) -> [String] {
		var found: [String] = []
		while found.count < count {
			let emblem = given(UUID().uuidString)
			if !found.contains(emblem) && !besides.contains(emblem) { found.append(emblem) }
		}
		return found
	}
}

extension Project {
	var shownEmblem: String { emblem.flatMap { Emblem.known($0) ? $0 : nil } ?? Emblem.given(id) }
}
