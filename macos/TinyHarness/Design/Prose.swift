// Text people read and select, set in the system's own text view, NSTextView on the Mac and UITextView on the iPhone:
// a reply's paragraphs, headings, and lists are one piece of text, so a selection runs across them, links open, and
// Look Up, Copy, and the rest of the system's menu work as they do anywhere. Code blocks, tables, and quotes are blocks
// of their own between those pieces. Core/Markdown.swift reads a reply and Core/Message.swift what a person sent; this
// file draws both.
#if os(macOS)
import AppKit
#else
import UIKit
#endif
import SwiftUI

// ---- The text view ----

// Rounds the block of color behind code or a name in a line, which the text system draws as a bare rectangle as tall as
// the line.
private final class ProseLayout: NSLayoutManager {
	override func fillBackgroundRectArray(_ rectArray: UnsafePointer<CGRect>, count: Int, forCharacterRange charRange: NSRange, color: NativeColor) {
		let behind = textStorage?.attribute(.backgroundColor, at: charRange.location, effectiveRange: nil) as? NativeColor
		guard Prose.Tone.fills.contains(where: { $0 === behind }), color != Th.Native.selection else {
			return super.fillBackgroundRectArray(rectArray, count: count, forCharacterRange: charRange, color: color)
		}
		color.setFill()
		for index in 0 ..< count {
			let box = rectArray[index].insetBy(dx: -2, dy: 2)
			#if os(macOS)
			NSBezierPath(roundedRect: box, xRadius: 4, yRadius: 4).fill()
			#else
			UIBezierPath(roundedRect: box, cornerRadius: 4).fill()
			#endif
		}
	}
}

#if os(macOS)

// Selectable text that takes the height its words need at the width it is given.
struct ProseText: NSViewRepresentable {
	@Environment(AppModel.self) private var app
	let text: NSAttributedString
	// Prose stops at the measure. Code and table cells pass their own limit.
	var maxWidth: CGFloat = .infinity
	// Takes only the width its longest line needs, rather than all it is offered.
	var hugs = false
	// For the iPhone. Here the corners behind code and names are always round.
	var rounds = false

	func makeNSView(context: Context) -> ProseTextView {
		let view = ProseTextView.make()
		view.app = app
		view.textStorage?.setAttributedString(text)
		return view
	}

	func updateNSView(_ view: ProseTextView, context: Context) {
		if let storage = view.textStorage { Prose.set(text, in: storage) }
	}

	func sizeThatFits(_ proposal: ProposedViewSize, nsView: ProseTextView, context: Context) -> CGSize? {
		let offered = proposal.width.map { $0.isFinite ? $0 : CGFloat.greatestFiniteMagnitude } ?? .greatestFiniteMagnitude
		let limit = min(offered, maxWidth)
		// A layout asks what the text would do with no room at all. Setting a whole reply one letter wide to answer
		// would take a long time and mean nothing.
		if limit < 24 { return CGSize(width: max(0, limit), height: 20) }
		let used = nsView.used(in: limit)
		let width = hugs || limit == .greatestFiniteMagnitude ? ceil(used.width) : limit
		return CGSize(width: width, height: ceil(used.height))
	}
}

final class ProseTextView: NSTextView {
	weak var app: AppModel?
	static func make() -> ProseTextView {
		// TextKit 1, whose layout manager says exactly how much room the text used.
		let storage = NSTextStorage()
		let layout = ProseLayout()
		let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
		container.lineFragmentPadding = 0
		layout.addTextContainer(container)
		storage.addLayoutManager(layout)
		let view = ProseTextView(frame: .zero, textContainer: container)
		view.isEditable = false
		view.isSelectable = true
		view.drawsBackground = false
		view.textContainerInset = .zero
		view.isVerticallyResizable = false
		view.isHorizontallyResizable = false
		view.isAutomaticLinkDetectionEnabled = false
		view.displaysLinkToolTips = true
		// Yellow is the agent's color, and what is selected is its words.
		view.selectedTextAttributes = [.backgroundColor: Th.Native.selection]
		// A link has the color its text gives it, because blue does not show on the person's message.
		view.linkTextAttributes = [.cursor: NSCursor.pointingHand]
		view.setContentHuggingPriority(.defaultLow, for: .horizontal)
		return view
	}

