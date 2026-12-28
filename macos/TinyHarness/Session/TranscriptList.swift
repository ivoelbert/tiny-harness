// The Mac's scrolling transcript: AppKit's own scroll view, with each row a SwiftUI view of its own.
//
// It replaced a ScrollView over a LazyVStack. That stack guesses the heights of rows it has not drawn and, on macOS 26,
// moves the reader when it finds out, which showed as a transcript that leapt away while scrolling and sometimes as one
// that never came to rest. Here one row is held in place and the others are laid out around it (Core/RowLayout.swift),
// so nothing on show moves unless the person moves it. docs/mac-app.md, "Scrolling", has the measurements.
#if os(macOS)
import AppKit
import SwiftUI

struct TranscriptRow: Identifiable {
	// Two rows with one stamp look the same, so the one on show is left alone.
	struct Stamp: Equatable { let item: Item?; let first: Bool }
	let id: Int
	let stamp: Stamp
	// A guess at the height, used until the row is near enough to be measured.
	let guess: CGFloat
	let view: () -> AnyView
}

struct TranscriptList: NSViewRepresentable {
	let rows: [TranscriptRow]
	let unfolded: Set<Int>
	// Changes when the list should go to its end: a message was sent, or the button was pressed.
	let toEnd: Int
	let start: (item: Int, top: CGFloat)?
	// Where the reader is, or nil at the end, and whether they have gone far enough from it to be offered the way back.
	let moved: ((item: Int, top: CGFloat)?, Bool) -> Void

	func makeNSView(context: Context) -> TranscriptScroll {
		let view = TranscriptScroll()
		view.moved = moved
		view.toEnd = toEnd
		view.unfolded = unfolded
		view.show(rows, start: start)
		return view
	}

	func updateNSView(_ view: TranscriptScroll, context: Context) {
		view.moved = moved
		if view.unfolded != unfolded {
			view.unfolded = unfolded
			view.folding()
		}
		view.show(rows, start: nil)
		if view.toEnd != toEnd {
			view.toEnd = toEnd
			view.goToEnd(animated: !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
		}
	}
}

final class TranscriptScroll: NSScrollView {
	var moved: ((item: Int, top: CGFloat)?, Bool) -> Void = { _, _ in }
	var toEnd = 0
	var unfolded: Set<Int> = []

	private var rows: [TranscriptRow] = []
	private var places = RowLayout()
	private var hosts: [Int: RowHost] = [:]
	private var hold = RowLayout.Hold(row: 0, top: 0)
	// The view stays with the newest output. Only the person's own scrolling, or opening something, ends that.
	private(set) var following = true
	private var width: CGFloat = 0
	// The height the rows were last placed for.
	private var viewHeight: CGFloat = 0
	private var arranging = false
	private var measuring = false
	private var glide: (from: CGFloat, began: CFTimeInterval, link: CADisplayLink)?
	private var swell: (row: Int, from: CGFloat, to: CGFloat, began: CFTimeInterval, link: CADisplayLink)?
	private var foldedAt: CFTimeInterval = -1
	private var reported: (far: Bool, following: Bool)?

	// Rows this far past the view are drawn ahead of the reader, and dropped once they are twice as far.
	private static let ahead: CGFloat = 500

	private final class Page: NSView {
		override var isFlipped: Bool { true }
		weak var list: TranscriptScroll?
		override func layout() {
			super.layout()
			list?.arrange()
		}
	}

	private let page = Page()

	init() {
		super.init(frame: .zero)
		drawsBackground = false
		hasVerticalScroller = true
		autohidesScrollers = true
		automaticallyAdjustsContentInsets = false
		verticalScrollElasticity = .allowed
		horizontalScrollElasticity = .none
		contentView.drawsBackground = false
		contentView.postsBoundsChangedNotifications = true
		page.list = self
		documentView = page
		setAccessibilityIdentifier("transcript")
		NotificationCenter.default.addObserver(self, selector: #selector(scrolled), name: NSView.boundsDidChangeNotification, object: contentView)
	}

	required init?(coder: NSCoder) { fatalError("TranscriptScroll is made in code") }

	override func viewWillMove(toWindow window: NSWindow?) {
		super.viewWillMove(toWindow: window)
		if window == nil { endGlide(); endSwell() }
		if let watch { NSEvent.removeMonitor(watch) }
		watch = window == nil ? nil : NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
			self?.steer(event) == true ? nil : event
		}
	}

