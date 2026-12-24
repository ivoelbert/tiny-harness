// Reads what a person sent, which is not Markdown the way a reply is: people type fast and paste code, logs and globs.
// So a mark is taken only when it can hardly be anything else, and what is left keeps its line breaks, indentation and
// numbers. A heading, a table, a backslash or __init__ is shown as typed. public/message.js is this file's twin, with
// the same patterns; change them together. Design/Prose.swift draws it.
import Foundation

struct MessageBlock {
	enum Kind {
		case text([Inline])
		case list([MessageItem])
		case code(lang: String, text: String)
		case quote([MessageBlock])
	}
	// The number of blank lines typed above it.
	let gap: Int
	let kind: Kind
}

struct MessageItem {
	let gap: Int
	let depth: Int
	// A number as typed, or nothing for a bullet.
	let marker: String
	let inline: [Inline]
}

enum MessageText {
	private static func re(_ pattern: String, _ options: NSRegularExpression.Options = []) -> NSRegularExpression { try! NSRegularExpression(pattern: pattern, options: options) }
	private static let fence = re(#"^(\s*)(`{3,}|~{3,})(.*)$"#)
	private static let lang = re(#"^\s*([A-Za-z0-9_+#.-]*)\s*$"#)
	private static let rule = re(#"^\s*([-*])(\s*\1){2,}\s*$"#)
	private static let item = re(#"^(\s*)([-*]|[0-9]{1,9}[.)])(\s+)(\S.*)$"#)
	// ">= 5" and ">>> print()" are no quotations.
	private static let quote = re(#"^ {0,3}> (.*\S.*)$"#)
	private static let quoted = re(#"^ {0,3}>(?: (.*))?$"#)

	// A star opens only where a word could start and closes only where one could end, so **kwargs, 2*3*4, src/*.ts and
	// *test*.js are left alone. Underscores never format. Each mark must close on its own line and within a limited
	// distance, which keeps reading a pasted log in proportion to its length.
	private static let open = #"(?<![A-Za-z0-9_*~/\\.)\]`$=+&%^@#-])"#
	private static let close = #"(?![A-Za-z0-9_*~/\\(\[`$=+&%^@#-]|\.[A-Za-z0-9])"#
	private static let marks = re([
		#"(?<![A-Za-z0-9_`\\])(`+)(?!`)([^\n]{0,1000}?[^`\n])\1(?!`)"#,
		#"\[([^\[\]\n]{1,400})\]\(((?:https?://|mailto:)(?:[^\s()<>]|\([^\s()<>]{0,400}\)){1,2000})\)"#,
		#"(?<![A-Za-z0-9_])(https?://[^\s<>()\[\]`"']{0,4000}[^\s<>()\[\]`"'.,;:!?])"#,
		open + #"\*\*(?![\s/*])((?:(?!\*\*)[^\n]){0,400}?[^\s(\[{\\*])\*\*"# + close,
		open + #"\*(?![\s/.,)\]*])([^*\n]{0,400}?[^\s(\[{/\\*])\*"# + close,
		open + #"~~(?![\s~])((?:(?!~~)[^\n]){0,400}?[^\s~])~~"# + close,
	].joined(separator: "|"), .caseInsensitive)

	// The parts of a match, where a group that took no part is nil.
	private static func groups(_ match: NSTextCheckingResult, in text: NSString) -> [String?] {
		(0 ..< match.numberOfRanges).map { match.range(at: $0).location == NSNotFound ? nil : text.substring(with: match.range(at: $0)) }
	}

	private static func match(_ regex: NSRegularExpression, _ line: String) -> [String?]? {
		let ns = line as NSString
		return regex.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)).map { groups($0, in: ns) }
	}

	// The words of a link hold no other link.
	static func parseInline(_ text: String, links: Bool = true) -> [Inline] {
		var out: [Inline] = []
		var at = 0
		let ns = text as NSString
		for found in marks.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
			let part = groups(found, in: ns)
			if !links, part[4] != nil || part[5] != nil { continue }
			if found.range.location > at { out.append(.text(ns.substring(with: NSRange(location: at, length: found.range.location - at)))) }
			at = NSMaxRange(found.range)
			if let code = part[2] { out.append(.code(code.hasPrefix(" `") || code.hasSuffix("` ") ? code.trimmingCharacters(in: .whitespaces) : code)) }
			else if let label = part[3], let href = part[4] { out.append(.link(parseInline(label, links: false), href)) }
			else if let url = part[5] { out.append(.link([.text(url)], url)) }
			else if let strong = part[6] { out.append(.strong(parseInline(strong, links: links))) }
			else if let em = part[7] { out.append(.em(parseInline(em, links: links))) }
			else if let strike = part[8] { out.append(.strike(parseInline(strike, links: links))) }
		}
		if at < ns.length { out.append(.text(ns.substring(from: at))) }
		return out
	}

	private static func blank(_ line: some StringProtocol) -> Bool { line.allSatisfy(\.isWhitespace) }

	// Takes up to `count` spaces or tabs off the start of a line.
	private static func outdent(_ line: String, _ count: Int) -> String {
		String(line.dropFirst(min(count, line.prefix(while: \.isWhitespace).count)))
	}

	private static func trimmedEnd(_ line: String) -> Substring {
		var end = line[...]
		while end.last?.isWhitespace == true { end.removeLast() }
		return end
	}

	// A block while its lines are gathered.
	private struct Draft {
		enum Kind { case text, list, code(String), quote([MessageBlock]) }
		var gap: Int
		var kind: Kind
		var text = ""
		var items: [(gap: Int, depth: Int, marker: String, inset: Int, text: String)] = []
	}

	static func parse(_ text: String, level: Int = 0) -> [MessageBlock] {
		let lines = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").components(separatedBy: "\n")
		var blocks: [Draft] = []
		var gap = 0
		var i = 0
		// The shortest fence that nothing below closes, so that a long message is not searched to its end again and again.
		var unclosed = Int.max

		func add(_ kind: Draft.Kind, _ text: String = "") {
			blocks.append(Draft(gap: blocks.isEmpty ? 0 : gap, kind: kind, text: text))
			gap = 0
		}
		func addText(_ line: String) {
			let last = blocks.count - 1
			let breaks = String(repeating: "\n", count: gap + 1)
			if last >= 0, case .text = blocks[last].kind {
				blocks[last].text += breaks + line
			} else if last >= 0, case .list = blocks[last].kind, line.first?.isWhitespace == true {
				// An indented line belongs to the item above it, and keeps what it is set in beyond the item's own words.
				let item = blocks[last].items.count - 1
				blocks[last].items[item].text += breaks + outdent(line, blocks[last].items[item].inset)
			} else { return add(.text, line) }
			gap = 0
		}
		// The code that starts at this line, with `end` the line after it. People also write code on the fence's own lines.
		func code(at start: Int) -> (lang: String, text: String, end: Int)? {
			guard let found = match(fence, lines[start]), let indent = found[1], let mark = found[2], let rest = found[3] else { return nil }
			let name = match(lang, rest)?[1]
			if name == nil, mark.hasPrefix("~") || rest.contains("`") || mark.count >= unclosed { return nil }
			var body = name == nil ? [rest] : []
			var end = start + 1
			var closed = false
			while end < lines.count, !closed {
				var line = lines[end]
				end += 1
				// Asked first because it is quick, and few lines of code hold a fence.
				if line.contains(mark.first!) {
					var ending = trimmedEnd(line)
					if ending.hasSuffix(mark) {
						closed = true
						while ending.last == mark.first { ending.removeLast() }
						line = String(ending)
					}
				}
				if !closed || !blank(line) { body.append(outdent(line, indent.count)) }
			}
			if !closed {
				unclosed = min(unclosed, mark.count)
				if name == nil { return nil }
				while let last = body.last, blank(last) { body.removeLast() }
			}
			return (name ?? "", body.joined(separator: "\n"), end)
		}

		while i < lines.count {
			let line = lines[i]
			guard let first = line.first(where: { !$0.isWhitespace }) else { gap += 1; i += 1; continue }
			// Every block but text starts with one of these, so other lines are settled at once.
			guard "`~>-*0123456789".contains(first) else { addText(line); i += 1; continue }
			if let code = code(at: i) {
				if !blank(code.text) { add(.code(code.lang), code.text) }
				// Fences around nothing are what was typed.
				else { for typed in lines[i ..< code.end] { if blank(typed) { gap += 1 } else { addText(typed) } } }
				i = code.end
				continue
			}
			if level < 4, match(quote, line) != nil {
				var body: [String] = []
				while i < lines.count, let next = match(quoted, lines[i]) { body.append(next[1] ?? ""); i += 1 }
				add(.quote(parse(body.joined(separator: "\n"), level: level + 1)))
				continue
			}
			if match(rule, line) == nil, let found = match(item, line), let indent = found[1], let marker = found[2], let space = found[3], let words = found[4] {
				if case .list? = blocks.last?.kind {} else { add(.list) }
				let depth = min(6, indent.replacingOccurrences(of: "\t", with: "    ").count / 2)
				blocks[blocks.count - 1].items.append((gap, depth, marker.first!.isNumber ? marker : "", indent.count + marker.count + space.count, words))
				gap = 0
			} else { addText(line) }
			i += 1
		}
		return blocks.map { block in
			let kind: MessageBlock.Kind = switch block.kind {
			case .text: .text(parseInline(block.text))
			case .list: .list(block.items.map { MessageItem(gap: $0.gap, depth: $0.depth, marker: $0.marker, inline: parseInline($0.text)) })
			case .code(let lang): .code(lang: lang, text: block.text)
			case .quote(let inner): .quote(inner)
			}
			return MessageBlock(gap: block.gap, kind: kind)
		}
	}
}