	func used(in width: CGFloat) -> CGSize {
		guard let container = textContainer, let layout = layoutManager else { return .zero }
		measuring = true
		if container.size.width != width { container.size = CGSize(width: width, height: .greatestFiniteMagnitude) }
		measuring = false
		layout.ensureLayout(for: container)
		return layout.size(of: container)
	}

	// AppKit answers a new size of the container with the view's own frame, set again. While the text is only being
	// measured, following that would put the old width back, and a message stayed on a line too long for its column.
	private var measuring = false

	// Measuring leaves the container at the width it was last asked about, which need not be the one on show.
	override func viewWillDraw() {
		if let container = textContainer, frame.width > 0, container.size.width != frame.width { container.size.width = frame.width }
		super.viewWillDraw()
	}

	// The text container follows the width SwiftUI settles on.
	override func setFrameSize(_ newSize: NSSize) {
		super.setFrameSize(newSize)
		if measuring { return }
		if let container = textContainer, container.size.width != newSize.width, newSize.width > 0 {
			container.size = CGSize(width: newSize.width, height: .greatestFiniteMagnitude)
			// While a column beside the text slides open, SwiftUI can settle on the height of a width before the last
			// one, and the blocks under this text then stand over it. So it is asked to measure again, once a width.
			if used(in: newSize.width).height > newSize.height + 1 { DispatchQueue.main.async { [weak self] in self?.invalidateIntrinsicContentSize() } }
		}
	}

	// A selection belongs to where the person is reading. One left behind in every block they clicked through would
	// read as several selections.
	override func resignFirstResponder() -> Bool {
		setSelectedRange(NSRange(location: 0, length: 0))
		return super.resignFirstResponder()
	}

	// After the window or a column was resized, AppKit scrolls every text to its selection, also one that has none. The
	// transcript would leave its end for that.
	private var resized = false
	override func viewDidEndLiveResize() {
		resized = true
		super.viewDidEndLiveResize()
		resized = false
	}
	override func scrollToVisible(_ rect: NSRect) -> Bool { !resized && super.scrollToVisible(rect) }

	// The transcript scrolls, not this text.
	override func scrollWheel(with event: NSEvent) { nextResponder?.scrollWheel(with: event) }

	override func clicked(onLink link: Any, at charIndex: Int) {
		if let url = link as? URL, app?.openLink(url) != true { Platform.open(url) }
	}

	// A press on text that selects nothing must not start dragging the window.
	override var mouseDownCanMoveWindow: Bool { false }
}

#else

// The same text on the iPhone. The selection, its handles, and its menu are the system's, in the person's blue.
struct ProseText: UIViewRepresentable {
	@Environment(AppModel.self) private var app
	let text: NSAttributedString
	// Prose stops at the measure. Code and table cells pass their own limit.
	var maxWidth: CGFloat = .infinity
	// Takes only the width its longest line needs, rather than all it is offered.
	var hugs = false
	// Whether what stands behind code and names has round corners.
	var rounds = false

	func makeUIView(context: Context) -> ProseTextView {
		let view = ProseTextView.make(rounds: rounds)
		view.app = app
		view.textStorage.setAttributedString(text)
		return view
	}

	func updateUIView(_ view: ProseTextView, context: Context) { Prose.set(text, in: view.textStorage) }

	func sizeThatFits(_ proposal: ProposedViewSize, uiView: ProseTextView, context: Context) -> CGSize? {
		let offered = proposal.width.map { $0.isFinite ? $0 : CGFloat.greatestFiniteMagnitude } ?? .greatestFiniteMagnitude
		let limit = min(offered, maxWidth)
		// A layout asks what the text would do with no room at all, which is not worth setting a whole reply for.
		if limit < 24 { return CGSize(width: max(0, limit), height: 20) }
		let used = uiView.used(in: limit)
		let width = hugs || limit == .greatestFiniteMagnitude ? ceil(used.width) : limit
		return CGSize(width: width, height: ceil(used.height))
	}
}

