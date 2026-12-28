// The page's design tokens, for the Mac and the iPhone: the colors at the top of public/style.css, converted from OKLCH
// to sRGB by day and at night, the typefaces, and the curves. docs/mac-app.md says where they apply: the content on
// paper is set in them, and what frames it (sidebar or list, toolbar, sheets, menus) is the system's own.
import SwiftUI

// The Mac's and the iPhone's own colors, fonts, and images, which the text views take (Prose.swift, Composer.swift).
#if os(macOS)
import AppKit
typealias NativeColor = NSColor
typealias NativeFont = NSFont
typealias NativeImage = NSImage
#else
import UIKit
typealias NativeColor = UIColor
typealias NativeFont = UIFont
typealias NativeImage = UIImage
#endif

enum Th {
	#if os(macOS)
	fileprivate static func c(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1) -> NativeColor { NSColor(srgbRed: r, green: g, blue: b, alpha: a) }
	fileprivate static func dynamic(_ light: NativeColor, _ dark: NativeColor) -> NativeColor {
		NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light }
	}
	#else
	fileprivate static func c(_ r: Double, _ g: Double, _ b: Double, _ a: Double = 1) -> NativeColor { UIColor(red: r, green: g, blue: b, alpha: a) }
	fileprivate static func dynamic(_ light: NativeColor, _ dark: NativeColor) -> NativeColor {
		UIColor { $0.userInterfaceStyle == .dark ? dark : light }
	}
	#endif

	// The tokens as the platform's own colors, for the text views (Prose.swift, Composer.swift). Each follows light
	// and dark.
	enum Native {
		static let red = c(0.8735, 0.1696, 0.1298)
		static let yellow = c(0.9826, 0.7971, 0.1285)
		static let blue = c(0.0473, 0.3366, 0.7087)
		static let black = c(0.0573, 0.0510, 0.0408)
		static let white = c(0.9870, 0.9800, 0.9631)

		// The paper is the window's own white, a breath warm, so it and the system's sidebar are one window.
		static let bg = dynamic(c(1, 1, 1), c(0.118, 0.117, 0.114))
		static let side = dynamic(c(0.965, 0.963, 0.957), c(0.098, 0.097, 0.094))
		static let surface = dynamic(c(1, 1, 1), c(0.157, 0.155, 0.151))
		static let fill = dynamic(c(0.951, 0.949, 0.942), c(0.196, 0.194, 0.189))
		static let fillStrong = dynamic(c(0.898, 0.894, 0.884), c(0.275, 0.272, 0.265))
		static let line = dynamic(c(0.894, 0.890, 0.880), c(0.243, 0.240, 0.233))
		static let ink = dynamic(c(0.110, 0.107, 0.099), c(0.936, 0.931, 0.917))
		static let ink2 = dynamic(c(0.322, 0.316, 0.303), c(0.745, 0.739, 0.724))
		static let ink3 = dynamic(c(0.459, 0.451, 0.434), c(0.588, 0.582, 0.568))
		// Blue on black is too dark to read as a mark, so marks the person makes lighten it at night.
		static let blueMark = dynamic(c(0.0473, 0.3366, 0.7087), c(0.2831, 0.5226, 0.8736))
		// Behind code in the person's message, which is blue by day and at night.
		static let onBlue = white.withAlphaComponent(0.16)
		// Behind a name in someone else's message.
		static let blueSoft = dynamic(c(0.0473, 0.3366, 0.7087, 0.12), c(0.2831, 0.5226, 0.8736, 0.18))
		static let danger = dynamic(c(0.7593, 0.1019, 0.0753), c(0.9528, 0.3894, 0.3265))
		// Yellow as ink, for a number in code, which the mark's yellow is too pale for by day.
		static let amber = dynamic(c(0.620, 0.420, 0.000), c(0.957, 0.780, 0.318))
		static let selection = dynamic(c(1, 0.878, 0.478), c(0.420, 0.337, 0.086))
		static let dangerSoft = dynamic(c(0.7593, 0.1019, 0.0753, 0.08), c(0.9528, 0.3894, 0.3265, 0.14))
		static let codeBg = dynamic(c(0.970, 0.968, 0.962), c(0.153, 0.151, 0.147))
	}

	static let red = Color(native: Native.red)
	static let yellow = Color(native: Native.yellow)
	static let blue = Color(native: Native.blue)
	static let black = Color(native: Native.black)
	static let white = Color(native: Native.white)

	static let bg = Color(native: Native.bg)
	static let side = Color(native: Native.side)
	static let surface = Color(native: Native.surface)
	static let fill = Color(native: Native.fill)
	static let fillStrong = Color(native: Native.fillStrong)
	static let line = Color(native: Native.line)
	static let ink = Color(native: Native.ink)
	static let ink2 = Color(native: Native.ink2)
	static let ink3 = Color(native: Native.ink3)
	static let blueMark = Color(native: Native.blueMark)
	static let danger = Color(native: Native.danger)
	static let dangerSoft = Color(native: Native.dangerSoft)
	static let codeBg = Color(native: Native.codeBg)

	// The curves in the tokens: --ease, --ease-out, and --spring.
	static func ease(_ duration: Double) -> Animation { .timingCurve(0.2, 0, 0, 1, duration: duration) }
	static func easeOut(_ duration: Double) -> Animation { .timingCurve(0.16, 1, 0.3, 1, duration: duration) }
	static func spring(_ duration: Double) -> Animation { .timingCurve(0.34, 1.4, 0.64, 1, duration: duration) }

	// The widths of the page: the conversation's column, and the measure prose stops at, which is about 80 letters.
	// One width for everything in it, so replies, code, tables, and the composer share both edges.
	static let column: CGFloat = 660
	static let measure: CGFloat = 660

	// A phone's screen is the page at its narrowest (the rules for narrow screens in public/style.css): the paper's
	// margin is 16 points, not 28, and the large headings are a size smaller.
	#if os(macOS)
	static let phone = false
	#else
	static let phone = true
	#endif
	static let gutter: CGFloat = phone ? 16 : 28

	// The size of what people and the agent wrote: replies, messages, thoughts, and the composer. On the Mac it is a
	// point over the sidebar's 13, because a reply is read and a list is scanned. On the iPhone it is 16. A reply runs
	// long and takes the looser line. A message and the composer take the tighter one. Code in a reply is `code`.
	static let text: CGFloat = phone ? 16 : 14
	static let textLine: CGFloat = phone ? 24 : 22
	static let messageLine: CGFloat = phone ? 22 : 20
	static let code: CGFloat = phone ? 13 : 12
	static let codeLine: CGFloat = phone ? 20 : 19

	// What a finger acts on is taller than what a pointer does: 44 points is the least a finger hits surely. `row` is a
	// row of a card or a menu, `listRow` a row of a list on paper, and `chip` a chip or a button that is only a mark.
	static let row: CGFloat = phone ? 44 : 32
	static let listRow: CGFloat = phone ? 44 : 38
	static let chip: CGFloat = phone ? 36 : 28
	static let thumbnail: CGFloat = phone ? 64 : 56

	// Corners, from the outside in: the composer, a message, a card, and a control.
	static let composerCorner: CGFloat = 20
	static let messageCorner: CGFloat = 18
	static let card: CGFloat = 12
	static let control: CGFloat = 8
}

