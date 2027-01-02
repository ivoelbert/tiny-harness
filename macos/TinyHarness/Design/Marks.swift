// The marks the content is drawn with: the page's icons, from the same 24-unit paths as the sprite in
// public/index.html, the shape that changes while the agent works, the logo, and the small marks for a server, a
// run, and an effort. The window's own chrome (toolbar, sidebar, menus) uses SF Symbols instead.
#if os(macOS)
import AppKit
#else
import UIKit
#endif
import SwiftUI

struct Icon: View {
	let name: String
	var size: CGFloat = 16
	var weight: CGFloat = 1.8

	var body: some View {
		Canvas { ctx, box in
			let s = box.width / 24
			let (stroke, fill) = Self.paths(name, s)
			ctx.stroke(stroke, with: .foreground, style: StrokeStyle(lineWidth: weight * s, lineCap: .square, lineJoin: name == "brain" ? .round : .miter))
			ctx.fill(fill, with: .foreground)
		}
		.frame(width: size, height: size)
		.accessibilityHidden(true)
	}

	private static func paths(_ name: String, _ s: CGFloat) -> (Path, Path) {
		var stroke = Path()
		var fill = Path()
		let p = { (x: CGFloat, y: CGFloat) in CGPoint(x: x * s, y: y * s) }
		func line(_ points: (CGFloat, CGFloat)...) {
			stroke.move(to: p(points[0].0, points[0].1))
			for point in points.dropFirst() { stroke.addLine(to: p(point.0, point.1)) }
		}
		func ring(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat) { stroke.addEllipse(in: CGRect(x: (x - r) * s, y: (y - r) * s, width: 2 * r * s, height: 2 * r * s)) }
		func dot(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat = 1.1) { fill.addEllipse(in: CGRect(x: (x - r) * s, y: (y - r) * s, width: 2 * r * s, height: 2 * r * s)) }
		switch name {
		case "retry":
			line((20, 4), (20, 10), (14, 10))
			stroke.move(to: p(20, 10))
			stroke.addArc(center: p(12, 12), radius: 8 * s, startAngle: .degrees(-14), endAngle: .degrees(14), clockwise: true)
		case "mic":
			stroke.addRoundedRect(in: CGRect(x: 9 * s, y: 2 * s, width: 6 * s, height: 13 * s), cornerSize: CGSize(width: 3 * s, height: 3 * s))
			stroke.move(to: p(5, 11))
			stroke.addArc(center: p(12, 12), radius: 7 * s, startAngle: .degrees(180), endAngle: .degrees(0), clockwise: true)
			stroke.addLine(to: p(19, 11))
			line((12, 19), (12, 22))
		case "terminal": line((5, 7), (10, 12), (5, 17)); line((12.5, 17.5), (19, 17.5))
		case "chevron-right": line((10, 7), (15, 12), (10, 17))
		// The page turns chevron-right half around for "back", as in a project's link to all projects.
		case "chevron-left": line((14, 7), (9, 12), (14, 17))
		case "chevron-down": line((7, 10), (12, 15), (17, 10))
		case "check": line((5, 12.5), (9.5, 17), (19, 7.5))
		case "x": line((17, 7), (7, 17)); line((7, 7), (17, 17))
		case "compose": line((11, 4.5), (4.5, 4.5), (4.5, 19.5), (19.5, 19.5), (19.5, 13)); line((10, 14), (10.6, 10.8), (18.4, 3), (21, 5.6), (13.2, 13.4)); stroke.closeSubpath()
		case "plus": line((12, 5), (12, 19)); line((5, 12), (19, 12))
		case "arrow-up": line((12, 19), (12, 5)); line((6, 11), (12, 5), (18, 11))
		case "arrow-down": line((12, 5), (12, 19)); line((18, 13), (12, 19), (6, 13))
		case "copy": stroke.addRect(CGRect(x: 8.5 * s, y: 8.5 * s, width: 12 * s, height: 12 * s)); line((15.5, 8.5), (15.5, 3.5), (3.5, 3.5), (3.5, 15.5), (8.5, 15.5))
		case "more": dot(5.5, 12, 1.25); dot(12, 12, 1.25); dot(18.5, 12, 1.25)
		case "alert": ring(12, 12, 8.5); line((12, 8), (12, 12.5)); dot(12, 16)
		case "info": ring(12, 12, 8.5); line((12, 11), (12, 16)); dot(12, 8)
		case "logout": line((10, 20), (4.5, 20), (4.5, 4), (10, 4)); line((15, 16), (19, 12), (15, 8)); line((19, 12), (9.5, 12))
		case "calendar": stroke.addRect(CGRect(x: 3.5 * s, y: 5.5 * s, width: 17 * s, height: 15 * s)); line((3.5, 10.5), (20.5, 10.5)); line((8, 3), (8, 8)); line((16, 3), (16, 8))
		case "clock": ring(12, 12, 8.5); line((12, 7), (12, 12.5), (15.5, 14.5))
		case "workflow":
			stroke.addRect(CGRect(x: 3.5 * s, y: 3.5 * s, width: 7 * s, height: 7 * s)); line((7, 10.5), (7, 17), (13, 17)); ring(17, 17, 3.7)
		case "restore":
			line((9, 5), (4, 10), (9, 15)); line((4, 10), (14, 10))
			stroke.addArc(center: p(14, 15), radius: 5 * s, startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: false); stroke.addLine(to: p(11, 20))
		case "hash": line((4, 9), (21, 9)); line((3, 15), (20, 15)); line((10, 4), (7, 20)); line((17, 4), (14, 20))
		case "play": line((8, 5.5), (8, 18.5), (18.5, 12)); stroke.closeSubpath()
		case "pencil":
			stroke.move(to: p(4.5, 19.5)); stroke.addLine(to: p(8.5, 19.5)); stroke.addLine(to: p(18.5, 9.5))
			stroke.addArc(center: p(16.5, 7.5), radius: 2.83 * s, startAngle: .degrees(45), endAngle: .degrees(-135), clockwise: true)
			stroke.addLine(to: p(4.5, 15.5)); stroke.closeSubpath()
			line((13, 7), (17, 11))
		case "trash": line((4, 7), (20, 7)); line((10, 11), (10, 17)); line((14, 11), (14, 17)); line((5.5, 7), (6.5, 21), (17.5, 21), (18.5, 7)); line((9, 7), (9, 3.5), (15, 3.5), (15, 7))
		case "search": ring(10, 10, 7); line((15, 15), (21, 21))
		case "projects": for (x, y) in [(3.0, 3.0), (14, 3), (3, 14), (14, 14)] { stroke.addRect(CGRect(x: x * s, y: y * s, width: 7 * s, height: 7 * s)) }
		case "people":
			ring(9, 8, 3.5)
			stroke.move(to: p(2.5, 20)); stroke.addLine(to: p(2.5, 19))
			stroke.addArc(center: p(9, 19), radius: 6.5 * s, startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false)
			stroke.addLine(to: p(15.5, 20))
			stroke.move(to: p(15.5, 4.8))
			stroke.addArc(center: p(14.25, 8), radius: 3.45 * s, startAngle: .degrees(-68), endAngle: .degrees(68), clockwise: false)
			stroke.move(to: p(17.5, 13))
			stroke.addArc(center: p(15, 19), radius: 6.5 * s, startAngle: .degrees(-67), endAngle: .degrees(0), clockwise: false)
			stroke.addLine(to: p(21.5, 20))
		case "folder": line((2.5, 5), (9.5, 5), (12, 8), (21.5, 8), (21.5, 19), (2.5, 19)); stroke.closeSubpath()
		case "threads": line((6, 4), (6, 20)); line((6, 9), (18, 9)); line((6, 16), (18, 16))
		case "branch":
			ring(6, 18, 2.5); ring(18, 6, 2.5); line((6, 3), (6, 15))
			stroke.move(to: p(18, 9)); stroke.addQuadCurve(to: p(9, 17), control: p(18, 15))
		case "settings": line((3, 7), (7, 7)); line((11, 7), (21, 7)); line((3, 17), (13, 17)); line((17, 17), (21, 17)); ring(9, 7, 2.3); ring(15, 17, 2.3)
		case "padlock":
			stroke.addRect(CGRect(x: 5 * s, y: 10.5 * s, width: 14 * s, height: 10 * s))
			stroke.move(to: p(8.5, 10.5)); stroke.addLine(to: p(8.5, 8))
			stroke.addArc(center: p(12, 8), radius: 3.5 * s, startAngle: .degrees(180), endAngle: .zero, clockwise: false)
			stroke.addLine(to: p(15.5, 10.5))
		case "external": line((14, 4.5), (19.5, 4.5), (19.5, 10)); line((19.5, 4.5), (11, 13)); line((17, 14), (17, 20), (4, 20), (4, 7), (10, 7))
		case "artifact": stroke.addRect(CGRect(x: 3 * s, y: 4.5 * s, width: 18 * s, height: 15 * s)); line((3, 9.5), (21, 9.5)); dot(6.5, 7, 0.9); dot(9.5, 7, 0.9)
		case "phone": stroke.addRect(CGRect(x: 7 * s, y: 2.5 * s, width: 10 * s, height: 19 * s)); line((11, 18.5), (13, 18.5))
		case "screen": stroke.addRect(CGRect(x: 2.5 * s, y: 4 * s, width: 19 * s, height: 12.5 * s)); line((12, 16.5), (12, 20.5)); line((8, 20.5), (16, 20.5))
		case "globe":
			ring(12, 12, 8.75); line((3.5, 12), (20.5, 12))
			for side in [7.0, 17.0] {
				stroke.move(to: p(12, 3.5)); stroke.addCurve(to: p(12, 20.5), control1: p(side, 8.5), control2: p(side, 15.5))
			}
		case "plug":
			line((9, 3), (9, 7)); line((15, 3), (15, 7)); line((7, 11), (7, 7), (17, 7), (17, 11))
			stroke.addArc(center: p(12, 11), radius: 5 * s, startAngle: .zero, endAngle: .degrees(180), clockwise: false)
			line((12, 16), (12, 21))
		case "appearance":
			ring(12, 12, 4); for (a, b, c, d) in [(12.0, 2.0, 12.0, 4.0), (12, 20, 12, 22), (2, 12, 4, 12), (20, 12, 22, 12), (4.9, 4.9, 6.3, 6.3), (17.7, 17.7, 19.1, 19.1), (4.9, 19.1, 6.3, 17.7), (17.7, 6.3, 19.1, 4.9)] { line((a, b), (c, d)) }
		case "spark":
			stroke.move(to: p(12, 3.5))
			stroke.addCurve(to: p(19, 10.5), control1: p(12.6, 7.9), control2: p(14.6, 9.9))
			stroke.addCurve(to: p(12, 17.5), control1: p(14.6, 11.1), control2: p(12.6, 13.1))
			stroke.addCurve(to: p(5, 10.5), control1: p(11.4, 13.1), control2: p(9.4, 11.1))
			stroke.addCurve(to: p(12, 3.5), control1: p(9.4, 9.9), control2: p(11.4, 7.9))
			stroke.closeSubpath()
		case "brain":
			// The left half, one curve to a lobe. The right half is the same, mirrored.
			let lobes: [(CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat)] = [
				(12.0, 3.8, 10.7, 2.8, 9.2, 2.8),
				(7.4, 2.8, 6.1, 4, 6.1, 5.8),
				(4.2, 6.2, 2.9, 7.6, 2.9, 9.4),
				(2.9, 10.3, 3.2, 11.1, 3.7, 11.7),
				(2.7, 12.5, 2.2, 13.5, 2.2, 14.6),
				(2.2, 16.4, 3.4, 17.8, 5.1, 18.1),
				(5.4, 20, 6.9, 21.2, 8.7, 21.2),
				(10.6, 21.2, 12, 19.9, 12, 18),
			]
			for mirrored in [false, true] {
				let q = { (x: CGFloat, y: CGFloat) in p(mirrored ? 24 - x : x, y) }
				stroke.move(to: q(12, 5.6))
				for (ax, ay, bx, by, x, y) in lobes { stroke.addCurve(to: q(x, y), control1: q(ax, ay), control2: q(bx, by)) }
			}
			line((12, 5.6), (12, 18))
		default: break
		}
		return (stroke, fill)
	}
}