final class ProseTextView: UITextView, UITextViewDelegate {
	weak var app: AppModel?
	// Nothing else holds on to the text's storage.
	private var kept: NSTextStorage?

	func textView(_ textView: UITextView, primaryActionFor item: UITextItem, defaultAction: UIAction) -> UIAction? {
		guard case .link(let url) = item.content, app?.link(for: url) != nil else { return defaultAction }
		return UIAction { [weak self] _ in self?.app?.openLink(url) }
	}

	// TextKit 1, whose layout manager says exactly how much room the text used.
	static func make(rounds: Bool) -> ProseTextView {
		let view = rounds ? rounding() : ProseTextView(usingTextLayoutManager: false)
		view.isEditable = false
		view.isSelectable = true
		// The transcript scrolls, not this text.
		view.isScrollEnabled = false
		view.backgroundColor = .clear
		view.textContainerInset = .zero
		view.textContainer.lineFragmentPadding = 0
		view.dataDetectorTypes = []
		view.adjustsFontForContentSizeCategory = false
		view.delegate = view
		// A link has the color its text gives it, because blue does not show on the person's message.
		view.linkTextAttributes = [:]
		view.setContentHuggingPriority(.defaultLow, for: .horizontal)
		view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
		return view
	}

	// Only for a message, which is short and stays as it is. In a long reply being written, a text view with a layout
	// manager of its own missed 43% of the frames, and the system's 7% (macos/check.sh perf phone).
	private static func rounding() -> ProseTextView {
		let storage = NSTextStorage()
		let layout = ProseLayout()
		let container = NSTextContainer(size: CGSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
		container.widthTracksTextView = true
		layout.addTextContainer(container)
		storage.addLayoutManager(layout)
		let view = ProseTextView(frame: .zero, textContainer: container)
		view.kept = storage
		return view
	}

	func used(in width: CGFloat) -> CGSize {
		if textContainer.size.width != width { textContainer.size = CGSize(width: width, height: .greatestFiniteMagnitude) }
		layoutManager.ensureLayout(for: textContainer)
		return layoutManager.size(of: textContainer)
	}
}

#endif

private extension NSLayoutManager {
	// The room the text takes. A line's break counts as reaching the container's far edge, and usedRect(for:) can answer
	// with the whole container too, so a two-word message was as wide as a long one and a block of code had a canvas
	// without end to scroll across. The widest line is asked for instead, without its break.
	func size(of container: NSTextContainer) -> CGSize {
		guard let text = textStorage?.string as NSString? else { return .zero }
		var width: CGFloat = 0
		enumerateLineFragments(forGlyphRange: glyphRange(for: container)) { _, _, _, glyphs, _ in
			var letters = self.characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
			while letters.length > 0, [10, 13, 0x2028, 0x2029].contains(text.character(at: NSMaxRange(letters) - 1)) { letters.length -= 1 }
			guard letters.length > 0 else { return }
			width = max(width, self.boundingRect(forGlyphRange: self.glyphRange(forCharacterRange: letters, actualCharacterRange: nil), in: container).maxX)
		}
		return CGSize(width: width, height: usedRect(for: container).height)
	}
}

// ---- Markdown as attributed text ----

@MainActor
enum Prose {
	// Puts a text on show in place of the one a text view holds. Only what differs is replaced, from the first
	// difference to the end. A reply being written grows at its end many times a second, and setting the whole of it
	// again each time lays the whole of it out again.
	static func set(_ text: NSAttributedString, in storage: NSTextStorage) {
		let same = shared(storage, text)
		guard same < storage.length || same < text.length else { return }
		storage.replaceCharacters(in: NSRange(location: same, length: storage.length - same), with: text.attributedSubstring(from: NSRange(location: same, length: text.length - same)))
	}

