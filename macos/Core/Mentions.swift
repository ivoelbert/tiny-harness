// Who a message is for. A session belongs to the agent, so a message goes to Tiny unless it names someone in the
// project: “@Ana look at this” is for Ana alone, and “@Tiny fix it, @Ana review” is for both. Only the text decides.
// public/mentions.js is this file's twin; change them together.
import Foundation
import Observation

// Someone a message can name. A handle is what follows the @: the first name, or the whole name when two people share
// the first. Someone invited has only an address so far, and is named by what it has before its @.
struct Addressee: Identifiable, Hashable {
	let id: String
	let name: String
	let handle: String
	var invited = false
	// Someone a sent message named by an invitation, who joined with it since: this shows in place of what was typed.
	var now: String?
	static let tiny = Addressee(id: "", name: "Tiny", handle: "Tiny")
}

// Where a message goes: the people it names, and whether Tiny gets it.
struct Route: Equatable {
	var to: [Addressee]
	var tiny: Bool
}

enum Mentions {
	private static func short(_ name: String) -> String {
		let first = name.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
		guard let at = first.firstIndex(of: "@"), at != first.startIndex else { return first }
		return String(first[..<at])
	}

	// Everyone in a project but the person reading, then who is invited to it. Someone invited never changes the handle
	// of someone who is in the project.
	static func people(in project: Project?, me: String?) -> [Addressee] {
		let people = ([project?.owner].compactMap { $0 } + (project?.members ?? [])).filter { $0.id != me }
		let invited = (project?.invites ?? []).map { Person(id: $0.id, name: $0.email) }
		func named(_ person: Person, among others: [Person], invited: Bool = false) -> Addressee {
			let mine = short(person.name).lowercased()
			let taken = mine == "tiny" || others.contains { $0.id != person.id && short($0.name).lowercased() == mine }
			return Addressee(id: person.id, name: person.name, handle: taken ? person.name.trimmingCharacters(in: .whitespacesAndNewlines) : short(person.name), invited: invited)
		}
		return people.map { named($0, among: people) } + invited.map { named($0, among: people + invited, invited: true) }
	}