// A running turn is one shape changing: a yellow triangle, a red square, a blue circle, and back. Each outline has the
// same 24 points, cast from the middle at the same angles, so one melts into the next. Every mark starts from the same
// moment, so the marks by the title, in the list, and beside the timer move together.
//
// Core Animation runs it, not SwiftUI. A mark shows for as long as a session works, which can be hours, and a
// TimelineView drew every mark again on the main thread at each screen refresh: three marks cost 7% of a core while
// the app did nothing, and macOS reported the app for its battery use. A layer's animation is handed to the system
// once and costs the app nothing after that (docs/mac-app.md, "Performance").
struct Morph: View {
	var size: CGFloat = 14
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	static let period = 2.4
	private static func points(_ values: [CGFloat]) -> [CGPoint] { stride(from: 0, to: values.count, by: 2).map { CGPoint(x: values[$0] / 100, y: values[$0 + 1] / 100) } }
	static let triangle = points([50, 6.7, 60.6, 25, 66.7, 35.5, 71.1, 43.3, 75, 50, 78.9, 56.7, 83.3, 64.4, 89.4, 75, 100, 93.3, 78.9, 93.3, 66.7, 93.3, 57.7, 93.3, 50, 93.3, 42.3, 93.3, 33.3, 93.3, 21.1, 93.3, 0, 93.3, 10.6, 75, 16.7, 64.4, 21.1, 56.7, 25, 50, 28.9, 43.3, 33.3, 35.5, 39.4, 25])
	static let square = points([50, 0, 63.4, 0, 78.9, 0, 100, 0, 100, 21.1, 100, 36.6, 100, 50, 100, 63.4, 100, 78.9, 100, 100, 78.9, 100, 63.4, 100, 50, 100, 36.6, 100, 21.1, 100, 0, 100, 0, 78.9, 0, 63.4, 0, 50, 0, 36.6, 0, 21.1, 0, 0, 21.1, 0, 36.6, 0])
	static let circle = points([50, 0, 62.9, 1.7, 75, 6.7, 85.4, 14.6, 93.3, 25, 98.3, 37.1, 100, 50, 98.3, 62.9, 93.3, 75, 85.4, 85.4, 75, 93.3, 62.9, 98.3, 50, 100, 37.1, 98.3, 25, 93.3, 14.6, 85.4, 6.7, 75, 1.7, 62.9, 0, 50, 1.7, 37.1, 6.7, 25, 14.6, 14.6, 25, 6.7, 37.1, 1.7])