	// How far two texts are the same from their start, in letters and in how the letters are set.
	static func shared(_ a: NSAttributedString, _ b: NSAttributedString) -> Int {
		let letters = ((a.string as NSString).commonPrefix(with: b.string, options: .literal) as NSString).length
		var at = 0
		while at < letters {
			var inA = NSRange(), inB = NSRange()
			guard (a.attributes(at: at, effectiveRange: &inA) as NSDictionary).isEqual(to: b.attributes(at: at, effectiveRange: &inB)) else { break }
			at = min(NSMaxRange(inA), NSMaxRange(inB))
		}
		at = min(at, letters)
		// A letter made of several parts, such as an emoji, is replaced whole.
		return at < a.length ? (a.string as NSString).rangeOfComposedCharacterSequence(at: at).location : at
	}

	// A piece of a reply: text that selects as one, or a block that stands alone.
	enum Part {
		case text(NSAttributedString)
		case code(lang: String, text: String)
		case table(head: [[Inline]], rows: [[[Inline]]])
		case quote([Part])
		case rule
	}

	struct Tone {
		var ink = Th.Native.ink
		var size = Th.text
		// Behind code in a line.
		var fill = Th.Native.fill
		var link = Th.Native.blueMark
		// A link in the ink of the words around it is told from them by its line.
		var underlined = false
		static let reply = Tone()
		static let quoted = Tone(ink: Th.Native.ink2)
		// The person's message, and one from someone else or between agents.
		static let sent = Tone(ink: Th.Native.white, fill: Th.Native.onBlue, link: Th.Native.white, underlined: true)
		static let plain = Tone(fill: Th.Native.fillStrong, link: Th.Native.ink, underlined: true)
		static let fills = [Th.Native.fill, Th.Native.onBlue, Th.Native.fillStrong, Th.Native.blueSoft]
	}

	// A paragraph whose lines are `height` apart, with the letters centered in each line as CSS line-height sets them.
	static func style(_ font: NativeFont, height: CGFloat, after: CGFloat = 0, before: CGFloat = 0, indent: CGFloat = 0, hang: CGFloat = 0) -> [NSAttributedString.Key: Any] {
		let paragraph = NSMutableParagraphStyle()
		paragraph.minimumLineHeight = height
		paragraph.maximumLineHeight = height
		paragraph.paragraphSpacing = after
		paragraph.paragraphSpacingBefore = before
		paragraph.firstLineHeadIndent = indent
		paragraph.headIndent = indent + hang
		if hang > 0 { paragraph.tabStops = [NSTextTab(textAlignment: .left, location: indent + hang)] }
		let natural = font.ascender - font.descender + font.leading
		return [.paragraphStyle: paragraph, .baselineOffset: (height - natural) / 2]
	}

	// Plain text in one face: a thought, a command, its output.
	static func plain(_ text: String, font: NativeFont, color: NativeColor, height: CGFloat) -> NSAttributedString {
		var attributes = style(font, height: height)
		attributes[.font] = font
		attributes[.foregroundColor] = color
		return NSAttributedString(string: text, attributes: attributes)
	}