extension Color {
	init(native color: NativeColor) {
		#if os(macOS)
		self.init(nsColor: color)
		#else
		self.init(uiColor: color)
		#endif
	}
}

extension Image {
	init(native image: NativeImage) {
		#if os(macOS)
		self.init(nsImage: image)
		#else
		self.init(uiImage: image)
		#endif
	}
}

// Text for the clipboard.
@MainActor
enum Clipboard {
	static func copy(_ text: String) {
		#if os(macOS)
		NSPasteboard.general.clearContents()
		NSPasteboard.general.setString(text, forType: .string)
		#else
		UIPasteboard.general.string = text
		#endif
	}
}

// Jost sets the few large words that are ours: the welcome, a project's name, the month. Everything else is the
// system's own font, as in the sidebar and the toolbar beside it. Jost is a variable font, so a weight is a point on
// its weight axis, as in CSS.
@MainActor
enum Fonts {
	static func register() {
		if let url = Bundle.main.url(forResource: "jost", withExtension: "ttf") { CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil) }
	}

	private static var cache: [String: NativeFont] = [:]
	private static let weightAxis = 0x7767_6874 // 'wght'

	static func jost(_ size: CGFloat, _ weight: CGFloat) -> NativeFont {
		let key = "jost \(size) \(weight)"
		if let font = cache[key] { return font }
		#if os(macOS)
		let descriptor = NSFontDescriptor(fontAttributes: [.family: "Jost", NSFontDescriptor.AttributeName(kCTFontVariationAttribute as String): [weightAxis: weight]])
		let font = NSFont(descriptor: descriptor, size: size) ?? .systemFont(ofSize: size)
		#else
		let descriptor = UIFontDescriptor(fontAttributes: [.family: "Jost", UIFontDescriptor.AttributeName(rawValue: kCTFontVariationAttribute as String): [weightAxis: weight]])
		let font = UIFont(descriptor: descriptor, size: size)
		#endif
		cache[key] = font
		return font
	}

	// What the text views set. `slanted` is the system font's italic.
	static func text(_ size: CGFloat, _ weight: NativeFont.Weight = .regular, slanted: Bool = false) -> NativeFont {
		let font = NativeFont.systemFont(ofSize: size, weight: weight)
		guard slanted else { return font }
		#if os(macOS)
		return NSFont(descriptor: font.fontDescriptor.withSymbolicTraits(.italic), size: size) ?? font
		#else
		return font.fontDescriptor.withSymbolicTraits(font.fontDescriptor.symbolicTraits.union(.traitItalic)).map { UIFont(descriptor: $0, size: size) } ?? font
		#endif
	}

	static func mono(_ size: CGFloat, _ weight: NativeFont.Weight = .regular) -> NativeFont { .monospacedSystemFont(ofSize: size, weight: weight) }
}

