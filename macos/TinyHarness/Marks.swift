// The page's icons, drawn from the same 24-unit paths as the sprite in public/index.html, and the shape that changes
// while the agent works.
import SwiftUI

struct Icon: View {
	let name: String
	var size: CGFloat = 16
	var weight: CGFloat = 1.8

	var body: some View {
		Canvas { ctx, box in
			let s = box.width / 24
			let (stroke, fill) = Self.paths(name, s)
			ctx.stroke(stroke, with: .foreground, style: StrokeStyle(lineWidth: weight * s, lineCap: .square, lineJoin: .miter))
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
		case "terminal": line((5, 7), (10, 12), (5, 17)); line((12.5, 17.5), (19, 17.5))
		case "chevron-right": line((10, 7), (15, 12), (10, 17))
		// The page turns chevron-right half around for "back", as in a project's link to all projects.
		case "chevron-left": line((14, 7), (9, 12), (14, 17))
		case "chevron-down": line((7, 10), (12, 15), (17, 10))
		case "check": line((5, 12.5), (9.5, 17), (19, 7.5))
		case "x": line((17, 7), (7, 17)); line((7, 7), (17, 17))
		case "plus": line((12, 5), (12, 19)); line((5, 12), (19, 12))
		case "arrow-up": line((12, 19), (12, 5)); line((6, 11), (12, 5), (18, 11))
		case "arrow-down": line((12, 5), (12, 19)); line((18, 13), (12, 19), (6, 13))
		case "copy": stroke.addRect(CGRect(x: 8.5 * s, y: 8.5 * s, width: 12 * s, height: 12 * s)); line((15.5, 8.5), (15.5, 3.5), (3.5, 3.5), (3.5, 15.5), (8.5, 15.5))
		case "more": dot(5.5, 12, 1.25); dot(12, 12, 1.25); dot(18.5, 12, 1.25)
		case "alert": ring(12, 12, 8.5); line((12, 8), (12, 12.5)); dot(12, 16)
		case "info": ring(12, 12, 8.5); line((12, 11), (12, 16)); dot(12, 8)
		case "logout": line((10, 20), (4.5, 20), (4.5, 4), (10, 4)); line((15, 16), (19, 12), (15, 8)); line((19, 12), (9.5, 12))
		case "calendar": stroke.addRect(CGRect(x: 3.5 * s, y: 5.5 * s, width: 17 * s, height: 15 * s)); line((3.5, 10.5), (20.5, 10.5)); line((8, 3), (8, 8)); line((16, 3), (16, 8))
		case "play": line((8, 5.5), (8, 18.5), (18.5, 12)); stroke.closeSubpath()
		case "pencil":
			stroke.move(to: p(4.5, 19.5)); stroke.addLine(to: p(8.5, 19.5)); stroke.addLine(to: p(18.5, 9.5))
			stroke.addArc(center: p(16.5, 7.5), radius: 2.83 * s, startAngle: .degrees(45), endAngle: .degrees(-135), clockwise: true)
			stroke.addLine(to: p(4.5, 15.5)); stroke.closeSubpath()
			line((13, 7), (17, 11))
		case "trash": line((4, 7), (20, 7)); line((10, 11), (10, 17)); line((14, 11), (14, 17)); line((5.5, 7), (6.5, 21), (17.5, 21), (18.5, 7)); line((9, 7), (9, 3.5), (15, 3.5), (15, 7))
		case "search": ring(10, 10, 7); line((15, 15), (21, 21))
		case "projects": for (x, y) in [(3.0, 3.0), (14, 3), (3, 14), (14, 14)] { stroke.addRect(CGRect(x: x * s, y: y * s, width: 7 * s, height: 7 * s)) }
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
		default: break
		}
		return (stroke, fill)
	}
}