	static func inline(_ nodes: [Inline], size: CGFloat, weight: NativeFont.Weight = .regular, tone: Tone, color: NativeColor? = nil, slanted: Bool = false, struck: Bool = false, into out: NSMutableAttributedString) {
		let color = color ?? tone.ink
		for node in nodes {
			switch node {
			case .text(let text):
				var attributes: [NSAttributedString.Key: Any] = [.font: Fonts.text(size, weight, slanted: slanted), .foregroundColor: color]
				if struck { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
				out.append(NSAttributedString(string: text, attributes: attributes))
			case .code(let text):
				// Code in a line is a point smaller than the words around it, as a step's command is beside its name.
				out.append(NSAttributedString(string: text, attributes: [.font: Fonts.mono(size - 1.5), .foregroundColor: color, .backgroundColor: tone.fill]))
			case .strong(let children): inline(children, size: size, weight: .semibold, tone: tone, color: color, slanted: slanted, struck: struck, into: out)
			case .em(let children): inline(children, size: size, weight: weight, tone: tone, color: color, slanted: true, struck: struck, into: out)
			case .strike(let children): inline(children, size: size, weight: weight, tone: tone, color: color, slanted: slanted, struck: true, into: out)
			case .link(let children, let href):
				let start = out.length
				let url = Markdown.safeLink(href)
				inline(children, size: size, weight: weight, tone: tone, color: url == nil ? color : tone.link, slanted: slanted, struck: struck, into: out)
				if let url {
					var attributes: [NSAttributedString.Key: Any] = [.link: url]
					if tone.underlined { attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue; attributes[.underlineColor] = tone.link.withAlphaComponent(0.55) }
					out.addAttributes(attributes, range: NSRange(location: start, length: out.length - start))
				}
			}
		}
	}

	// Code in its colors. Blue, red, and the rest say what kind of word it is, and the code itself stays ink.
	static func code(_ text: String, lang: String) -> NSAttributedString {
		let out = NSMutableAttributedString(attributedString: plain(text, font: Fonts.mono(Th.code), color: Th.Native.ink, height: Th.codeLine))
		for (range, kind) in CodeColors.marks(text, lang: lang) {
			let color = switch kind {
			case .comment: Th.Native.ink3
			case .string, .removed: Th.Native.danger
			case .number: Th.Native.amber
			case .keyword, .added: Th.Native.blueMark
			}
			out.addAttribute(.foregroundColor, value: color, range: range)
		}
		return out
	}

	// The mark beside an item of a list. U+FE0E asks for the character's text form: the iPhone otherwise draws it as an
	// emoji, which ignores the text's color and is too wide for the indent, so the item's words fall to the next line.
	private static let bullet = "▪\u{FE0E}"

	// One paragraph of the running text. `gap` is the space above it, which the first paragraph of a piece drops.
	private static func paragraph(_ nodes: [Inline], size: CGFloat, weight: NativeFont.Weight = .regular, tone: Tone, height: CGFloat, gap: CGFloat, indent: CGFloat = 0, marker: String? = nil, into out: NSMutableAttributedString) {
		let start = out.length
		if start > 0 { out.append(NSAttributedString(string: "\n")) }
		let body = NSMutableAttributedString()
		if let marker {
			body.append(NSAttributedString(string: marker + "\t", attributes: [.font: marker == bullet ? Fonts.text(size) : .monospacedDigitSystemFont(ofSize: size, weight: .medium), .foregroundColor: marker == bullet ? tone.ink : Th.Native.ink3]))
		}
		inline(nodes, size: size, weight: weight, tone: tone, into: body)
		// A line break inside a paragraph stays in the paragraph, so its spacing applies once.
		body.mutableString.replaceOccurrences(of: "\n", with: "\u{2028}", range: NSRange(location: 0, length: body.length))
		let font = Fonts.text(size, weight)
		body.addAttributes(style(font, height: height, before: start > 0 ? gap : 0, indent: indent, hang: marker == nil ? 0 : 22), range: NSRange(location: 0, length: body.length))
		out.append(body)
	}

	static func parts(_ blocks: [Block], tone: Tone = .reply) -> [Part] {
		var parts: [Part] = []
		var running = NSMutableAttributedString()
		let flush = {
			if running.length > 0 { parts.append(.text(running)) }
			running = NSMutableAttributedString()
		}
		let size = tone.size
		for block in blocks {
			switch block {
			case .paragraph(let nodes):
				paragraph(nodes, size: size, tone: tone, height: Th.textLine, gap: 10, into: running)
			case .heading(let level, let nodes):
				let big: CGFloat = level == 1 ? size + 5 : level == 2 ? size + 2 : size
				paragraph(nodes, size: big, weight: .semibold, tone: tone, height: (big * 1.3).rounded(), gap: 20, into: running)
			case .list(let items):
				// Every depth counts for itself from the first number written there, and starts over under a new item.
				var counts: [Int: Int] = [:]
				for (index, item) in items.enumerated() {
					for deeper in counts.keys where deeper > item.depth { counts[deeper] = nil }
					if let number = item.number { counts[item.depth] = counts[item.depth].map { $0 + 1 } ?? number }
					let marker = item.number == nil ? bullet : "\(counts[item.depth]!)."
					paragraph(item.inline, size: size, tone: tone, height: Th.textLine, gap: index == 0 ? 10 : 4, indent: 4 + CGFloat(item.depth) * 20, marker: marker, into: running)
				}
			case .code(let lang, let text): flush(); parts.append(.code(lang: lang, text: text))
			case .table(let head, let rows): flush(); parts.append(.table(head: head, rows: rows))
			case .quote(let inner): flush(); parts.append(.quote(Prose.parts(inner, tone: .quoted)))
			case .rule: flush(); parts.append(.rule)
			}
		}
		flush()
		return parts
	}

	// A transcript draws the same replies again whenever it changes, so each text is set once.
	private static var set: [String: [Part]] = [:]
	// `people` are those it told.
	static func parts(of text: String, people: [Addressee] = []) -> [Part] {
		let key = people.isEmpty ? text : "\(people.map { $0.now ?? $0.name }) \(text)"
		if let parts = set[key] { return parts }
		if set.count > 400 { set.removeAll() }
		var parts = parts(Markdown.parse(text))
		if !people.isEmpty { parts = parts.map { if case .quote = $0 { $0 } else { marked($0, people, mine: false, reply: true) } } }
		set[key] = parts
		return parts
	}

	// ---- A message as attributed text ----

	// Its lines stay on one grid, so blank lines are as tall as they were typed. Code and a quotation have room of
	// their own around them instead.
	static func parts(_ blocks: [MessageBlock], tone: Tone) -> [Part] {
		var parts: [Part] = []
		var running = NSMutableAttributedString()
		let font = Fonts.text(tone.size)
		let flush = {
			if running.length > 0 { parts.append(.text(running)) }
			running = NSMutableAttributedString()
		}
		let line = { (nodes: [Inline], gap: Int, marker: NSAttributedString?, indent: CGFloat, hang: CGFloat) in
			if running.length > 0 { running.append(plain(String(repeating: "\n", count: gap + 1), font: font, color: tone.ink, height: Th.messageLine)) }
			let body = NSMutableAttributedString()
			inline(nodes, size: tone.size, tone: tone, into: body)
			if let marker {
				// An item's further lines hang under its first.
				body.mutableString.replaceOccurrences(of: "\n", with: "\u{2028}", range: NSRange(location: 0, length: body.length))
				body.insert(NSAttributedString(string: "\t", attributes: [.font: font]), at: 0)
				body.insert(marker, at: 0)
			}
			body.addAttributes(style(font, height: Th.messageLine, indent: indent, hang: hang), range: NSRange(location: 0, length: body.length))
			running.append(body)
		}
		for block in blocks {
			switch block.kind {
			case .text(let nodes): line(nodes, block.gap, nil, 0, 0)
			case .list(let items):
				let markers = items.map { item in
					NSAttributedString(string: item.marker.isEmpty ? bullet : item.marker, attributes: [.font: item.marker.isEmpty ? font : .monospacedDigitSystemFont(ofSize: tone.size, weight: .medium), .foregroundColor: tone.ink])
				}
				let hang = max(22, (markers.map { $0.size().width }.max() ?? 0).rounded(.up) + 6)
				for (index, item) in items.enumerated() {
					line(item.inline, index == 0 ? block.gap : item.gap, markers[index], CGFloat(item.depth) * 20, hang)
				}
			case .code(let lang, let text): flush(); parts.append(.code(lang: lang, text: text))
			case .quote(let inner): flush(); parts.append(.quote(Prose.parts(inner, tone: tone)))
			}
		}
		flush()
		return parts
	}

	private static var sent: [String: [Part]] = [:]
	static func parts(ofMessage text: String, tone: MessageView.Tone, people: [Addressee]) -> [Part] {
		let key = "\(tone) \(people.map { $0.now ?? $0.name }) \(text)"
		if let parts = sent[key] { return parts }
		if sent.count > 400 { sent.removeAll() }
		var parts = parts(MessageText.parse(text), tone: tone == .mine ? .sent : .plain)
		if tone != .agent { parts = parts.map { marked($0, people, mine: tone == .mine) } }
		sent[key] = parts
		return parts
	}

	// Sets the names of `people` and Tiny apart, in words but not in code or a link. Someone named by their address who
	// has joined since shows by their name.
	private static func marked(_ part: Part, _ people: [Addressee], mine: Bool, reply: Bool = false) -> Part {
		switch part {
		case .text(let text):
			let found = Mentions.all(in: text.string, people)
			if found.isEmpty { return part }
			let out = NSMutableAttributedString(attributedString: text)
			// From the end, so the places before stay right.
			for (range, person) in found.reversed() {
				let set = text.attributes(at: range.location, effectiveRange: nil)
				if set[.link] != nil || set[.backgroundColor] != nil { continue }
				let name = person.now.map { "@\($0)" } ?? (text.string as NSString).substring(with: range)
				out.replaceCharacters(in: range, with: name)
				let range = NSRange(location: range.location, length: (name as NSString).length)
				out.addAttribute(.font, value: Fonts.text(Th.text, .semibold), range: range)
				// Replies on the iPhone draw without `ProseLayout`, so a tint there would have square corners.
				if !reply || !Th.phone { out.addAttribute(.backgroundColor, value: mine ? Th.Native.onBlue : Th.Native.blueSoft, range: range) }
				if !mine { out.addAttribute(.foregroundColor, value: Th.Native.blueMark, range: range) }
			}
			return .text(out)
		case .quote(let inner): return .quote(inner.map { marked($0, people, mine: mine) })
		default: return part
		}
	}
}

// ---- A reply ----

struct MarkdownView: View {
	let text: String
	// A reply still being written changes with every word, so its settings are not kept.
	var kept = true
	var people: [Addressee] = []

