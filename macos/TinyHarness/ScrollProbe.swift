// Scrolls the transcript with real wheel events and writes down every time what is on show moved by anything other
// than what was asked: a jump. "It sometimes jumps" cannot be fixed by eye. Debug builds only: TH_DEMO_SCROLL is the
// file the findings go to, and the last line is the total.
#if DEBUG && os(macOS)
import AppKit

@MainActor
enum ScrollProbe {
	private static var out: FileHandle?
	private static var jumps = 0, blanks = 0, frames = 0
	private static var worst: CGFloat = 0

	private static func say(_ text: String) { out?.write(Data((text + "\n").utf8)) }

	private static func all<T: NSView>(_ type: T.Type, in view: NSView) -> [T] {
		(view as? T).map { [$0] } ?? view.subviews.flatMap { all(type, in: $0) }
	}

	private static var window: NSWindow? { NSApp.windows.first { $0.identifier?.rawValue == "main" } }

	// The transcript is the scroll view with the most words in it.
	private static var scroll: NSScrollView? {
		guard let content = window?.contentView else { return nil }
		return all(NSScrollView.self, in: content)
			.map { ($0, all(ProseTextView.self, in: $0).count) }.filter { $0.1 > 0 }
			.max { $0.1 < $1.1 }?.0
	}

	// Where each piece of text stands, down from the top of the window.
	private static func places(_ scroll: NSScrollView) -> [String: CGFloat] {
		guard let document = scroll.documentView, let window else { return [:] }
		let view = scroll.convert(scroll.bounds, to: nil)
		var found: [String: CGFloat] = [:]
		for text in all(ProseTextView.self, in: document) {
			let box = text.convert(text.bounds, to: nil)
			guard box.intersects(view), box.height > 0 else { continue }
			found["\(ObjectIdentifier(text).hashValue)\(text.string.prefix(60))"] = window.frame.height - box.maxY
		}
		return found
	}

	private static func rest(_ ms: Int) async { try? await Task.sleep(for: .milliseconds(ms)) }

	private static func below(_ s: NSScrollView) -> CGFloat { (s.documentView?.frame.height ?? 0) - s.contentView.bounds.maxY }

	// Compares two moments. `asked` is how far the text should have moved down; near an end it may move less.
	private static func check(_ name: String, _ before: [String: CGFloat], _ after: [String: CGFloat], asked: CGFloat, _ scroll: NSScrollView) {
		frames += 1
		if after.isEmpty { blanks += 1; say("\(name): BLANK, nothing on show at \(Int(scroll.contentView.bounds.minY)) of \(Int(scroll.documentView?.frame.height ?? 0))"); return }
		// Farther than the view is tall, nothing is on show both times. A match would be a new view where an old one was.
		guard abs(asked) < scroll.bounds.height else { return }
		let moves = after.compactMap { key, y in before[key].map { y - $0 } }.sorted()
		guard !moves.isEmpty else { return }
		let moved = moves[moves.count / 2]
		let atEnd = scroll.contentView.bounds.minY + scroll.contentInsets.top < 2 || below(scroll) < 2
		let off = atEnd ? (asked >= 0 ? max(0, moved - asked, -moved) : max(0, asked - moved, moved)) : abs(moved - asked)
		if off > 2 { jumps += 1; worst = max(worst, off); say("\(name): asked \(Int(asked)) moved \(Int(moved)) (off by \(Int(off))) at \(Int(scroll.contentView.bounds.minY)) of \(Int(scroll.documentView?.frame.height ?? 0))") }
	}

	// Rows that stand over one another, or whose height is not what their content wants.
	private static func fits(_ name: String) {
		guard let page = scroll?.documentView else { return }
		let rows = page.subviews.filter { $0.frame.height > 0 }.sorted { $0.frame.minY < $1.frame.minY }
		for row in rows where abs(row.intrinsicContentSize.height - row.frame.height) > 1 { jumps += 1; say("\(name): MISFIT row at \(Int(row.frame.minY)) is \(Int(row.frame.height)) and wants \(Int(row.intrinsicContentSize.height))") }
		for (above, below) in zip(rows, rows.dropFirst()) where above.frame.maxY > below.frame.minY + 0.5 { jumps += 1; say("\(name): OVERLAP at \(Int(below.frame.minY))") }
	}

