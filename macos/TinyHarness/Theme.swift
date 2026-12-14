// The page's design system, for the Mac: the color tokens at the top of public/style.css, converted from OKLCH to
// sRGB by day and at night, the two typefaces, and the small marks every view shares. docs/design.md is the source
// of truth: blue and the circle are the person, yellow and the triangle the agent at work, red and the square act,
// stop, or fail, and everything else is black on paper.
import AppKit
import SwiftUI

enum Th {
	private static func c(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1) -> NSColor { NSColor(srgbRed: r, green: g, blue: b, alpha: a) }
	private static func dynamic(_ light: NSColor, _ dark: NSColor) -> NSColor {
		NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light }
	}
	private static func pair(_ light: NSColor, _ dark: NSColor) -> Color { Color(nsColor: dynamic(light, dark)) }

	// For AppKit views, such as the composer's text view and the window.
	static let nsBg = dynamic(c(0.9595, 0.9443, 0.9079), c(0.0597, 0.0555, 0.0486))
	static let nsInk = dynamic(c(0.0573, 0.0510, 0.0408), c(0.9544, 0.9405, 0.9069))
	static let nsYellow = c(0.9826, 0.7971, 0.1285)
	static let nsBlack = c(0.0573, 0.0510, 0.0408)

	static let red = Color(nsColor: c(0.8735, 0.1696, 0.1298))
	static let yellow = Color(nsColor: c(0.9826, 0.7971, 0.1285))
	static let blue = Color(nsColor: c(0.0473, 0.3366, 0.7087))
	static let black = Color(nsColor: c(0.0573, 0.0510, 0.0408))
	static let white = Color(nsColor: c(0.9870, 0.9800, 0.9631))

	static let bg = pair(c(0.9595, 0.9443, 0.9079), c(0.0597, 0.0555, 0.0486))
	static let side = pair(c(0.9303, 0.9098, 0.8658), c(0.0350, 0.0314, 0.0260))
	static let surface = pair(c(0.9812, 0.9707, 0.9454), c(0.0866, 0.0811, 0.0722))
	static let fill = pair(c(0.9067, 0.8838, 0.8345), c(0.1424, 0.1354, 0.1240))
	static let fillStrong = pair(c(0.8566, 0.8291, 0.7757), c(0.2066, 0.1979, 0.1838))
	static let line = pair(c(0.8438, 0.8164, 0.7631), c(0.1857, 0.1784, 0.1665))
	static let ink = pair(c(0.0573, 0.0510, 0.0408), c(0.9544, 0.9405, 0.9069))
	static let ink2 = pair(c(0.2505, 0.2377, 0.2169), c(0.7547, 0.7425, 0.7160))
	static let ink3 = pair(c(0.4258, 0.4089, 0.3817), c(0.5370, 0.5244, 0.4999))
	// Blue on black is too dark to read as a mark, so marks the person makes lighten it at night.
	static let blueMark = pair(c(0.0473, 0.3366, 0.7087), c(0.2831, 0.5226, 0.8736))
	static let danger = pair(c(0.7593, 0.1019, 0.0753), c(0.9528, 0.3894, 0.3265))
	static let dangerSoft = pair(c(0.7593, 0.1019, 0.0753, 0.08), c(0.9528, 0.3894, 0.3265, 0.14))
	static let codeBg = pair(c(0.9323, 0.9140, 0.8725), c(0.0350, 0.0314, 0.0260))
	static let scrim = pair(c(0.0573, 0.0510, 0.0408, 0.42), c(0, 0, 0, 0.66))

	// The curves in the tokens: --ease, --ease-out, and --spring.
	static func ease(_ duration: Double) -> Animation { .timingCurve(0.2, 0, 0, 1, duration: duration) }
	static func easeOut(_ duration: Double) -> Animation { .timingCurve(0.16, 1, 0.3, 1, duration: duration) }
	static func spring(_ duration: Double) -> Animation { .timingCurve(0.34, 1.4, 0.64, 1, duration: duration) }
}