	var body: some View {
		PartsView(parts: kept ? Prose.parts(of: text, people: people) : Prose.parts(Markdown.parse(text))).frame(maxWidth: .infinity, alignment: .leading)
	}
}

// ---- A message ----

// What a person or another agent sent, as wide as its widest line or block. The bubble around it is the transcript's.
struct MessageView: View {
	enum Tone { case mine, theirs, agent }
	let text: String
	let tone: Tone
	// Those it may name.
	let people: [Addressee]

	var body: some View {
		let parts = Prose.parts(ofMessage: text, tone: tone, people: people)
		if parts.count == 1, case .text(let words) = parts[0] { ProseText(text: words, maxWidth: MessageStack.limit, hugs: true, rounds: true) }
		else { MessageParts(parts: parts, ink: tone == .mine ? Th.white : Th.ink, bleed: 7) }
	}
}

private struct MessageParts: View {
	let parts: [Prose.Part]
	let ink: Color
	// How far code reaches past the words on both sides, so it stands 8 points from the bubble's edge all around.
	var bleed: CGFloat = 0

	var body: some View {
		MessageStack {
			ForEach(parts.indices, id: \.self) { index in
				switch parts[index] {
				case .text(let text): ProseText(text: text, maxWidth: MessageStack.limit, hugs: true, rounds: true)
				case .code(let lang, let text):
					CodeBlock(lang: lang, text: text, corner: 10)
						.padding(.horizontal, -bleed)
						.padding(.top, bleed > 0 && index == 0 ? -1 : 0)
						.padding(.bottom, bleed > 0 && index == parts.count - 1 ? -1 : 0)
				case .quote(let inner):
					// Yellow is the agent's, so a quotation in a message has a rule in the message's own ink.
					AnyView(MessageParts(parts: inner, ink: ink))
						.padding(.leading, 14)
						.overlay(alignment: .leading) { Capsule().fill(ink.opacity(0.45)).frame(width: 3).padding(.vertical, 2) }
				case .table, .rule: EmptyView()
				}
			}
		}
	}
}

// Blocks one under the other, all as wide as the widest of them wants to be. In a VStack, a block of code would take all
// the width there is.
private struct MessageStack: Layout {
	static let limit: CGFloat = 460
	private let spacing: CGFloat = 8