extension Font {
	@MainActor static func jost(_ size: CGFloat, _ weight: CGFloat = 400) -> Font { Font(Fonts.jost(size, weight) as CTFont) }
	// The system's font, at a size for the Mac. A phone is held farther from what it says, so it is set larger there.
	static func ui(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font { .system(size: Th.phone ? size + 2 : size, weight: weight) }
	// What people and the agent wrote.
	static func text(_ size: CGFloat = Th.text, _ weight: Font.Weight = .regular) -> Font { .system(size: size, weight: weight) }
	static func mono(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font { .system(size: size, weight: weight, design: .monospaced) }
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

// Text draws only inside its own lines, so lines set closer than the font's own height cut the tail off a "g". This
// gives the letters room to draw past the text's edges and leaves its layout as it was.
struct WholeLetters: TextRenderer {
	let room: CGFloat

	var displayPadding: EdgeInsets { EdgeInsets(top: room, leading: room, bottom: room, trailing: room) }

	func draw(layout: Text.Layout, in context: inout GraphicsContext) {
		for line in layout { context.draw(line) }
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

extension View {
	// A card: what the person acts on, and what the agent ran. A hairline and a corner, as the system's own groups have.
	func card(_ fill: Color = Th.surface, corner: CGFloat = Th.card, line: Color = Th.line) -> some View {
		background(RoundedRectangle(cornerRadius: corner, style: .continuous).fill(fill))
			.overlay(RoundedRectangle(cornerRadius: corner, style: .continuous).strokeBorder(line, lineWidth: 1).allowsHitTesting(false))
	}

	// The same for something that fills its own box, such as a picture, which is cut to the corner.
	func framed(corner: CGFloat = Th.control) -> some View {
		clipShape(RoundedRectangle(cornerRadius: corner, style: .continuous))
			.overlay(RoundedRectangle(cornerRadius: corner, style: .continuous).strokeBorder(Th.line, lineWidth: 1).allowsHitTesting(false))
	}

	// A hairline along one side.
	func hairline(_ edge: Alignment) -> some View {
		overlay(alignment: edge) {
			if edge == .top || edge == .bottom { Th.line.frame(height: 1) } else { Th.line.frame(width: 1) }
		}
	}
}