	var body: some View {
		// The layer is laid over a blank square, so the mark has no text baseline of its own: a row lines its
		// disclosure arrow up with the first baseline in it, and an AppKit view would offer its top edge as one.
		Color.clear.frame(width: size, height: size)
			.overlay { MorphMark(still: reduceMotion) }
			.accessibilityHidden(true)
	}
}

// Work in a list of sessions, where one glance has to tell it from an unread dot: a yellow triangle that tips onto its
// next side and is the same triangle again, on the same clock as the changing shape.
struct Tip: View {
	var size: CGFloat = 11
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	var body: some View {
		Color.clear.frame(width: size, height: size)
			.overlay { MorphMark(still: reduceMotion, tips: true) }
			.accessibilityHidden(true)
	}
}

#if os(macOS)

private struct MorphMark: NSViewRepresentable {
	let still: Bool
	var tips = false
	func makeNSView(context: Context) -> MorphView { MorphView(tips: tips) }
	func updateNSView(_ view: MorphView, context: Context) { view.still = still }
}

final class MorphView: NSView {
	// With motion reduced the mark is the yellow triangle and does not change.
	var still = false { didSet { if still != oldValue { run() } } }
	private let shape: CAShapeLayer & Turning

	init(tips: Bool) {
		shape = tips ? TipLayer() : MorphLayer()
		super.init(frame: .zero)
		wantsLayer = true
		layer?.addSublayer(shape)
	}

