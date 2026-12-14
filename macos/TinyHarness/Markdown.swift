// A small Markdown reader for the agent's replies, ported from public/markdown.js so a reply reads the same in the
// app and on the page. parse() turns text into plain blocks, and the views in Transcript.swift draw them. Nothing the
// agent writes is read as anything but text, and only web and mail links open.
import Foundation
import SwiftUI

indirect enum Inline {
	case text(String)
	case code(String)
	case strong([Inline])
	case em([Inline])
	case strike([Inline])
	case link([Inline], String)
}

indirect enum Block {
	case code(lang: String, text: String)
	case heading(level: Int, inline: [Inline])
	case rule
	case list(ordered: Bool, items: [(depth: Int, inline: [Inline])])
	case quote([Block])
	case table(head: [[Inline]], rows: [[[Inline]]])
	case paragraph([Inline])
}

enum Markdown {
	private static func re(_ pattern: String) -> NSRegularExpression { try! NSRegularExpression(pattern: pattern) }
	private static let fence = re(#"^ {0,3}(```+|~~~+)\s*([\w+#.-]*)\s*$"#)
	private static let heading = re(#"^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$"#)
	private static let rule = re(#"^ {0,3}([-*_])(\s*\1){2,}\s*$"#)
	private static let item = re(#"^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$"#)
	private static let quote = re(#"^ {0,3}>\s?(.*)$"#)
	private static let divider = re(#"^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$"#)

	private static func match(_ regex: NSRegularExpression, _ text: String) -> [String]? {
		let ns = text as NSString
		guard let m = regex.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) else { return nil }
		return (0 ..< m.numberOfRanges).map { m.range(at: $0).location == NSNotFound ? "" : ns.substring(with: m.range(at: $0)) }
	}

	private static func cells(_ line: String) -> [String] {
		var text = line.trimmingCharacters(in: .whitespaces)
		if text.hasPrefix("|") { text.removeFirst() }
		if text.hasSuffix("|") { text.removeLast() }
		return text.components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
	}

	private static func blank(_ line: String) -> Bool { line.trimmingCharacters(in: .whitespaces).isEmpty }
	private static func ordered(_ marker: String) -> Bool { marker.first?.isNumber == true }

	static func parse(_ text: String) -> [Block] {
		let lines = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n")
		var blocks: [Block] = []
		var i = 0
		let startsBlock = { (line: String) in [fence, heading, rule, item, quote].contains { match($0, line) != nil } }
		// A row of cells over a divider. It may follow a line of text with no blank line between.
		let startsTable = { (at: Int) in lines[at].contains("|") && at + 1 < lines.count && match(divider, lines[at + 1]) != nil && lines[at + 1].contains("-") }

		while i < lines.count {
			let line = lines[i]
			if blank(line) { i += 1; continue }
			if let f = match(fence, line) {
				var body: [String] = []
				i += 1
				// An unclosed fence runs to the end, which is what a reply still being written looks like.
				while i < lines.count {
					let t = lines[i].trimmingCharacters(in: .whitespaces)
					if t.hasPrefix(f[1]) && t.allSatisfy({ $0 == "`" || $0 == "~" }) { break }
					body.append(lines[i]); i += 1
				}
				i += 1
				blocks.append(.code(lang: f[2], text: body.joined(separator: "\n")))
				continue
			}
			if let h = match(heading, line) {
				blocks.append(.heading(level: h[1].count, inline: parseInline(h[2])))
				i += 1
				continue
			}
			if match(rule, line) != nil { blocks.append(.rule); i += 1; continue }
			if match(quote, line) != nil {
				var body: [String] = []
				while i < lines.count, let q = match(quote, lines[i]) { body.append(q[1]); i += 1 }
				blocks.append(.quote(parse(body.joined(separator: "\n"))))
				continue
			}
			if let first = match(item, line) {
				var items: [(Int, String)] = []
				let isOrdered = ordered(first[2])
				while i < lines.count {
					if let next = match(item, lines[i]) {
						let depth = next[1].replacingOccurrences(of: "\t", with: "    ").count / 2
						// A numbered item after bullets, or the reverse, starts a new list.
						if depth == 0 && ordered(next[2]) != isOrdered { break }
						items.append((depth, next[3]))
					} else if !blank(lines[i]), lines[i].first?.isWhitespace == true, !items.isEmpty {
						// An indented line continues the item above it.
						items[items.count - 1].1 += " " + lines[i].trimmingCharacters(in: .whitespaces)
					} else if blank(lines[i]), i + 1 < lines.count, let after = match(item, lines[i + 1]) {
						// A blank line between two items does not end the list.
						if after[1].isEmpty && ordered(after[2]) != isOrdered { break }
					} else { break }
					i += 1
				}
				blocks.append(.list(ordered: isOrdered, items: items.map { ($0.0, parseInline($0.1)) }))
				continue
			}
			if startsTable(i) {
				let head = cells(line).map(parseInline)
				var rows: [[[Inline]]] = []
				i += 2
				while i < lines.count, lines[i].contains("|"), !blank(lines[i]) { rows.append(cells(lines[i]).map(parseInline)); i += 1 }
				blocks.append(.table(head: head, rows: rows))
				continue
			}
			var body: [String] = []
			while i < lines.count, !blank(lines[i]), !(!body.isEmpty && (startsBlock(lines[i]) || startsTable(i))) {
				body.append(lines[i].trimmingCharacters(in: .whitespaces)); i += 1
			}
			blocks.append(.paragraph(parseInline(body.joined(separator: "\n"))))
		}
		return blocks
	}

	// One pattern per inline form, tried at each position in this order. Code comes first so that nothing inside
	// backticks is read as formatting.
	private static let codeSpan = re(#"^(`+)([\s\S]*?[^`])\1(?!`)"#)
	private static let linked = re(#"^!?\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)"#)
	private static let bare = re(#"^https?://[^\s<>()\[\]`"']*[^\s<>()\[\]`"'.,;:!?]"#)
	private static let strong = re(#"^(\*\*|__)(?=\S)([\s\S]*?\S)\1"#)
	private static let em = re(#"^(\*|_)(?=\S)([\s\S]*?\S)\1(?![\w*])"#)
	private static let strike = re(#"^~~(?=\S)([\s\S]*?\S)~~"#)
	private static let escapable = Set("\\`*_{}[]()#+-.!|~<>")

	static func parseInline(_ text: String) -> [Inline] {
		var out: [Inline] = []
		var plain = ""
		let flush = { if !plain.isEmpty { out.append(.text(plain)); plain = "" } }
		let chars = Array(text)
		var i = 0
		while i < chars.count {
			if chars[i] == "\\", i + 1 < chars.count, escapable.contains(chars[i + 1]) {
				plain.append(chars[i + 1]); i += 2; continue
			}
			// Every inline form starts with one of these, so other characters are plain text at once.
			guard "`[!h*_~".contains(chars[i]) else { plain.append(chars[i]); i += 1; continue }
			let rest = String(chars[i...])
			// An underscore or a bare URL inside a word is plain text, as in snake_case names.
			let insideWord = i > 0 && (chars[i - 1].isLetter || chars[i - 1].isNumber || chars[i - 1] == "_")
			var found: (Inline, Int)?
			if !(insideWord && (chars[i] == "_" || chars[i] == "h")) {
				if let m = match(codeSpan, rest) {
					var body = m[2]
					if body.count >= 2, body.hasPrefix(" "), body.hasSuffix(" ") { body = String(body.dropFirst().dropLast()) }
					found = (.code(body), m[0].count)
				} else if let m = match(linked, rest) {
					found = (.link(parseInline(m[1].isEmpty ? m[2] : m[1]), m[2]), m[0].count)
				} else if let m = match(bare, rest) {
					found = (.link([.text(m[0])], m[0]), m[0].count)
				} else if let m = match(strong, rest) {
					found = (.strong(parseInline(m[2])), m[0].count)
				} else if let m = match(em, rest) {
					found = (.em(parseInline(m[2])), m[0].count)
				} else if let m = match(strike, rest) {
					found = (.strike(parseInline(m[1])), m[0].count)
				}
			}
			if let (node, length) = found {
				flush()
				out.append(node)
				i += length
			} else {
				plain.append(chars[i]); i += 1
			}
		}
		flush()
		return out
	}

	// A transcript draws the same replies again whenever it changes, so each text is parsed once.
	@MainActor private static var parsed: [String: [Block]] = [:]
	@MainActor static func cached(_ text: String) -> [Block] {
		if let blocks = parsed[text] { return blocks }
		if parsed.count > 400 { parsed.removeAll() }
		let blocks = parse(text)
		parsed[text] = blocks
		return blocks
	}

	// Only web and mail links become links. Anything else, such as javascript:, is shown as its text.
	static func safeLink(_ href: String) -> URL? {
		let lower = href.lowercased()
		guard lower.hasPrefix("http://") || lower.hasPrefix("https://") || lower.hasPrefix("mailto:") else { return nil }
		return URL(string: href)
	}

	// Inline nodes as one attributed string, in Geist at the reply's size.
	@MainActor
	static func attributed(_ inline: [Inline], size: CGFloat, weight: CGFloat = 400, slanted: Bool = false, struck: Bool = false) -> AttributedString {
		var out = AttributedString()
		for node in inline {
			switch node {
			case .text(let text):
				var part = AttributedString(text)
				part.swiftUI.font = Font(Fonts.nsFont("Geist", size, weight, slanted: slanted))
				if struck { part.swiftUI.strikethroughStyle = .single }
				out += part
			case .code(let text):
				var part = AttributedString(text)
				part.swiftUI.font = Font(Fonts.nsFont("Geist Mono", size * 0.88, 400))
				part.swiftUI.backgroundColor = Th.fill
				out += part
			case .strong(let children): out += attributed(children, size: size, weight: 650, slanted: slanted, struck: struck)
			case .em(let children): out += attributed(children, size: size, weight: weight, slanted: true, struck: struck)
			case .strike(let children): out += attributed(children, size: size, weight: weight, slanted: slanted, struck: true)
			case .link(let children, let href):
				var part = attributed(children, size: size, weight: weight, slanted: slanted, struck: struck)
				if let url = safeLink(href) {
					part.link = url
					part.swiftUI.underlineStyle = Text.LineStyle(pattern: .solid, color: Th.red)
				}
				out += part
			}
		}
		return out
	}
}