// Jost is the harness's own voice. Geist sets what people and the agent wrote, and Geist Mono sets commands and code.
// All three are variable fonts, so a weight is a point on their weight axis, as in CSS.
@MainActor
enum Fonts {
	static func register() {
		for name in ["jost", "geist", "geist-mono"] {
			if let url = Bundle.main.url(forResource: name, withExtension: "ttf") { CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil) }
		}
	}

	private static var cache: [String: NSFont] = [:]
	private static let weightAxis = 0x7767_6874 // 'wght'

	// `slanted` leans the face for emphasis, as a browser does for a family without an italic.
	static func nsFont(_ family: String, _ size: CGFloat, _ weight: CGFloat, slanted: Bool = false) -> NSFont {
		let key = "\(family) \(size) \(weight) \(slanted)"
		if let font = cache[key] { return font }
		var descriptor = NSFontDescriptor(fontAttributes: [.family: family, NSFontDescriptor.AttributeName(kCTFontVariationAttribute as String): [weightAxis: weight]])
		if slanted { descriptor = descriptor.withMatrix(AffineTransform(m11: 1, m12: 0, m21: 0.2, m22: 1, tX: 0, tY: 0)) }
		let font = NSFont(descriptor: descriptor, size: size) ?? .systemFont(ofSize: size)
		cache[key] = font
		return font
	}
}

extension Font {
	@MainActor static func jost(_ size: CGFloat, _ weight: CGFloat = 400) -> Font { Font(Fonts.nsFont("Jost", size, weight)) }
	@MainActor static func geist(_ size: CGFloat, _ weight: CGFloat = 400) -> Font { Font(Fonts.nsFont("Geist", size, weight)) }
	@MainActor static func mono(_ size: CGFloat, _ weight: CGFloat = 400) -> Font { Font(Fonts.nsFont("Geist Mono", size, weight)) }
}

// A large heading set solid, with line-height 1 as the page sets it. Text's own leading is far looser, so the words
// are laid out as a flow whose lines are exactly one font size apart.
struct Headline: View {
	let text: String
	let size: CGFloat
	var weight: CGFloat = 700
	var tracking: CGFloat = -0.035

	var body: some View {
		let words = text.split(separator: " ").map(String.init)
		WordFlow(lineHeight: size, space: size * 0.25) {
			ForEach(words.indices, id: \.self) { Text(words[$0]).font(.jost(size, weight)).tracking(size * tracking).fixedSize() }
		}
		.accessibilityElement(children: .ignore)
		.accessibilityLabel(text)
		.accessibilityAddTraits(.isHeader)
	}
}

struct WordFlow: Layout {
	let lineHeight: CGFloat
	let space: CGFloat

	private func lines(_ width: CGFloat, _ sizes: [CGSize]) -> [[Int]] {
		var lines: [[Int]] = [[]]
		var x: CGFloat = 0
		for (index, size) in sizes.enumerated() {
			if !lines[lines.count - 1].isEmpty && x + space + size.width > width {
				lines.append([])
				x = 0
			}
			x += (lines[lines.count - 1].isEmpty ? 0 : space) + size.width
			lines[lines.count - 1].append(index)
		}
		return lines
	}

	func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
		let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
		let width = proposal.width ?? .infinity
		let laid = lines(width, sizes)
		var widest: CGFloat = 0
		for line in laid {
			let words: CGFloat = line.reduce(0) { $0 + sizes[$1].width }
			widest = max(widest, words + space * CGFloat(max(0, line.count - 1)))
		}
		// The last line keeps room for descenders below its baseline.
		return CGSize(width: min(width, widest), height: lineHeight * CGFloat(laid.count) + lineHeight * 0.22)
	}

	func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
		let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
		for (row, line) in lines(bounds.width, sizes).enumerated() {
			var x = bounds.minX
			for index in line {
				// Each word's baseline sits on the line's, a font size below its top.
				let baseline = subviews[index].dimensions(in: .unspecified)[VerticalAlignment.firstTextBaseline]
				subviews[index].place(at: CGPoint(x: x, y: bounds.minY + CGFloat(row) * lineHeight + lineHeight * 0.9 - baseline), proposal: .unspecified)
				x += sizes[index].width + space
			}
		}
	}
}