	private static func wheel(_ name: String, _ distance: Int32, times: Int) async {
		for _ in 0 ..< times {
			guard let scroll, let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: distance, wheel2: 0, wheel3: 0).flatMap(NSEvent.init(cgEvent:)) else { return }
			let before = places(scroll)
			scroll.scrollWheel(with: event)
			await rest(34)
			check(name, before, places(scroll), asked: CGFloat(distance), scroll)
		}
	}

	// One movement of two fingers: down, a drag, and off, with the push that follows when there is one. Posted to the
	// system, because AppKit works out the push by itself from what came before, and is confused by events of our own.
	private static func swipe(_ name: String, _ distances: [Int32], momentum: [Int32] = [], each: (NSScrollView, CGFloat) -> Void = { _, _ in }) async {
		func send(_ distance: Int32, phase: Int64, momentum: Int64) async {
			guard let scroll else { return }
			let before = scroll.contentView.bounds.minY
			let view = scroll.convert(scroll.bounds, to: nil)
			await post(NSPoint(x: view.midX, y: view.midY), distance, phase: phase, momentum: momentum)
			frames += 1
			if places(scroll).isEmpty { blanks += 1; say("\(name): BLANK") }
			// Once the fingers are off, or past the top, the list springs back by itself, as it should.
			if phase != 4, before > 1 { each(scroll, scroll.contentView.bounds.minY - before) }
		}
		// Began, changed, ended, as CGScrollPhase numbers them, then the same for the push.
		await send(0, phase: 1, momentum: 0)
		for distance in distances { await send(distance, phase: 2, momentum: 0) }
		await send(0, phase: 4, momentum: 0)
		for (index, distance) in momentum.enumerated() { await send(distance, phase: 0, momentum: index == 0 ? 1 : 2) }
		if !momentum.isEmpty { await send(0, phase: 0, momentum: 3) }
	}

	// Real events, posted to the system with the pointer at a place in the window, so they reach whatever is under it.
	// The app needs leave to post them, which it has when it is started from the shell macos/setup.sh gave it to.
	private static func post(_ point: NSPoint, _ down: Int32, _ across: Int32 = 0, phase: Int64? = nil, momentum: Int64 = 0) async {
		guard let window, let screen = NSScreen.screens.first, let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: down, wheel2: across, wheel3: 0) else { return }
		let place = window.convertPoint(toScreen: point)
		event.location = CGPoint(x: place.x, y: screen.frame.maxY - place.y)
		if let phase {
			event.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
			event.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
			event.setIntegerValueField(.scrollWheelEventMomentumPhase, value: momentum)
		}
		CGWarpMouseCursorPosition(event.location)
		event.post(tap: .cghidEventTap)
		await rest(20)
	}

	private static func drag(_ point: NSPoint, _ down: Int32, _ across: Int32 = 0) async {
		await post(point, 0, 0, phase: 1)
		// A finger starts unsteadily: the first movement is a hair to the side.
		await post(point, 0, down == 0 ? 0 : 1, phase: 2)
		for _ in 0 ..< 8 { await post(point, down, across, phase: 2) }
		await post(point, 0, 0, phase: 4)
		for push in [Int32(4), 2, 1] { await post(point, down / 8 * push, across / 8 * push, phase: 0, momentum: push == 4 ? 1 : 2) }
		await post(point, 0, 0, phase: 0, momentum: 3)
		await rest(350)
	}

	// With the pointer over a table, a block of code or an output, the transcript still scrolls, and a wide one still
	// scrolls sideways. A tall output scrolls inside, until its end.
	private static func over(_ name: String, most: Int) async {
		var seen: Set<String> = []
		for _ in 0 ..< 80 where seen.count < most {
			await wheel("place", 260, times: 1)
			await rest(350)
			guard let scroll, let document = scroll.documentView else { return }
			let view = scroll.convert(scroll.bounds, to: nil)
			func middle(_ block: NSScrollView) -> NSPoint { let box = block.convert(block.bounds, to: nil); return NSPoint(x: box.midX, y: box.midY) }
			for block in all(NSScrollView.self, in: document).flatMap({ [$0] + ($0.documentView.map { all(NSScrollView.self, in: $0) } ?? []) }) {
				let words = all(ProseTextView.self, in: block).first?.string.prefix(24) ?? "pictures"
				let key = "\(Int(block.frame.width))x\(Int(block.frame.height)) \(words.replacingOccurrences(of: "\n", with: " "))"
				let start = middle(block)
				guard seen.count < most, !seen.contains(key), block.bounds.height > 0, start.y > view.minY + 220, start.y < view.maxY - 60 else { continue }
				seen.insert(key)
				let inside = block.documentView?.frame.size ?? .zero
				let tall = inside.height - block.contentView.bounds.height > 1, wide = inside.width - block.contentView.bounds.width > 1
				var told: [String] = []
				func expect(_ what: String, _ fine: Bool, _ moved: CGFloat) { frames += 1; told.append("\(what) \(Int(moved))"); if !fine { jumps += 1; told.append("STUCK") } }
				// Up and back again, so the block stays under the pointer.
				for (what, sign, wheel) in [("wheel up", Int32(1), true), ("wheel down", -1, true), ("drag up", 1, false), ("drag down", -1, false)] {
					let (before, within) = (scroll.contentView.bounds.minY, block.contentView.bounds.minY)
					if wheel { for _ in 0 ..< 4 { await post(middle(block), 30 * sign) }; await rest(350) } else { await drag(middle(block), 16 * sign) }
					let moved = scroll.contentView.bounds.minY - before + block.contentView.bounds.minY - within
					expect(what, moved * CGFloat(sign) < -60, moved)
				}
				if wide {
					let (before, within) = (scroll.contentView.bounds.minY, block.contentView.bounds.minX)
					await drag(middle(block), 0, -16)
					let moved = block.contentView.bounds.minX - within
					expect("across", moved > 1 && abs(scroll.contentView.bounds.minY - before) < 1, moved)
				}
				if tall {
					// A long way down the inside ends in the transcript moving.
					let before = scroll.contentView.bounds.minY
					block.documentView?.scroll(NSPoint(x: 0, y: inside.height))
					await rest(350)
					await drag(middle(block), -16)
					expect("past its end", scroll.contentView.bounds.minY - before > 60 || below(scroll) < 2, scroll.contentView.bounds.minY - before)
				}
				say("\(name): \(key) \(wide ? "wide " : "")\(tall ? "tall " : "")| \(told.joined(separator: ", "))")
			}
		}
		if seen.isEmpty { jumps += 1; say("\(name): found nothing to point at") }
	}

	private static func still(_ name: String, seconds: Double) async {
		let end = Date().addingTimeInterval(seconds)
		guard let scroll else { return }
		var before = places(scroll)
		while Date() < end {
			await rest(16)
			let after = places(scroll)
			check(name, before, after, asked: 0, scroll)
			fits(name)
			before = after
		}
	}

	static func run(_ app: AppModel, _ path: String) {
		FileManager.default.createFile(atPath: path, contents: nil)
		out = FileHandle(forWritingAtPath: path)
		Task { @MainActor in
			await rest(4000)
			let first = app.shown
			@MainActor func phase(_ name: String, _ work: @MainActor () async -> Void) async {
				(jumps, blanks, frames, worst) = (0, 0, 0, 0)
				await work()
				say("== \(name): \(jumps) jumps, \(blanks) blank, of \(frames); worst \(Int(worst))")
			}
			await phase("up") { await wheel("up", 240, times: 90) }
			await phase("down") { await wheel("down", -240, times: 90) }
			if !CGPreflightPostEventAccess() { say("NOT ALLOWED to post events: the next three phases say nothing") }
			NSApp.activate()
			await phase("pointer over blocks") {
				await over("over", most: 8)
				await wheel("place", -4000, times: 25)
			}
			await phase("pointer over outputs") {
				let ids = app.current.items.filter { $0.kind == .steps }.suffix(4).flatMap { [$0.id] + $0.steps.map(\.id) }
				app.current.unfolded = Set(ids)
				await rest(500)
				await over("outputs", most: 8)
				app.current.unfolded = []
				await rest(300)
				await wheel("place", -4000, times: 25)
			}
			await phase("trackpad") {
				await wheel("place", -4000, times: 25)
				// Pulled past the end, it stretches and never snaps back under the fingers, then rests at the end.
				var deepest: CGFloat = 0
				await swipe("pull", Array(repeating: -30, count: 25)) { scroll, moved in
					deepest = min(deepest, below(scroll))
					if moved < -1 { jumps += 1; worst = max(worst, -moved); say("pull: went back by \(Int(-moved)) at \(Int(below(scroll))) from the end") }
				}
				await rest(1200)
				if let scroll { say("pull: stretched \(Int(-deepest)), rests \(Int(below(scroll))) from the end"); if abs(below(scroll)) > 1 { jumps += 1 } }
				// Flicked up through the session and back into the end.
				let push: [Int32] = [90, 80, 70, 60, 50, 40, 30, 22, 15, 10, 6, 3, 1]
				for _ in 0 ..< 6 { await swipe("flick up", [20, 50, 90, 120], momentum: push) { _, moved in if moved > 1 { jumps += 1; worst = max(worst, moved); say("flick up: went down by \(Int(moved))") } } }
				for _ in 0 ..< 9 { await swipe("flick down", [-20, -50, -90, -120], momentum: push.map { -$0 }) }
				await rest(1200)
				if let scroll { say("flick: rests \(Int(below(scroll))) from the end"); if abs(below(scroll)) > 1 { jumps += 1 } }
			}
			await phase("fling") { for _ in 0 ..< 3 { await wheel("fling", 1800, times: 8); await wheel("fling", -1300, times: 8) } }
			await phase("reading while a reply arrives") {
				app.current.draft = "long reply"
				Task { await app.current.send() }
				await rest(1200)
				await wheel("place", 700, times: 3)
				await rest(100)
				await still("reading", seconds: 8)
			}
			await phase("resize") {
				guard let window else { return }
				for width in [1000.0, 860, 1180, 1300, 1180] {
					var frame = window.frame
					frame.size.width = width
					window.setFrame(frame, display: true)
					await rest(200)
					if let scroll { frames += 1; if places(scroll).isEmpty { blanks += 1 }; say("resize \(Int(width)): below \(Int(below(scroll)))") }
				}
			}
			await phase("following a reply") {
				await wheel("place", -4000, times: 30)
				app.current.draft = "long reply"
				Task { await app.current.send() }
				await rest(700)
				let end = Date().addingTimeInterval(8)
				var far: CGFloat = 0
				while Date() < end {
					await rest(16)
					guard let scroll else { break }
					frames += 1
					far = max(far, below(scroll))
					fits("following")
					if below(scroll) > 60 { jumps += 1; worst = max(worst, below(scroll)) }
					if places(scroll).isEmpty { blanks += 1 }
				}
				say("following: farthest from the end \(Int(far))")
			}
			await phase("wheel after a reply") { await wheel("after", 300, times: 40); await wheel("after", -300, times: 40) }
			await phase("open every step, then scroll") {
				app.current.unfolded = Set(app.current.items.flatMap { [$0.id] + $0.steps.map(\.id) })
				await rest(500)
				fits("opened")
				for _ in 0 ..< 6 { await wheel("open", 400, times: 10); await rest(60); fits("open") }
				// One after another, faster than each takes to open or close.
				let ids = app.current.items.filter { $0.kind == .steps }.suffix(12).map(\.id)
				for id in ids + ids { app.current.fold(id); await rest(90) }
				await rest(400)
				fits("quick")
				app.current.unfolded = []
				await rest(400)
				fits("closed")
				if let scroll { frames += 1; if places(scroll).isEmpty { blanks += 1; say("closing left a blank view") } }
				await wheel("closed", -400, times: 60)
				await rest(60)
				fits("after")
			}
			await phase("leave and come back") {
				await wheel("place", 500, times: 6)
				guard let scroll, let first else { return }
				let before = Set(places(scroll).keys.map { String($0.drop { $0.isNumber || $0 == "-" }) })
				let tops = places(scroll).reduce(into: [String: CGFloat]()) { $0[String($1.key.drop { $0.isNumber || $0 == "-" })] = $1.value }
				app.open("s-hello"); await rest(900); app.open(first); await rest(1500)
				guard let scroll = self.scroll else { return }
				let after = places(scroll).reduce(into: [String: CGFloat]()) { $0[String($1.key.drop { $0.isNumber || $0 == "-" })] = $1.value }
				let moves = before.compactMap { key in after[key].flatMap { a in tops[key].map { a - $0 } } }.sorted()
				frames += 1
				let off = moves.isEmpty ? 9999 : abs(moves[moves.count / 2])
				if off > 2 { jumps += 1; worst = off }
			}
			say("done")
		}
	}
}
#endif
