// Which parts of a block of code to color: comments, strings, numbers, and the words a language keeps for itself. It
// reads tokens, not grammar, so it is right about most code in most languages and never wrong enough to mislead. A
// language it does not know is left plain.
import Foundation

enum CodeColors {
	enum Kind { case comment, string, number, keyword, added, removed }

	private static let words: [String: String] = [
		"js": "as async await break case catch class const continue default delete do else enum export extends false finally for from function if implements import in instanceof interface let new null of private public readonly return static super switch this throw true try type typeof undefined var void while yield",
		"swift": "actor as async await break case catch class continue default defer do else enum extension false for func guard if import in init inout internal is lazy let mutating nil override private protocol public return self some static struct super switch throw throws true try typealias var weak where while",
		"py": "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield",
		"sh": "case do done elif else esac exit export fi for function if in local return set then until while",
		"go": "break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var",
		"rust": "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while",
		"sql": "add alter and as asc between by case create delete desc distinct drop else end exists from group having in index inner insert into is join key left like limit not null on or order outer primary references right select set table then union unique update values when where with",
		"c": "auto bool break case char class const continue default delete do double else enum extern false final float for if import int interface long namespace new null nullptr package private protected public return short static struct super switch template this throw true try typedef unsigned using virtual void while",
		"json": "true false null",
		"css": "",
	]
	private static let names: [String: String] = [
		"js": "js", "jsx": "js", "ts": "js", "tsx": "js", "javascript": "js", "typescript": "js", "mjs": "js",
		"swift": "swift", "py": "py", "python": "py", "rb": "py", "ruby": "py", "sh": "sh", "bash": "sh", "zsh": "sh", "shell": "sh", "console": "sh",
		"yaml": "sh", "yml": "sh", "toml": "sh", "dockerfile": "sh", "go": "go", "rust": "rust", "rs": "rust", "sql": "sql",
		"c": "c", "h": "c", "cpp": "c", "cs": "c", "java": "c", "kotlin": "c", "json": "json", "jsonc": "json", "css": "css",
	]
	private static let patterns: [String: NSRegularExpression] = words.reduce(into: [:]) { made, entry in
		let (name, words) = entry
		let comment = ["py", "sh"].contains(name) ? #"(?<![^\s])#[^\n]*"# : name == "sql" ? #"--[^\n]*|/\*[\s\S]*?(?:\*/|\z)"# : name == "css" ? #"/\*[\s\S]*?(?:\*/|\z)"# : #"//[^\n]*|/\*[\s\S]*?(?:\*/|\z)"#
		let string = #""(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'"# + (["js", "go"].contains(name) ? #"|`(?:\\.|[^`\\])*(?:`|\z)"# : "")
		let keyword = words.isEmpty ? #"(?!)"# : #"(?<![\w.$-])(?:"# + words.split(separator: " ").joined(separator: "|") + #")(?![\w-])"#
		made[name] = try! NSRegularExpression(pattern: "(\(comment))|(\(string))|(\(keyword))|((?<![\\w#.-])\\d[\\w.]*)", options: name == "sql" ? .caseInsensitive : [])
	}

	static func marks(_ text: String, lang: String) -> [(range: NSRange, kind: Kind)] {
		let lang = lang.lowercased()
		let whole = NSRange(location: 0, length: (text as NSString).length)
		// A very long block is read as text by everyone, and coloring it would hold up the reply.
		guard whole.length < 60_000 else { return [] }
		if lang == "diff" || lang == "patch" {
			var marks: [(NSRange, Kind)] = []
			(text as NSString).enumerateSubstrings(in: whole, options: .byLines) { line, range, _, _ in
				if line?.hasPrefix("+") == true { marks.append((range, .added)) } else if line?.hasPrefix("-") == true { marks.append((range, .removed)) }
			}
			return marks
		}
		guard let name = names[lang], let pattern = patterns[name] else { return [] }
		let kinds: [Kind] = [.comment, .string, .keyword, .number]
		return pattern.matches(in: text, range: whole).compactMap { match in
			kinds.indices.first { match.range(at: $0 + 1).location != NSNotFound }.map { (match.range, kinds[$0]) }
		}
	}
}