	required init?(coder: NSCoder) { fatalError("MorphView is made in code") }

	// A click on a row passes through its mark.
	override func hitTest(_ point: NSPoint) -> NSView? { nil }

	override func layout() {
		super.layout()
		run()
	}

	// A layer forgets its animations when its view leaves the window, and its colors are set for one appearance.
	override func viewDidMoveToWindow() {
		super.viewDidMoveToWindow()
		run()
	}

	override func viewDidChangeEffectiveAppearance() {
		super.viewDidChangeEffectiveAppearance()
		run()
	}

	private func run() {
		guard window != nil, bounds.width > 0 else { return }
		var colors: [CGColor] = []
		effectiveAppearance.performAsCurrentDrawingAppearance { colors = MorphLayer.colors.map(\.cgColor) }
		// The view's y axis points up and the outlines are written with y pointing down.
		shape.run(in: bounds, flipped: true, colors: colors, still: still)
	}
}

#else

private struct MorphMark: UIViewRepresentable {
	let still: Bool
	var tips = false
	func makeUIView(context: Context) -> MorphView { MorphView(tips: tips) }
	func updateUIView(_ view: MorphView, context: Context) { view.still = still }
}

final class MorphView: UIView {
	// With motion reduced the mark is the yellow triangle and does not change.
	var still = false { didSet { if still != oldValue { run() } } }
	private let shape: CAShapeLayer & Turning

	init(tips: Bool) {
		shape = tips ? TipLayer() : MorphLayer()
		super.init(frame: .zero)
		// A tap on a row passes through its mark.
		isUserInteractionEnabled = false
		backgroundColor = .clear
		layer.addSublayer(shape)
		registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: MorphView, _) in view.run() }
		// The iPhone takes every layer's animations away when the app leaves the screen.
		NotificationCenter.default.addObserver(self, selector: #selector(returned), name: UIApplication.willEnterForegroundNotification, object: nil)
	}

	required init?(coder: NSCoder) { fatalError("MorphView is made in code") }

	override func layoutSubviews() {
		super.layoutSubviews()
		run()
	}

	// A layer forgets its animations when its view leaves the window, and its colors are set for one appearance.
	override func didMoveToWindow() {
		super.didMoveToWindow()
		run()
	}

	@objc private func returned() { run() }

	private func run() {
		guard window != nil, bounds.width > 0 else { return }
		shape.run(in: bounds, flipped: false, colors: MorphLayer.colors.map { $0.resolvedColor(with: traitCollection).cgColor }, still: still)
	}
}

#endif

// A shape that moves while work goes on. Core Animation repeats it, so it costs the app nothing.
protocol Turning {
	func run(in box: CGRect, flipped: Bool, colors: [CGColor], still: Bool)
}

extension CAAnimation {
	// Each mark begins at the last whole period of one clock, so all of them are at the same point of the change.
	func repeats(every period: Double, on layer: CALayer) {
		duration = period
		repeatCount = .infinity
		isRemovedOnCompletion = false
		let now = layer.convertTime(CACurrentMediaTime(), from: nil)
		beginTime = now - now.truncatingRemainder(dividingBy: period)
	}
}