	func makeCache(subviews: Subviews) -> CGFloat { subviews.map { $0.sizeThatFits(.unspecified).width }.max() ?? 0 }
	func updateCache(_ cache: inout CGFloat, subviews: Subviews) { cache = makeCache(subviews: subviews) }

	func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout CGFloat) -> CGSize {
		let width = min(proposal.width ?? .infinity, Self.limit, cache)
		let heights = subviews.map { $0.sizeThatFits(ProposedViewSize(width: width, height: nil)).height }
		return CGSize(width: width, height: heights.reduce(0, +) + spacing * CGFloat(max(0, heights.count - 1)))
	}

	func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout CGFloat) {
		var y = bounds.minY
		for view in subviews {
			let offered = ProposedViewSize(width: bounds.width, height: nil)
			view.place(at: CGPoint(x: bounds.minX, y: y), proposal: offered)
			y += view.sizeThatFits(offered).height + spacing
		}
	}
}

private struct PartsView: View {
	let parts: [Prose.Part]

	var body: some View {
		VStack(alignment: .leading, spacing: 14) {
			ForEach(parts.indices, id: \.self) { index in
				switch parts[index] {
				case .text(let text): ProseText(text: text, maxWidth: Th.measure)
				case .code(let lang, let text): CodeBlock(lang: lang, text: text)
				case .table(let head, let rows): TableBlock(head: head, rows: rows)
				case .quote(let inner):
					PartsView(parts: inner)
						.padding(.leading, 16).padding(.vertical, 2)
						.overlay(alignment: .leading) { Capsule().fill(Th.yellow).frame(width: 3) }
				case .rule: Rectangle().fill(Th.line).frame(height: 1).padding(.vertical, 10)
				}
			}
		}
	}
}