	private static let code = try! NSRegularExpression(pattern: #"```[\s\S]*?(?:```|\z)|`[^`\n]*`"#)

	// Where a text names people or Tiny. An address, a package such as @ana/ui and code name nobody.
	static func all(in text: String, _ people: [Addressee]) -> [(range: NSRange, person: Addressee)] {
		guard text.contains("@") else { return [] }
		var names = ["tiny": Addressee.tiny]
		for person in people {
			for name in [person.name.trimmingCharacters(in: .whitespacesAndNewlines), person.handle] where !name.isEmpty && names[name.lowercased()] == nil { names[name.lowercased()] = person }
		}
		let any = names.keys.sorted { $0.count > $1.count }.map(NSRegularExpression.escapedPattern).joined(separator: "|")
		guard let mark = try? NSRegularExpression(pattern: #"(?<![\p{L}\p{N}_@./-])@("# + any + #")(?![\p{L}\p{N}_/-]|[.@][\p{L}\p{N}])"#, options: .caseInsensitive) else { return [] }
		// Code gives way to as many spaces, so every place stays where it was.
		let words = NSMutableString(string: text)
		for match in code.matches(in: text, range: NSRange(location: 0, length: words.length)) { words.replaceCharacters(in: match.range, with: String(repeating: " ", count: match.range.length)) }
		return mark.matches(in: words as String, range: NSRange(location: 0, length: words.length)).compactMap { match in
			names[words.substring(with: match.range(at: 1)).lowercased()].map { (match.range, $0) }
		}
	}

	static func named(in text: String, _ people: [Addressee]) -> (people: [Addressee], tiny: Bool) {
		let found = Set(all(in: text, people).map(\.person))
		return (people.filter(found.contains), found.contains(.tiny))
	}

	// The people a sent message went to, as its text may name them.
	static func recipients(_ to: [(id: String, name: String)], in project: Project? = nil) -> [Addressee] {
		to.map { person in
			let member = project?.members.first { $0.invite == person.id }
			let now = member.flatMap { member in people(in: project, me: nil).first { $0.id == member.id }?.handle }
			return Addressee(id: person.id, name: person.name, handle: short(person.name), now: now)
		}
	}

	// The same people as they are now: whoever was named by an invitation has a name once they joined with it.
	static func joined(_ to: [(id: String, name: String)], in project: Project?) -> [(id: String, name: String)] {
		to.map { person in project?.members.first { $0.invite == person.id }.map { ($0.id, $0.name) } ?? person }
	}

	static func route(_ text: String, _ people: [Addressee]) -> Route {
		let named = named(in: text, people)
		return Route(to: named.people, tiny: named.tiny || named.people.isEmpty)
	}

	private static let typed = try! NSRegularExpression(pattern: #"(?:^|[^\p{L}\p{N}_@./`-])@([\p{L}\p{N}_'’.+@-]*(?: [\p{L}\p{N}_'’-]+)?)\z"#)

	// The @ being typed before the caret: where it starts and what follows it, which can be an address or hold one space
	// for a last name.
	// Places are counted as the text views count them.
	static func mention(in text: String, before caret: Int) -> (start: Int, query: String)? {
		let text = text as NSString
		guard caret <= text.length else { return nil }
		// A name is short, so a long text is not searched again with each letter.
		let from = max(0, caret - 200)
		let near = text.substring(with: NSRange(location: from, length: caret - from)) as NSString
		guard let match = typed.firstMatch(in: near as String, range: NSRange(location: 0, length: near.length)) else { return nil }
		let query = match.range(at: 1)
		return (from + query.location - 1, near.substring(with: query))
	}

	// Who the @ could mean. Any part of a name matches from its start.
	static func suggested(_ query: String, _ people: [Addressee]) -> [Addressee] {
		let wanted = query.lowercased()
		return (people + [.tiny]).filter { person in
			let name = person.name.lowercased()
			return name.hasPrefix(wanted) || name.split(whereSeparator: \.isWhitespace).contains { $0.hasPrefix(wanted) }
		}
	}

	static func list(_ names: [String], and last: String? = nil) -> String {
		let shown = (names.count > 3 ? [names[0], names[1], "\(names.count - 2) more"] : names) + [last].compactMap { $0 }
		return shown.count < 2 ? shown.joined() : "\(shown.dropLast().joined(separator: ", ")) and \(shown[shown.count - 1])"
	}

	// “To you and Tiny”, under a message that went to people.
	static func words(to people: [(id: String, name: String)], me: String?, tiny: Bool) -> String {
		"To \(list(people.map { $0.id == me ? "you" : $0.name }, and: tiny ? Addressee.tiny.name : nil))"
	}
}

// The menu of people over the composer while an @ is typed. The keyboard stays in the text, whose view reports what is
// typed and hands over the keys the menu answers.
@MainActor @Observable
final class MentionPicker {
	private(set) var found: [Addressee] = []
	var index = 0
	// Types over part of the text, as the keyboard would, so Undo takes it back.
	@ObservationIgnored var type: (_ range: NSRange, _ text: String) -> Void = { _, _ in }
	@ObservationIgnored private var typed: (start: Int, query: String)?
	// The @ the person closed the menu on.
	@ObservationIgnored private var declined: Int?

	func update(_ text: String, caret: Int?, _ people: [Addressee]) {
		let now = people.isEmpty ? nil : caret.flatMap { Mentions.mention(in: text, before: $0) }
		if now?.start != declined { declined = nil }
		if now?.start != typed?.start || now?.query != typed?.query { index = 0 }
		typed = now
		let list = now.map { declined == nil ? Mentions.suggested($0.query, people) : [] } ?? []
		if list != found { found = list }
	}

	func close() {
		typed = nil
		if !found.isEmpty { found = [] }
	}

	func decline() {
		declined = typed?.start
		found = []
	}

	func move(_ by: Int) { index = (index + by + found.count) % found.count }

	func choose(_ person: Addressee? = nil) {
		guard let typed, let person = person ?? (found.indices.contains(index) ? found[index] : nil) else { return }
		close()
		type(NSRange(location: typed.start, length: (typed.query as NSString).length + 1), "@\(person.handle) ")
	}
}