// The triangle turns about its own middle, which sits a little below the row's, as the shape's weight does.
final class TipLayer: CAShapeLayer, Turning {
	func run(in box: CGRect, flipped: Bool, colors: [CGColor], still: Bool) {
		let middle = CGPoint(x: 0.5, y: 0.64), reach = box.width * 0.58
		func y(_ value: CGFloat) -> CGFloat { flipped ? box.height - value : value }
		let path = CGMutablePath()
		path.addLines(between: [(0, -1), (0.866, 0.5), (-0.866, 0.5)].map { CGPoint(x: middle.x * box.width + $0.0 * reach, y: y(middle.y * box.height + $0.1 * reach)) })
		path.closeSubpath()
		CATransaction.begin()
		CATransaction.setDisableActions(true)
		removeAllAnimations()
		anchorPoint = CGPoint(x: middle.x, y: flipped ? 1 - middle.y : middle.y)
		frame = box
		self.path = path
		fillColor = colors[0]
		CATransaction.commit()
		guard !still else { return }
		let turn = CAKeyframeAnimation(keyPath: "transform.rotation.z")
		let third = (flipped ? -1 : 1) * 2 * Double.pi / 3
		turn.values = [0, 0, third, third]
		turn.keyTimes = [0, 0.35, 0.85, 1]
		turn.timingFunctions = Array(repeating: CAMediaTimingFunction(controlPoints: 0.2, 0, 0, 1), count: 3)
		turn.repeats(every: 1.8, on: self)
		add(turn, forKey: "tip")
	}
}

// The changing shape itself, which both platforms' views hold.
final class MorphLayer: CAShapeLayer, Turning {
	@MainActor static var colors: [NativeColor] { [Th.Native.yellow, Th.Native.red, Th.Native.blueMark] }

	private func outline(_ points: [CGPoint], in box: CGRect, flipped: Bool) -> CGPath {
		let path = CGMutablePath()
		path.addLines(between: points.map { CGPoint(x: $0.x * box.width, y: (flipped ? 1 - $0.y : $0.y) * box.height) })
		path.closeSubpath()
		return path
	}

	func run(in box: CGRect, flipped: Bool, colors: [CGColor], still: Bool) {
		let paths = [Morph.triangle, Morph.square, Morph.circle].map { outline($0, in: box, flipped: flipped) }
		// The shape is its color and nothing else: no edge, in the list or anywhere.
		CATransaction.begin()
		CATransaction.setDisableActions(true)
		frame = box
		path = paths[0]
		fillColor = colors[0]
		CATransaction.commit()
		removeAllAnimations()
		guard !still else { return }

		// The keyframes of the page's CSS animation: 0–22% triangle, 33–55% square, 66–88% circle, then back.
		let order = [0, 0, 1, 1, 2, 2, 0]
		func keyframes(_ key: String, _ values: [Any]) -> CAKeyframeAnimation {
			let animation = CAKeyframeAnimation(keyPath: key)
			animation.values = order.map { values[$0] }
			animation.keyTimes = [0, 0.22, 0.33, 0.55, 0.66, 0.88, 1]
			animation.timingFunctions = Array(repeating: CAMediaTimingFunction(controlPoints: 0.2, 0, 0, 1), count: order.count - 1)
			return animation
		}
		let morph = CAAnimationGroup()
		morph.animations = [keyframes("path", paths), keyframes("fillColor", colors)]
		morph.repeats(every: Morph.period, on: self)
		add(morph, forKey: "morph")
	}
}

// The mark: a red square with a white prompt and a yellow cursor, which blinks while a turn runs.
struct Logo: View {
	var size: CGFloat = 22
	var blinking = false

	var body: some View {
		TimelineView(.periodic(from: .now, by: 0.55)) { context in
			let hidden = blinking && Int(context.date.timeIntervalSinceReferenceDate / 0.55) % 2 == 1
			Canvas { ctx, box in
				let s = box.width / 24
				ctx.fill(Path(CGRect(x: s, y: s, width: 22 * s, height: 22 * s)), with: .color(Th.red))
				var prompt = Path()
				prompt.move(to: CGPoint(x: 7.25 * s, y: 8.75 * s))
				prompt.addLine(to: CGPoint(x: 10.5 * s, y: 12 * s))
				prompt.addLine(to: CGPoint(x: 7.25 * s, y: 15.25 * s))
				ctx.stroke(prompt, with: .color(Th.white), style: StrokeStyle(lineWidth: 2.2 * s, lineCap: .square, lineJoin: .miter))
				if !hidden {
					var cursor = Path()
					cursor.move(to: CGPoint(x: 12.75 * s, y: 15.5 * s))
					cursor.addLine(to: CGPoint(x: 16.75 * s, y: 15.5 * s))
					ctx.stroke(cursor, with: .color(Th.yellow), lineWidth: 2.2 * s)
				}
			}
		}
		.frame(width: size, height: size)
		.accessibilityHidden(true)
	}
}