// ---- Marks ----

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

// A CSS cubic-bezier timing function, for motion driven by a clock rather than by SwiftUI's animations.
struct Bezier {
	let x1, y1, x2, y2: Double
	static let ease = Bezier(x1: 0.2, y1: 0, x2: 0, y2: 1)

	func y(at x: Double) -> Double {
		let curve = { (t: Double, a: Double, b: Double) in 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t }
		var lo = 0.0, hi = 1.0
		for _ in 0 ..< 30 {
			let mid = (lo + hi) / 2
			if curve(mid, x1, x2) < x { lo = mid } else { hi = mid }
		}
		return curve((lo + hi) / 2, y1, y2)
	}
}

// A two-pixel black edge means you can act here. Areas that only divide get a hairline in --line.
extension View {
	func edge(_ color: Color = Th.ink, _ width: CGFloat = 2) -> some View {
		overlay(Rectangle().strokeBorder(color, lineWidth: width).allowsHitTesting(false))
	}

	// A layer that closes what it covers: a press on it, once it ends, even one that moved a few points as a trackpad
	// click often does (a tap gesture refuses those), and Esc, wherever focus is.
	func closesOnPress(_ close: @escaping () -> Void) -> some View {
		contentShape(Rectangle())
			.gesture(DragGesture(minimumDistance: 0).onEnded { _ in close() })
			.background {
				Button("", action: close).keyboardShortcut(.cancelAction).buttonStyle(.plain).opacity(0).accessibilityHidden(true)
			}
	}

	// A composer menu in the Mac's own popover, which places it, closes it on Esc or a click anywhere else, and lets
	// that click through to what it lands on. Inside, it is paper.
	func popoverPaper() -> some View {
		padding(6).frame(width: 288).foregroundStyle(Th.ink).presentationBackground(Th.surface)
	}

	// The window hides its title bar, so the strips across its top stand in for one: double-clicking where no button
	// takes the click does what the Mac's "Double-click a window's title bar" setting says.
	func titleStrip() -> some View {
		background {
			Color.clear.contentShape(Rectangle()).onTapGesture(count: 2) {
				guard let window = NSApp.keyWindow else { return }
				switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
				case "Minimize": window.performMiniaturize(nil)
				case "None": break
				default: window.performZoom(nil)
				}
			}
		}
	}
}

// ---- Words for durations, as the page says them ----

enum Words {
	static func duration(_ ms: Double) -> String {
		let seconds = max(0, Int((ms / 1000).rounded()))
		if seconds < 60 { return "\(seconds)s" }
		let minutes = seconds / 60
		if minutes < 60 { return "\(minutes)m \(String(format: "%02d", seconds % 60))s" }
		return "\(minutes / 60)h \(String(format: "%02d", minutes % 60))m"
	}

	static func short(_ ms: Double) -> String {
		if ms < 1000 { return "\(Double(max(1, Int((ms / 100).rounded()))) / 10)s" }
		if ms < 10_000 { return String(format: "%.1fs", ms / 1000) }
		return duration(ms)
	}

	static func plural(_ n: Int, _ word: String) -> String { "\(n) \(word)\(n == 1 ? "" : "s")" }

	// A title of 80 characters may be the start of the first message, which the Worker keeps when naming fails.
	static func title(_ title: String?) -> String {
		guard let title, !title.isEmpty else { return "New session" }
		return title.count >= 80 ? title + "…" : title
	}
}