// A block of code: its language, a button that copies it, and the code, which scrolls sideways when it is wide.
private struct CodeBlock: View {
	let lang: String
	let text: String
	var corner = Th.card

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			HStack(spacing: 8) {
				Text(lang.isEmpty ? "text" : lang.lowercased()).font(.ui(11.5, .medium)).foregroundStyle(Th.ink3)
				Spacer()
				CopyButton(text: text)
			}
			.padding(.leading, 14).padding(.trailing, 5).frame(height: 34)
			ScrollView(.horizontal) {
				ProseText(text: Prose.code(text, lang: lang))
					.padding(.horizontal, 14).padding(.bottom, 13)
			}
			.scrollBounceBehavior(.basedOnSize, axes: .horizontal)
			.scrollIndicators(.automatic)
		}
		.background(Th.codeBg)
		.framed(corner: corner)
	}
}

// A table ruled by hairlines. A wide one keeps its columns readable and scrolls sideways.
private struct TableBlock: View {
	let head: [[Inline]]
	let rows: [[[Inline]]]

	var body: some View {
		ScrollView(.horizontal) {
			Grid(alignment: .topLeading, horizontalSpacing: 24, verticalSpacing: 0) {
				GridRow { ForEach(head.indices, id: \.self) { cell(head[$0], weight: .semibold) } }
				ForEach(rows.indices, id: \.self) { r in
					Rectangle().fill(Th.line).frame(height: 1).gridCellUnsizedAxes(.horizontal)
					GridRow { ForEach(head.indices, id: \.self) { c in cell(c < rows[r].count ? rows[r][c] : [], weight: .regular) } }
				}
			}
			.fixedSize()
		}
		.scrollBounceBehavior(.basedOnSize, axes: .horizontal)
	}

	// A cell wraps past 320 points, so one long cell does not stretch its column across the whole table.
	private func cell(_ nodes: [Inline], weight: NativeFont.Weight) -> some View {
		let text = NSMutableAttributedString()
		Prose.inline(nodes, size: Th.text, weight: weight, tone: .reply, into: text)
		text.addAttributes(Prose.style(Fonts.text(Th.text, weight), height: Th.messageLine), range: NSRange(location: 0, length: text.length))
		return ProseText(text: text, maxWidth: 320, hugs: true).padding(.vertical, 6)
	}
}