struct Triangle: Shape {
	func path(in rect: CGRect) -> Path {
		Path { p in
			p.move(to: CGPoint(x: rect.midX, y: rect.minY))
			p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
			p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
			p.closeSubpath()
		}
	}
}

// What the agent did, as a shape. A square is the machine it works on, a circle a service the person connected, and a
// triangle another agent it set to work. A row of them is how a turn went, at a glance; larger, each heads its step.
struct Mark: View {
	enum Kind { case command, service, thread, failed }
	let kind: Kind
	var size: CGFloat = 8

	init(_ kind: Kind, size: CGFloat = 8) {
		self.kind = kind
		self.size = size
	}

	private var color: Color {
		switch kind {
		case .command: Th.ink
		case .service: Th.blueMark
		case .thread: Th.yellow
		case .failed: Th.red
		}
	}

	private var shape: AnyShape {
		switch kind {
		case .command, .failed: AnyShape(RoundedRectangle(cornerRadius: size * 0.2, style: .continuous))
		case .service: AnyShape(Circle())
		case .thread: AnyShape(Triangle())
		}
	}

	var body: some View {
		shape.fill(color)
			.overlay {
				if size >= 14 {
					switch kind {
					case .command: Icon(name: "terminal", size: size * 0.72, weight: 2.4).foregroundStyle(Th.bg)
					case .failed: Icon(name: "x", size: size * 0.72, weight: 2.6).foregroundStyle(Th.white)
					default: EmptyView()
					}
				}
			}
			.frame(width: size, height: size)
			.accessibilityHidden(true)
	}
}

// Waiting on the network: a small square that turns a quarter at a time.
struct Spinner: View {
	var size: CGFloat = 9
	var body: some View {
		TimelineView(.animation) { context in
			let t = context.date.timeIntervalSinceReferenceDate / 0.9
			let turn = (t.rounded(.down) + Bezier.ease.y(at: t - t.rounded(.down))) * 90
			Rectangle().frame(width: size, height: size).rotationEffect(.degrees(turn))
		}
		.frame(width: size * 1.5, height: size * 1.5)
	}
}

// A server's mark: a yellow square with its logo when the app has one, otherwise its first letter (markOf in
// public/connections.js).
struct ServerMark: View {
	static let logos: Set<String> = ["github", "slack", "gmail", "google-drive", "google-calendar"]
	let name: String
	let title: String
	var size: CGFloat = 22

	var body: some View {
		let large = size > 30
		Group {
			if Self.logos.contains(name) {
				Image(name).renderingMode(.template).resizable().scaledToFit().frame(width: large ? 18 : 13, height: large ? 18 : 13)
			} else {
				Text(title.prefix(1).uppercased()).font(.jost(large ? 15 : 11.5, 700))
			}
		}
		.foregroundStyle(Th.black)
		.frame(width: size, height: size)
		.background(Th.yellow, in: RoundedRectangle(cornerRadius: size * 0.27, style: .continuous))
		.accessibilityHidden(true)
	}
}

// Who does a step of a workflow (whoMark in public/map.js): the agent's triangle, the person's circle, or the sign of
// what a command reaches.
struct WhoMark: View {
	// What a sign stands on: a quiet square, a lighter one on the black box a map starts with, ink where a track starts,
	// or nothing inside a pill.
	enum Ground { case quiet, onInk, ink, none }
	let who: String
	var size: CGFloat = 28
	var ground = Ground.quiet

	private static let signs = ["calendar": "calendar", "wait": "clock", "command": "terminal", "each": "retry"]
	private static let logos: Set<String> = ["github", "slack", "gmail", "google-drive", "google-calendar", "cloudflare", "linear", "notion", "sentry", "figma", "stripe", "posthog", "vercel"]

	var body: some View {
		Group {
			switch who {
			case "agent", "together": Triangle().fill(Th.yellow).frame(width: size * 0.82, height: size * 0.71)
			case "you": Circle().fill(Th.blueMark).frame(width: size * 0.75, height: size * 0.75)
			default:
				let sign = ground == .none ? size * 0.92 : size * 0.54
				Group {
					if Self.logos.contains(who) { Image(who).renderingMode(.template).resizable().scaledToFit().frame(width: sign, height: sign) }
					else { Icon(name: Self.signs[who] ?? "plug", size: ground == .none ? sign : size * 0.57) }
				}
				.frame(width: size, height: size)
				.background(fill, in: RoundedRectangle(cornerRadius: size * 0.28, style: .continuous))
			}
		}
		.frame(width: size, height: size)
		.accessibilityHidden(true)
	}

	private var fill: Color {
		switch ground {
		case .quiet: Th.fill
		case .onInk: Th.bg.opacity(0.18)
		case .ink: Th.ink
		case .none: .clear
		}
	}
}

// How a run went: a clock until it happens, a check once it did, a cross in the red square when it failed, the stop sign
// when it was stopped, two chevrons when it was skipped, and two bars while it waits for a time. A blue dot waits for the
// person. A run going now is the agent's changing shape, on every mark's one clock. The page draws the same signs
// (i-run-* in public/index.html).
struct RunMark: View {
	let state: String