// A running turn is one shape changing: a yellow triangle, a red square, a blue circle, and back. Each outline has the
// same 24 points, cast from the middle at the same angles, so one melts into the next. Every mark reads one clock, so
// the marks by the title, in the list, and beside the timer move together.
struct Morph: View {
	var size: CGFloat = 14
	// On the open session's yellow row, the triangle keeps a thin ink edge so it does not vanish into the row.
	var edged = false
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	static let period = 2.4
	private static func points(_ values: [CGFloat]) -> [CGPoint] { stride(from: 0, to: values.count, by: 2).map { CGPoint(x: values[$0] / 100, y: values[$0 + 1] / 100) } }
	static let triangle = points([50, 6.7, 60.6, 25, 66.7, 35.5, 71.1, 43.3, 75, 50, 78.9, 56.7, 83.3, 64.4, 89.4, 75, 100, 93.3, 78.9, 93.3, 66.7, 93.3, 57.7, 93.3, 50, 93.3, 42.3, 93.3, 33.3, 93.3, 21.1, 93.3, 0, 93.3, 10.6, 75, 16.7, 64.4, 21.1, 56.7, 25, 50, 28.9, 43.3, 33.3, 35.5, 39.4, 25])
	static let square = points([50, 0, 63.4, 0, 78.9, 0, 100, 0, 100, 21.1, 100, 36.6, 100, 50, 100, 63.4, 100, 78.9, 100, 100, 78.9, 100, 63.4, 100, 50, 100, 36.6, 100, 21.1, 100, 0, 100, 0, 78.9, 0, 63.4, 0, 50, 0, 36.6, 0, 21.1, 0, 0, 21.1, 0, 36.6, 0])
	static let circle = points([50, 0, 62.9, 1.7, 75, 6.7, 85.4, 14.6, 93.3, 25, 98.3, 37.1, 100, 50, 98.3, 62.9, 93.3, 75, 85.4, 85.4, 75, 93.3, 62.9, 98.3, 50, 100, 37.1, 98.3, 25, 93.3, 14.6, 85.4, 6.7, 75, 1.7, 62.9, 0, 50, 1.7, 37.1, 6.7, 25, 14.6, 14.6, 25, 6.7, 37.1, 1.7])

	// The keyframes of the CSS animation: 0–22% triangle, 33–55% square, 66–88% circle.
	private static let frames: [(at: Double, shape: Int)] = [(0, 0), (0.22, 0), (0.33, 1), (0.55, 1), (0.66, 2), (0.88, 2), (1, 0)]

	var body: some View {
		TimelineView(.animation(paused: reduceMotion)) { context in
			let (outline, color, edge) = reduceMotion ? (Self.triangle, Th.yellow, 1.0) : Self.frame(at: context.date)
			ZStack {
				if edged && edge > 0 { MorphShape(points: outline).fill(Th.black.opacity(edge)) }
				MorphShape(points: outline).fill(color).scaleEffect(edged ? 1 - 0.22 * edge : 1)
			}
			.frame(width: size, height: size)
		}
		.frame(width: size, height: size)
		.accessibilityHidden(true)
	}

	static func frame(at date: Date) -> ([CGPoint], Color, Double) {
		let t = date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: period) / period
		let shapes = [triangle, square, circle]
		let colors = [Th.yellow, Th.red, Th.blueMark]
		let index = frames.lastIndex { $0.at <= t } ?? 0
		let a = frames[index], b = frames[min(index + 1, frames.count - 1)]
		let f = b.at > a.at ? Bezier.ease.y(at: (t - a.at) / (b.at - a.at)) : 0
		let from = shapes[a.shape], to = shapes[b.shape]
		let outline = zip(from, to).map { CGPoint(x: $0.x + ($1.x - $0.x) * f, y: $0.y + ($1.y - $0.y) * f) }
		let edge = (a.shape == 0 ? 1 - f : 0) + (b.shape == 0 ? f : 0)
		return (outline, colors[a.shape].mix(with: colors[b.shape], by: f), a.shape == b.shape ? (a.shape == 0 ? 1 : 0) : edge)
	}
}

struct MorphShape: Shape {
	let points: [CGPoint]
	func path(in rect: CGRect) -> Path {
		Path { p in
			p.addLines(points.map { CGPoint(x: rect.minX + $0.x * rect.width, y: rect.minY + $0.y * rect.height) })
			p.closeSubpath()
		}
	}
}
