// How the sessions are listed: by project, each session with the threads its agent started under it, and what a
// search for a name finds. Every platform's list draws these, so the rules for what is left out live in one place.
import Foundation

// A session with the threads its agent started, in the order it started them, so a thread keeps its place.
struct Family: Identifiable {
	let session: SessionRow
	let threads: [SessionRow]
	var id: String { session.id }
	// Folded, a session speaks for its threads too, and first for what the person can read. Unfolded, every row speaks
	// for itself.
	func work(folded: Bool) -> SessionRow.Work? {
		guard folded else { return session.work }
		let all = ([session] + threads).compactMap(\.work)
		return all.contains(.unread) ? .unread : all.first
	}
}

struct SessionGroup: Identifiable {
	let project: Project?
	let families: [Family]
	// The sessions nobody wrote in for a week, with nothing new in them, which the list folds into one row.
	var older: [Family] = []
	var id: String { project?.id ?? "" }
	var isEmpty: Bool { families.isEmpty && older.isEmpty }

	// The few most worth a look: what works or waits to be read, then the newest. They stand in the order they started,
	// as everywhere, so none trades places with another.
	func glance(_ count: Int) -> [Family] {
		let all = families + older
		let picked = Set((all.filter { $0.work(folded: true) != nil } + all.filter { $0.work(folded: true) == nil }).prefix(count).map(\.id))
		return all.filter { picked.contains($0.id) }
	}
}

extension AppModel {
	// Keep directory order and file sessions by creation so activity never moves a row or its whole project.
	// A session of an archived project stays out unless it or a thread of it is on show.
	var listing: (groups: [SessionGroup], archived: [Family]) { listing(without: []) }

	// `without` leaves out rows that wait for the pointer to leave the Mac's list.
	func listing(without waiting: Set<String>) -> (groups: [SessionGroup], archived: [Family]) {
		var families: [String: [Family]] = [:]
		var older: [String: [Family]] = [:]
		var archived: [Family] = []
		for family in filed(sessions.filter { !waiting.contains($0.id) }) {
			let session = family.session
			if session.deleteAt != nil { archived.append(family); continue }
			let project = projects.first { $0.id == session.projectId }
			if project?.archived == true && session.id != shown && !family.threads.contains(where: { $0.id == shown }) { continue }
			if isQuiet(family) { older[project?.id ?? "", default: []].append(family) } else { families[project?.id ?? "", default: []].append(family) }
		}
		let groups = (projects + [nil]).compactMap { (project: Project?) -> SessionGroup? in
			let id = project?.id ?? ""
			guard families[id] != nil || older[id] != nil else { return nil }
			return SessionGroup(project: project, families: families[id] ?? [], older: older[id] ?? [])
		}
		return (groups, archived.sorted { $0.session.deleteAt! > $1.session.deleteAt! })
	}

	// One project's sessions as the list has them, or those without one. An archived project still shows its own on its
	// page.
	func group(of project: Project?) -> SessionGroup {
		let mine = filed(sessions.filter { row in projects.first { $0.id == row.projectId }?.id == project?.id }).filter { $0.session.deleteAt == nil }
		return SessionGroup(project: project, families: mine.filter { !isQuiet($0) }, older: mine.filter(isQuiet))
	}

	// Where to go once the open session is archived: a thread's session, or the session next in its project's list, the
	// one below before the one above. Older comes last, because it is folded away. Without an id it is the project's page.
	func next(to row: SessionRow) -> (id: String?, projectId: String?) {
		if let parent = row.parentId, sessions.contains(where: { $0.id == parent }) { return (parent, nil) }
		let project = projects.first { $0.id == row.projectId }
		let group = group(of: project)
		let recent = group.families.map(\.id), older = group.older.map(\.id)
		let (own, other) = recent.contains(row.id) ? (recent, older.first) : (older, recent.last)
		let at = own.firstIndex(of: row.id)
		return (at.flatMap { own[($0 + 1)...].first ?? own[..<$0].last } ?? other, project?.id)
	}