	var body: some View {
		Group {
			switch state {
			case "running": Morph(size: 10)
			case "waiting": Circle().fill(Th.blueMark).frame(width: 9, height: 9)
			case "paused": sign(Th.ink2) { $0.addLines([CGPoint(x: 4, y: 2.2), CGPoint(x: 4, y: 9.8)]); $0.addLines([CGPoint(x: 8, y: 2.2), CGPoint(x: 8, y: 9.8)]) }
			case "planned":
				sign(Th.ink3, width: 1.2) {
					$0.addEllipse(in: CGRect(x: 1.1, y: 1.1, width: 9.8, height: 9.8))
					$0.addLines([CGPoint(x: 6, y: 3.3), CGPoint(x: 6, y: 6.2), CGPoint(x: 7.9, y: 7.3)])
				}
			case "failed":
				sign(Th.white) { $0.addLines([CGPoint(x: 3.4, y: 3.4), CGPoint(x: 8.6, y: 8.6)]); $0.addLines([CGPoint(x: 8.6, y: 3.4), CGPoint(x: 3.4, y: 8.6)]) }
					.background(Th.red)
			case "stopped":
				Rectangle().strokeBorder(Th.red, lineWidth: 1.5)
					.overlay { Rectangle().fill(Th.red).frame(width: 4, height: 4) }
			case "skipped":
				sign(Th.ink3) {
					$0.addLines([CGPoint(x: 1.8, y: 2.8), CGPoint(x: 5, y: 6), CGPoint(x: 1.8, y: 9.2)])
					$0.addLines([CGPoint(x: 6.4, y: 2.8), CGPoint(x: 9.6, y: 6), CGPoint(x: 6.4, y: 9.2)])
				}
			default: sign(Th.ink2) { $0.addLines([CGPoint(x: 1.8, y: 6.4), CGPoint(x: 4.7, y: 9.3), CGPoint(x: 10.2, y: 3.2)]) }
			}
		}
		.frame(width: 12, height: 12)
		.accessibilityHidden(true)
	}

	private func sign(_ color: Color, width: CGFloat = 1.5, _ draw: (inout Path) -> Void) -> some View {
		Path(draw).stroke(color, style: StrokeStyle(lineWidth: width, lineCap: .square)).frame(width: 12, height: 12)
	}
}

// Effort is a stair of the available steps, lit up to the one chosen, with the chosen step in red.
struct EffortStair: View {
	let level: Int
	let count: Int
	var height: CGFloat = 12

	var body: some View {
		HStack(alignment: .bottom, spacing: 1.5) {
			ForEach(0 ..< count, id: \.self) { index in
				Rectangle().fill(index == level ? Th.red : index < level ? Th.ink : Th.fillStrong)
					.frame(width: 3, height: height * CGFloat(index + 1) / CGFloat(count))
			}
		}
		.frame(height: height, alignment: .bottom)
		.animation(Th.ease(0.2), value: level)
		.accessibilityHidden(true)
	}
}

// A project's emblem (Core/Emblem.swift): its shapes in ink on a quiet ground. Its form tells it apart, never a color.
struct EmblemMark: View {
	@Environment(\.rowLit) private var lit
	let emblem: String
	var size: CGFloat = 32
	// A button that is only an emblem draws the ground itself (EmblemStyle).
	var grounded = true

	private struct Cuts: Shape {
		let emblem: String

		func path(in rect: CGRect) -> Path {
			let side = rect.width / 3.2
			return Path { p in
				for (index, digit) in emblem.enumerated() {
					let cut = digit.wholeNumberValue ?? 8
					let box = CGRect(x: rect.minX + side * (0.6 + CGFloat(index % 2)), y: rect.minY + side * (0.6 + CGFloat(index / 2)), width: side, height: side)
					// The corner a quarter disc or a triangle fills, clockwise from the top left. Every outline runs clockwise,
					// so neighbors join without a seam.
					let corners = [CGPoint(x: box.minX, y: box.minY), CGPoint(x: box.maxX, y: box.minY), CGPoint(x: box.maxX, y: box.maxY), CGPoint(x: box.minX, y: box.maxY)]
					let corner = cut % 4
					switch cut {
					case 0 ... 3:
						p.move(to: corners[corner])
						p.addRelativeArc(center: corners[corner], radius: side, startAngle: .degrees(90 * Double(corner)), delta: .degrees(90))
						p.closeSubpath()
					case 4 ... 7:
						p.addLines([corners[corner], corners[(corner + 1) % 4], corners[(corner + 3) % 4]])
						p.closeSubpath()
					case 8: p.addRect(box)
					default: p.addEllipse(in: box)
					}
				}
			}
		}
	}

