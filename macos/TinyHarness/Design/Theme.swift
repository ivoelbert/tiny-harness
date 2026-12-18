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

		static let bg = dynamic(c(0.9595, 0.9443, 0.9079), c(0.0597, 0.0555, 0.0486))
		static let side = dynamic(c(0.9303, 0.9098, 0.8658), c(0.0350, 0.0314, 0.0260))
		static let surface = dynamic(c(0.9812, 0.9707, 0.9454), c(0.0866, 0.0811, 0.0722))
		static let fill = dynamic(c(0.9067, 0.8838, 0.8345), c(0.1424, 0.1354, 0.1240))
		static let fillStrong = dynamic(c(0.8566, 0.8291, 0.7757), c(0.2066, 0.1979, 0.1838))
		static let line = dynamic(c(0.8438, 0.8164, 0.7631), c(0.1857, 0.1784, 0.1665))
		static let ink = dynamic(c(0.0573, 0.0510, 0.0408), c(0.9544, 0.9405, 0.9069))
		static let ink2 = dynamic(c(0.2505, 0.2377, 0.2169), c(0.7547, 0.7425, 0.7160))
		static let ink3 = dynamic(c(0.4258, 0.4089, 0.3817), c(0.5370, 0.5244, 0.4999))
		// Blue on black is too dark to read as a mark, so marks the person makes lighten it at night.
		static let blueMark = dynamic(c(0.0473, 0.3366, 0.7087), c(0.2831, 0.5226, 0.8736))
		static let danger = dynamic(c(0.7593, 0.1019, 0.0753), c(0.9528, 0.3894, 0.3265))
		static let dangerSoft = dynamic(c(0.7593, 0.1019, 0.0753, 0.08), c(0.9528, 0.3894, 0.3265, 0.14))
		static let codeBg = dynamic(c(0.9323, 0.9140, 0.8725), c(0.0350, 0.0314, 0.0260))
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
	static let column: CGFloat = 760
	static let measure: CGFloat = 560

	// A phone's screen is the page at its narrowest (the rules for narrow screens in public/style.css): the paper's
	// margin is 16 points, not 28, and the large headings are a size smaller.
	#if os(macOS)
	static let phone = false
	#else
	static let phone = true
	#endif
	static let gutter: CGFloat = phone ? 16 : 28

	// The size of what people and the agent wrote: replies, messages, thoughts, a step's name, and the composer. On the
	// Mac it is the Mac's own body size, the sidebar's, so the window reads as one text (docs/mac-app.md, "Text"). On
	// the iPhone it is 16 points, a point under the lists around it, for a screen held at arm's length. A reply runs
	// long and takes the looser line. A message and the composer take the tighter one. Code in a reply is `code`.
	static let text: CGFloat = phone ? 16 : 13
	static let textLine: CGFloat = phone ? 24 : 21
	static let messageLine: CGFloat = phone ? 22 : 20
	static let code: CGFloat = phone ? 13 : 12
	static let codeLine: CGFloat = phone ? 20 : 19

	// What a finger acts on is taller than what a pointer does: 44 points is the least a finger hits surely. `row` is a
	// row of a card or a menu, `listRow` a row of a list on paper, and `chip` a chip or a button that is only a mark.
	static let row: CGFloat = phone ? 44 : 34
	static let listRow: CGFloat = phone ? 44 : 38
	static let chip: CGFloat = phone ? 36 : 30
	static let thumbnail: CGFloat = phone ? 64 : 56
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

// Jost is the harness's own voice. Geist sets what people and the agent wrote, and Geist Mono sets commands and code.
// All three are variable fonts, so a weight is a point on their weight axis, as in CSS.
@MainActor
enum Fonts {
	static func register() {
		for name in ["jost", "geist", "geist-mono"] {
			if let url = Bundle.main.url(forResource: name, withExtension: "ttf") { CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil) }
		}
	}

	private static var cache: [String: NativeFont] = [:]
	private static let weightAxis = 0x7767_6874 // 'wght'

	// A face as the platform's own font. `slanted` leans it for emphasis, as a browser does for a family without an
	// italic.
	static func native(_ family: String, _ size: CGFloat, _ weight: CGFloat, slanted: Bool = false) -> NativeFont {
		let key = "\(family) \(size) \(weight) \(slanted)"
		if let font = cache[key] { return font }
		#if os(macOS)
		var descriptor = NSFontDescriptor(fontAttributes: [.family: family, NSFontDescriptor.AttributeName(kCTFontVariationAttribute as String): [weightAxis: weight]])
		if slanted { descriptor = descriptor.withMatrix(AffineTransform(m11: 1, m12: 0, m21: 0.2, m22: 1, tX: 0, tY: 0)) }
		let font = NSFont(descriptor: descriptor, size: size) ?? .systemFont(ofSize: size)
		#else
		var descriptor = UIFontDescriptor(fontAttributes: [.family: family, UIFontDescriptor.AttributeName(rawValue: kCTFontVariationAttribute as String): [weightAxis: weight]])
		if slanted { descriptor = descriptor.withMatrix(CGAffineTransform(a: 1, b: 0, c: 0.2, d: 1, tx: 0, ty: 0)) }
		let font = UIFont(descriptor: descriptor, size: size)
		#endif
		cache[key] = font
		return font
	}
}

extension Font {
	@MainActor static func jost(_ size: CGFloat, _ weight: CGFloat = 400) -> Font { Font(Fonts.native("Jost", size, weight) as CTFont) }
	@MainActor static func geist(_ size: CGFloat, _ weight: CGFloat = 400) -> Font { Font(Fonts.native("Geist", size, weight) as CTFont) }
	@MainActor static func mono(_ size: CGFloat, _ weight: CGFloat = 400) -> Font { Font(Fonts.native("Geist Mono", size, weight) as CTFont) }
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
	// A two-point black edge means you can act here. Areas that only divide get a hairline in --line.
	func edge(_ color: Color = Th.ink, _ width: CGFloat = 2) -> some View {
		overlay(Rectangle().strokeBorder(color, lineWidth: width).allowsHitTesting(false))
	}

	// A hairline along one side.
	func hairline(_ edge: Alignment) -> some View {
		overlay(alignment: edge) {
			if edge == .top || edge == .bottom { Th.line.frame(height: 1) } else { Th.line.frame(width: 1) }
		}
	}
}