	// Sessions with their threads under them, the newest first.
	private func filed(_ sessions: [SessionRow]) -> [Family] {
		let listed = Set(self.sessions.map(\.id))
		var threads: [String: [SessionRow]] = [:]
		var roots: [SessionRow] = []
		for session in sessions {
			// A thread with its own deadline stands alone even if its session is also archived.
			if session.deleteAt == nil, let parent = session.parentId, listed.contains(parent) {
				threads[parent, default: []].append(session)
			} else { roots.append(session) }
		}
		roots.sort { $0.createdAt == $1.createdAt ? $0.id < $1.id : $0.createdAt > $1.createdAt }
		return roots.map { session in
			Family(session: session, threads: (threads[session.id] ?? []).sorted { $0.createdAt == $1.createdAt ? $0.id < $1.id : $0.createdAt < $1.createdAt })
		}
	}

	// Nobody wrote in it for a week and nothing in it is new. Opening a row never files it anew, so it stays under the
	// pointer that chose it.
	private func isQuiet(_ family: Family) -> Bool {
		let week = Date().timeIntervalSince1970 * 1000 - 7 * 86_400_000
		return ([family.session] + family.threads).allSatisfy { $0.work == nil && $0.updatedAt < week && !justRead.contains($0.id) }
	}

	// Whether a project's older sessions show. The one that is open always does.
	func showsOlder(_ group: SessionGroup) -> Bool {
		openOlder.contains(group.id) || group.older.contains { family in family.id == shown || family.threads.contains { $0.id == shown } }
	}

	// The unread rows out of sight on either side of the ones on screen, the nearest first. Rows keep their places, so
	// the list says how many there are at the edge they lie beyond.
	func unread(beyond visible: Set<String>, in groups: [SessionGroup]) -> (above: [String], below: [String]) {
		var rows: [(id: String, unread: Bool)] = []
		for family in groups.flatMap({ $0.families + (showsOlder($0) ? $0.older : []) }) {
			let folded = isFolded(family)
			rows.append((family.id, family.work(folded: !family.threads.isEmpty && folded) == .unread))
			if !folded { rows += family.threads.map { ($0.id, $0.work == .unread) } }
		}
		guard let first = rows.firstIndex(where: { visible.contains($0.id) }), let last = rows.lastIndex(where: { visible.contains($0.id) }) else { return ([], []) }
		return (rows[..<first].filter(\.unread).map(\.id).reversed(), rows[(last + 1)...].filter(\.unread).map(\.id))
	}

	// Whether a session's threads are folded away. The thread on show always shows.
	func isFolded(_ family: Family) -> Bool {
		folded.contains(family.id) && !family.threads.contains { $0.id == shown }
	}

	// Projects and sessions whose name holds the words typed. A session is also found by its project's name, and a
	// coworker's by theirs.
	func find(_ query: String) -> (projects: [Project], sessions: [SessionRow]) {
		let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
		guard !needle.isEmpty else { return ([], []) }
		let found = { (text: String) in text.lowercased().contains(needle) }
		let archived = Set(sessions.filter { $0.deleteAt != nil }.map(\.id))
		return (
			projects.filter { found($0.name) },
			sessions.filter { row in
				row.deleteAt == nil && !archived.contains(row.parentId ?? row.id) && found("\(projectName(row.projectId) ?? "") \(row.owner?.name ?? "") \(Words.title(row.title))")
			}
		)
	}

	// The project a new session would start in, from where the window is. An archived one takes none.
	var projectHere: String? {
		guard place == .session, let id = current.projectId, projects.contains(where: { $0.id == id && !$0.archived }) else { return nil }
		return id
	}

	// The project whose page the window shows: a new session in it, until its first message is on its way.
	var projectShown: Project? { place == .session && current.id == nil && current.welcoming ? project : nil }

	// Whether the window shows a session that can still start in another project.
	var choosesProject: Bool { place == .session && current.id == nil && !current.sending && projectShown?.archived != true }
}