	static func corner(_ size: CGFloat) -> RoundedRectangle { RoundedRectangle(cornerRadius: size > 60 ? 14 : size > 48 ? 11 : size > 40 ? 9 : 7, style: .continuous) }

	var body: some View {
		Cuts(emblem: emblem).fill(Th.ink)
			.frame(width: size, height: size)
			.background { if grounded { Self.corner(size).fill(lit ? Th.surface : Th.fill) } }
			.accessibilityHidden(true)
	}
}

// A picture someone uploaded for a project, in its own colors. Its ground shows until it is read, and its edge keeps a
// white one from dissolving into the page.
struct IconMark: View {
	let image: CGImage?
	var size: CGFloat = 32

	var body: some View {
		let corner = EmblemMark.corner(size)
		corner.fill(Th.fill)
			.overlay { if let image { Image(decorative: image, scale: 1).resizable().interpolation(.high) } }
			.clipShape(corner)
			.overlay { corner.strokeBorder(Th.ink.opacity(0.12)) }
			.frame(width: size, height: size)
			.accessibilityHidden(true)
	}
}

// How a project looks: its own icon, or its emblem.
struct ProjectMark: View {
	@Environment(AppModel.self) private var app
	let project: Project
	var size: CGFloat = 32
	var grounded = true
	@State private var loaded: (version: String, image: CGImage)?

	var body: some View {
		if let icon = project.icon {
			IconMark(image: app.icons.cached(project) ?? (loaded?.version == icon ? loaded?.image : nil), size: size)
				.task(id: icon) {
					guard app.icons.cached(project) == nil, let image = await app.icons.picture(project), !Task.isCancelled else { return }
					loaded = (icon, image)
				}
		} else {
			EmblemMark(emblem: project.shownEmblem, size: size, grounded: grounded)
		}
	}
}

// Who is in a project, the person reading first and in their blue.
struct PeopleMarks: View {
	@Environment(AppModel.self) private var app
	let others: [Person]
	var room = 4

	var body: some View {
		let shown = others.count > room - 1 ? Array(others.prefix(room - 2)) : others
		HStack(spacing: 3) {
			PersonMark(person: Person(id: "", name: app.me?.profile?.name ?? "You"), size: 20, mine: true)
			ForEach(shown) { PersonMark(person: $0, size: 20) }
			if shown.count < others.count {
				Text("+\(others.count - shown.count)").font(.system(size: 10, weight: .semibold)).foregroundStyle(.secondary)
					.frame(width: 20, height: 20).background(.quaternary, in: Circle())
					.help(others.dropFirst(shown.count).map(\.name).joined(separator: ", "))
			}
		}
		.accessibilityElement(children: .ignore)
		.accessibilityLabel((["You"] + others.map(\.name)).joined(separator: ", "))
	}
}

// The person: their photo in a circle, or their initial on their blue.
struct Avatar: View {
	let name: String
	let image: CGImage?
	var size: CGFloat = 28

	var body: some View {
		ZStack {
			Circle().fill(Th.blue)
			Text(name.prefix(1).uppercased()).font(.jost(size * 0.45, 600)).foregroundStyle(Th.white)
			if let image { Image(decorative: image, scale: 1).resizable().interpolation(.high).scaledToFill().clipShape(Circle()) }
		}
		.frame(width: size, height: size)
		.accessibilityHidden(true)
	}
}

// Keep the whole screenshot visible, including the edges of a tall phone screen.
struct ImagePreview: View {
	let picture: Picture
	let side: CGFloat

	var body: some View {
		Image(native: Pictures.image(picture))
			.resizable().interpolation(.high).scaledToFit()
			.frame(width: side, height: side)
			.background(Th.fill)
			.framed()
			.accessibilityLabel("Image")
	}
}

// Reuse decoded pictures without keeping every past draft in memory.
@MainActor
enum Pictures {
	private static let images = NSCache<NSUUID, NativeImage>()

	// A picture's points are its pixels, whatever density its file claims.
	static func image(_ picture: Picture) -> NativeImage {
		if let image = images.object(forKey: picture.id as NSUUID) { return image }
		#if os(macOS)
		let image = NSImage(data: picture.data) ?? NSImage()
		image.size = picture.size
		#else
		let image = UIImage(data: picture.data, scale: 1) ?? UIImage()
		#endif
		images.setObject(image, forKey: picture.id as NSUUID)
		return image
	}

	// The picture as a file, for the viewer (Sheets/PictureSheet.swift).
	static func file(_ picture: Picture) -> URL? {
		let directory = FileManager.default.temporaryDirectory.appending(path: "tiny-harness-pictures")
		let url = directory.appending(path: "Picture \(picture.id.uuidString.prefix(8)).png")
		if FileManager.default.fileExists(atPath: url.path) { return url }
		#if os(macOS)
		guard let tiff = image(picture).tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else { return nil }
		#else
		guard let png = image(picture).pngData() else { return nil }
		#endif
		try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
		return (try? png.write(to: url)) == nil ? nil : url
	}
}