	// A scroll bar that is always shown stands over the margin and takes no width, so the transcript and the composer
	// under it keep one left edge whatever the person chose in System Settings.
	override func tile() {
		super.tile()
		contentView.frame = bounds
		if let bar = verticalScroller { bar.frame = NSRect(x: bounds.maxX - bar.frame.width, y: 0, width: bar.frame.width, height: bounds.height) }
		page.needsLayout = true
	}

	// ---- What there is to show ----

	func show(_ new: [TranscriptRow], start: (item: Int, top: CGFloat)?) {
		let held = rows.indices.contains(hold.row) ? rows[hold.row].id : nil
		var known: [Int: (CGFloat, Bool)] = [:]
		let old = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0.stamp) })
		if let swell, !new.contains(where: { $0.id == rows[swell.row].id }) || new.firstIndex(where: { $0.id == rows[swell.row].id }) != swell.row { endSwell() }
		for (index, row) in rows.enumerated() { known[row.id] = (places.heights[index], places.measured[index]) }
		rows = new
		places = RowLayout(new.map { row in
			// A row that changed is measured again, and until then its old height is the best guess.
			guard let (height, measured) = known[row.id] else { return (row.guess, false) }
			return (height, measured && old[row.id] == row.stamp)
		})
		let ids = Set(new.map(\.id))
		for (id, host) in hosts where !ids.contains(id) { host.removeFromSuperview(); hosts[id] = nil }
		for row in new where old[row.id] != row.stamp { hosts[row.id]?.rootView = host(row) }
		if let start, let row = new.firstIndex(where: { $0.id == start.item }) {
			hold = .init(row: row, top: start.top)
			following = false
		} else if let held, let row = new.firstIndex(where: { $0.id == held }) {
			hold.row = row
		} else {
			hold = .init(row: 0, top: 0)
			following = true
		}
		page.needsLayout = true
	}

	private func host(_ row: TranscriptRow) -> AnyView {
		// Held by its top edge, so a row that is opening uncovers what is in it and does not slide it in.
		AnyView(row.view().frame(width: width, alignment: .topLeading).fixedSize(horizontal: false, vertical: true).frame(minHeight: 0, maxHeight: .infinity, alignment: .top))
	}

	// Something was opened or closed. What the person clicked stays under the pointer, even at the end of the list.
	func folding() {
		foldedAt = CACurrentMediaTime()
		endGlide()
		following = false
		hold = places.count > 0 ? places.hold(at: contentView.bounds.minY) : hold
		for host in hosts.values { host.clipsToBounds = true }
		page.needsLayout = true
	}

	func changed(_ id: Int) {
		stale.insert(id)
		page.needsLayout = true
	}

	// Rows whose content wants another height than the one they were given.
	private var stale: Set<Int> = []

	// ---- Placing the rows ----

	fileprivate func arrange() {
		guard !arranging, bounds.width > 0, bounds.height > 0, !rows.isEmpty else { return }
		arranging = true
		defer {
			arranging = false
			// A row that asked for another height while the rows were being placed asked in vain: AppKit forgets a
			// request for layout made during one. It is asked for again once this one is over.
			stale.formIntersection(hosts.keys)
			if !stale.isEmpty { DispatchQueue.main.async { [weak self] in self?.page.needsLayout = true } }
		}
		let view = bounds.height
		viewHeight = view
		if width != bounds.width {
			width = bounds.width
			// Heights are of one width. The old ones are close, so they stay as guesses.
			places = RowLayout(places.heights.map { ($0, false) })
			for row in rows { hosts[row.id]?.rootView = host(row) }
		}
		// Measuring a row can bring another near the view, so this goes on until a pass measures nothing.
		var offset: CGFloat = 0
		for _ in 0 ..< 40 {
			offset = following ? places.end(view) : places.offset(of: hold)
			let shown = places.rows(from: offset - Self.ahead, to: offset + view + Self.ahead)
			var changed = false
			let waiting = stale.isEmpty ? [] : rows.indices.filter { !shown.contains($0) && stale.contains(rows[$0].id) && hosts[rows[$0].id] != nil }
			for row in Array(shown) + waiting where !places.measured[row] || stale.contains(rows[row].id) || hosts[rows[row].id] == nil {
				let id = rows[row].id
				let host = hosts[id] ?? add(row)
				let height = host.height(width)
				let was = places.heights[row]
				let known = places.measured[row]
				stale.remove(id)
				if known, host.superview != nil, abs(height - was) > 1, CACurrentMediaTime() - foldedAt < 0.3, swell?.row != row { startSwell(row, from: was, to: height) }
				let now = swell.map { $0.row == row ? swelled($0) : height } ?? height
				if swell?.row == row { swell?.to = height }
				if places.set(row, now) || !known { changed = true }
			}
			if !changed { break }
		}
		let pulled = self.pulled
		if following {
			// Pulled past the end by a trackpad, the list is AppKit's until it springs back.
			if pulled { offset = contentView.bounds.minY }
		} else {
			// The held row closed and all of it would be above the view: its first line comes to the top.
			if swell == nil, hold.top + places.heights[hold.row] < 0 { offset = places.tops[hold.row] }
			// Past an end only while the person pulls it there, which AppKit springs back by itself.
			let inside = places.clamped(offset, view: view)
			if inside != offset, !pulled { offset = inside }
		}
		if let glide { offset = glided(glide, to: offset) }
		// If what looked like a pull was the content growing shorter, nothing springs back, so this looks once more.
		if pulled { DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in self?.page.needsLayout = true } }
		let size = NSSize(width: width, height: max(view, places.height))
		if page.frame.size != size { page.setFrameSize(size) }
		if abs(contentView.bounds.minY - offset) > 0.01 {
			contentView.setBoundsOrigin(NSPoint(x: 0, y: offset))
			reflectScrolledClipView(contentView)
		}
		for (index, row) in rows.enumerated() {
			guard let host = hosts[row.id] else { continue }
			let frame = NSRect(x: 0, y: places.tops[index], width: width, height: places.heights[index])
			let distance = max(offset - frame.maxY, frame.minY - offset - view)
			if distance > Self.ahead * 2, !host.holdsKeyboard {
				host.removeFromSuperview()
				hosts[row.id] = nil
			} else {
				if host.frame != frame { host.frame = frame }
				host.clipsToBounds = swell?.row == index || CACurrentMediaTime() - foldedAt < 0.1
			}
		}
		hold = places.hold(at: offset)
		report()
		measureAhead()
	}

	// The person is stretching the list past one of its ends.
	private var pulled: Bool { pulling && CACurrentMediaTime() - scrolledAt < 0.15 && (contentView.bounds.minY < 0 || contentView.bounds.minY > places.end(bounds.height)) }
	private var pulling = false

	private func add(_ row: Int) -> RowHost {
		let id = rows[row].id
		let made = RowHost(rootView: host(rows[row]))
		made.changed = { [weak self] in self?.changed(id) }
		made.frame = NSRect(x: 0, y: places.tops[row], width: width, height: places.heights[row])
		// In reading order, which is the order VoiceOver and the Tab key take.
		let next = rows[(row + 1)...].lazy.compactMap { self.hosts[$0.id] }.first
		page.addSubview(made, positioned: next == nil ? .above : .below, relativeTo: next)
		hosts[id] = made
		return made
	}

	// While nothing else goes on, the rows out of sight are measured a few at a time, so the scroll bar tells the truth.
	private func measureAhead() {
		guard !measuring, places.measured.contains(false) else { return }
		measuring = true
		Task { [weak self] in
			while let self {
				try? await Task.sleep(for: .milliseconds(30))
				guard window != nil, width > 0 else { break }
				if CACurrentMediaTime() - scrolledAt < 0.3 { continue }
				guard let row = places.measured.lastIndex(of: false) else { break }
				let spare = RowHost(rootView: host(rows[row]))
				places.set(row, spare.height(width))
				page.needsLayout = true
			}
			self?.measuring = false
		}
	}

	// ---- Moving ----

	private var scrolledAt: CFTimeInterval = 0

	override func scrollWheel(with event: NSEvent) {
		endGlide()
		pulling = event.phase != [] || event.momentumPhase != []
		super.scrollWheel(with: event)
	}

	// ---- What the wheel turns when a block that scrolls is under the pointer ----

	// A table, a block of code and a long output are SwiftUI scroll views inside the rows. Each keeps every wheel event
	// that reaches it, also those it has no use for, so the transcript stopped dead once one came under the pointer.
	// So the events are taken before any view has them, and each movement goes to one view from its start to its end.
	private enum Target {
		// Something over the transcript, or beside it. AppKit delivers those.
		case elsewhere
		// Not clear yet whether the fingers go down or across. What has come so far waits here.
		case open([NSEvent])
		case transcript
		case block(NSScrollView)
	}
	private var target = Target.elsewhere
	private var watch: Any?
	private var turnedAt: TimeInterval = -1

	// Whether the event was dealt with here.
	private func steer(_ event: NSEvent) -> Bool {
		guard let window, event.window === window else { return false }
		if event.phase == [], event.momentumPhase == [] {
			// A mouse's wheel has no start or end. Turned without a pause, it stays with the transcript.
			let going = if case .transcript = target { event.timestamp - turnedAt < 0.3 } else { false }
			if !going { target = aim(event, [event]) ?? .transcript }
			turnedAt = event.timestamp
		} else if event.phase.contains(.mayBegin) || event.phase.contains(.began) {
			var waiting: [NSEvent] = []
			if case .open(let events) = target, event.phase.contains(.began) { waiting = events }
			target = aim(event, waiting + [event]) ?? .open(waiting + [event])
			if case .open = target { return true }
			return give(waiting + [event])
		} else if case .open(let events) = target {
			let ended = !event.phase.isDisjoint(with: [.ended, .cancelled]) || event.momentumPhase != []
			target = aim(event, events + [event]) ?? (ended ? .transcript : .open(events + [event]))
			if case .open = target { return true }
			return give(events + [event])
		}
		return give([event])
	}

	private func give(_ events: [NSEvent]) -> Bool {
		switch target {
		case .elsewhere, .open: return false
		case .transcript: for event in events { scrollWheel(with: event) }
		case .block(let block): for event in events { block.scrollWheel(with: event) }
		}
		return true
	}

	// Where a movement that began with these events goes, or nil while that is not clear.
	private func aim(_ event: NSEvent, _ events: [NSEvent]) -> Target? {
		guard let frame = window?.contentView?.superview, let hit = frame.hitTest(frame.convert(event.locationInWindow, from: nil)), hit.isDescendant(of: self) else { return .elsewhere }
		var blocks: [NSScrollView] = []
		var view: NSView? = hit
		while let next = view, next !== self {
			if let block = next as? NSScrollView { blocks.append(block) }
			view = next.superview
		}
		let across = events.reduce(0) { $0 + $1.scrollingDeltaX }, down = events.reduce(0) { $0 + $1.scrollingDeltaY }
		let wide = blocks.first { ($0.documentView?.frame.width ?? 0) - $0.contentView.bounds.width > 1 }
		let tall = blocks.filter { ($0.documentView?.frame.height ?? 0) - $0.contentView.bounds.height > 1 }
		if wide == nil, tall.isEmpty { return .transcript }
		// The first points of a movement say little about where it is going.
		if event.hasPreciseScrollingDeltas, event.phase != [], abs(across) + abs(down) < 3 { return nil }
		if abs(across) > abs(down) { return wide.map(Target.block) ?? .transcript }
		// A block at its end has no more to show that way, so the transcript goes on.
		let further = tall.first {
			guard let inside = $0.documentView?.frame else { return false }
			return down > 0 ? $0.contentView.bounds.minY - inside.minY > 1 : inside.maxY - $0.contentView.bounds.maxY > 1
		}
		return further.map(Target.block) ?? .transcript
	}

	@objc private func scrolled() {
		guard !arranging, places.count > 0 else { return }
		// The composer grew or shrank and AppKit moved the page to fit. Nobody scrolled away from the end.
		if following, viewHeight != bounds.height { page.needsLayout = true; return }
		scrolledAt = CACurrentMediaTime()
		let offset = contentView.bounds.minY
		let before = places.offset(of: hold)
		hold = places.hold(at: offset)
		if offset >= places.end(bounds.height) - 4 { following = offset >= before - 0.5 || following && offset >= places.end(bounds.height) - 1 }
		else { following = false }
		arrange()
	}

	private func report() {
		let away = places.end(bounds.height) - contentView.bounds.minY
		let far = !following && away > 240
		let place = following || !rows.indices.contains(hold.row) ? nil : (item: rows[hold.row].id, top: hold.top)
		let changed = reported.map { $0.far != far || $0.following != following } ?? true
		reported = (far, following)
		// The place is only remembered. Showing the button changes a view, which must not happen while views are laid out.
		if changed { DispatchQueue.main.async { [moved] in moved(place, far) } } else { moved(place, far) }
	}

	private static let glideTime = 0.38

	func goToEnd(animated: Bool) {
		let from = contentView.bounds.minY
		following = true
		endGlide()
		// A long way is not worth traveling: it starts a screen or so from the end.
		let start = max(from, places.end(bounds.height) - bounds.height * 1.5)
		if animated, window != nil, places.end(bounds.height) - start > 1 {
			glide = (start, CACurrentMediaTime(), link(#selector(tick)))
		}
		page.needsLayout = true
	}

	private func glided(_ glide: (from: CGFloat, began: CFTimeInterval, link: CADisplayLink), to end: CGFloat) -> CGFloat {
		let time = (CACurrentMediaTime() - glide.began) / Self.glideTime
		if time >= 1 { endGlide(); return end }
		return glide.from + (end - glide.from) * Bezier.ease.y(at: max(0, time))
	}

	private func endGlide() { glide?.link.invalidate(); glide = nil }

	// A row that opens grows to its height, and those under it move along.
	private static let swellTime = 0.22

	private func startSwell(_ row: Int, from: CGFloat, to: CGFloat) {
		guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion, window != nil else { return }
		endSwell()
		swell = (row, from, to, CACurrentMediaTime(), link(#selector(tick)))
	}

	private func swelled(_ swell: (row: Int, from: CGFloat, to: CGFloat, began: CFTimeInterval, link: CADisplayLink)) -> CGFloat {
		let time = (CACurrentMediaTime() - swell.began) / Self.swellTime
		return time >= 1 ? swell.to : swell.from + (swell.to - swell.from) * Bezier.ease.y(at: max(0, time))
	}

	// A row cut short in its growing takes its whole height at once, or it would keep the one it had reached.
	private func endSwell() {
		guard let ended = swell else { return }
		swell = nil
		ended.link.invalidate()
		if places.heights.indices.contains(ended.row) { places.set(ended.row, ended.to) }
		page.needsLayout = true
	}

	private func link(_ action: Selector) -> CADisplayLink {
		let link = displayLink(target: self, selector: action)
		link.add(to: .main, forMode: .common)
		return link
	}

	@objc private func tick() {
		if let swell, rows.indices.contains(swell.row) {
			if CACurrentMediaTime() - swell.began >= Self.swellTime { endSwell() } else { places.set(swell.row, swelled(swell)) }
		}
		page.needsLayout = true
	}
}

// One row. It says when its content wants another height, and is asked for that height at the next layout.
private final class RowHost: NSHostingView<AnyView> {
	var changed: () -> Void = {}
	// The height the list last heard of.
	private var given: CGFloat = 0

	required init(rootView: AnyView) {
		super.init(rootView: rootView)
		sizingOptions = [.intrinsicContentSize]
		// The window's toolbar is not this row's business.
		safeAreaRegions = []
		clipsToBounds = false
	}

	required init?(coder: NSCoder) { fatalError("RowHost is made in code") }

	func height(_ width: CGFloat) -> CGFloat {
		if frame.width != width { setFrameSize(NSSize(width: width, height: max(1, frame.height))) }
		layoutSubtreeIfNeeded()
		given = max(0, intrinsicContentSize.height)
		return given
	}

	// SwiftUI lays the row out again when its content changes, and does not say when that changed its height: with the
	// frame set by hand, invalidateIntrinsicContentSize is never called. So the height is read after each layout.
	// Asked for here, the list's own layout still comes before anything is drawn.
	override func layout() {
		super.layout()
		if abs(intrinsicContentSize.height - given) > 0.5 { changed() }
	}

	// A row whose text is selected, or whose field is being written in, is kept however far away it is.
	var holdsKeyboard: Bool { (window?.firstResponder as? NSView)?.isDescendant(of: self) == true }
}
#endif
