// Who a message is for. A session belongs to the agent, so a message goes to Tiny unless it names someone in the
// project: “@Ana look at this” is for Ana alone, and “@Tiny fix it, @Ana review” is for both. Someone who was named
// answers the person who named them. The composer shows the choice before it sends, and the person can change it there.
// public/mentions.js is this file's twin; change them together.
import Foundation
import Observation

// Someone a message can name. A handle is what follows the @: the first name, or the whole name when two people share
// the first.
struct Addressee: Identifiable, Hashable {
	let id: String
	let name: String
	let handle: String
	static let tiny = Addressee(id: "", name: "Tiny", handle: "Tiny")
}

// `audience` is who a message could go to besides Tiny. Without anyone there is nothing to choose.
struct Route: Equatable {
	enum Choice: CaseIterable { case people, tiny, both }
	var audience: [Addressee]
	var choice: Choice
	var to: [Addressee] { choice == .tiny ? [] : audience }
	var tiny: Bool { choice != .people }
}

enum Mentions {
	// Everyone in a project but the person reading.
	static func people(in project: Project?, me: String?) -> [Addressee] {
		let people = ([project?.owner].compactMap { $0 } + (project?.members ?? [])).filter { $0.id != me }
		func name(_ person: Person) -> String { person.name.trimmingCharacters(in: .whitespacesAndNewlines) }
		func first(_ person: Person) -> String { name(person).split(whereSeparator: \.isWhitespace).first.map(String.init) ?? "" }
		return people.map { person in
			let mine = first(person).lowercased()
			let taken = mine == "tiny" || people.contains { $0.id != person.id && first($0).lowercased() == mine }
			return Addressee(id: person.id, name: person.name, handle: taken ? name(person) : first(person))
		}
	}

	private static let code = try! NSRegularExpression(pattern: #"```[\s\S]*?(?:```|\z)|`[^`\n]*`"#)

	// The people a text names, and whether it names Tiny. An address, a package such as @ana/ui and code name nobody.
	static func named(in text: String, _ people: [Addressee]) -> (people: [Addressee], tiny: Bool) {
		guard text.contains("@") else { return ([], false) }
		var names = ["tiny": Addressee.tiny]
		for person in people {
			for name in [person.name.trimmingCharacters(in: .whitespacesAndNewlines), person.handle] where names[name.lowercased()] == nil { names[name.lowercased()] = person }
		}
		let any = names.keys.sorted { $0.count > $1.count }.map(NSRegularExpression.escapedPattern).joined(separator: "|")
		guard let mark = try? NSRegularExpression(pattern: #"(?<![\p{L}\p{N}_@./-])@("# + any + #")(?![\p{L}\p{N}_/-]|\.[\p{L}\p{N}])"#, options: .caseInsensitive) else { return ([], false) }
		let words = code.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: " ")
		let found = Set(mark.matches(in: words, range: NSRange(words.startIndex..., in: words)).compactMap { match in
			Range(match.range(at: 1), in: words).flatMap { names[words[$0].lowercased()] }
		})
		return (people.filter(found.contains), found.contains(.tiny))
	}

	// Who wrote the last thing someone said here, and the people it went to.
	struct Said: Equatable { var from: String?; var to: [String] }

	// Who the person would answer: whoever named them there, and the others it went to.
	static func answering(_ said: Said?, me: String?, _ people: [Addressee]) -> [Addressee] {
		guard let said, let me, said.from != me, said.to.contains(me) else { return [] }
		return people.filter { $0.id == said.from || said.to.contains($0.id) }
	}

	// Where a message goes. `chosen` is what the person picked, if they did.
	static func route(_ text: String, _ people: [Addressee], replyTo: [Addressee] = [], chosen: Route.Choice? = nil) -> Route {
		let named = named(in: text, people)
		let audience = named.people.isEmpty ? replyTo : named.people
		let usual: Route.Choice = named.people.isEmpty ? (named.tiny || replyTo.isEmpty ? .tiny : .people) : named.tiny ? .both : .people
		return Route(audience: audience, choice: audience.isEmpty ? .tiny : chosen ?? usual)
	}

	private static let typed = try! NSRegularExpression(pattern: #"(?:^|[^\p{L}\p{N}_@./`-])@([\p{L}\p{N}_'’-]*(?: [\p{L}\p{N}_'’-]+)?)\z"#)

	// The @ being typed before the caret: where it starts and what follows it, which can hold one space for a last name.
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
