// How the sessions are listed: by project, each session with the threads its agent started under it, and what a
// search for a name finds. Every platform's list draws these, so the rules for what is left out live in one place.
import Foundation

// A session with the threads its agent started, in the order it started them, so a thread keeps its place.
struct Family: Identifiable {
	let session: SessionRow
	let threads: [SessionRow]
	var id: String { session.id }
	// A session is at work while any thread of it is, so a folded session still says so.
	var busy: Bool { session.running || threads.contains { $0.running } }
}

struct SessionGroup: Identifiable {
	let project: Project?
	let families: [Family]
	var id: String { project?.id ?? "" }
}

extension AppModel {
	// Projects in the order of their newest session. A session of an archived project, and a schedule's run, stay
	// out of the list unless it, or a thread of it, is the session on show.
	var groups: [SessionGroup] {
		var order: [String] = []
		var families: [String: [Family]] = [:]
		let listed = Set(sessions.map(\.id))
		var threads: [String: [SessionRow]] = [:]
		for session in sessions { if let parent = session.parentId, listed.contains(parent) { threads[parent, default: []].append(session) } }
		for session in sessions {
			if let parent = session.parentId, listed.contains(parent) { continue }
			let under = (threads[session.id] ?? []).sorted { $0.createdAt < $1.createdAt }
			let project = projects.first { $0.id == session.projectId }
			if (project?.archived == true || session.run) && session.id != shown && !under.contains(where: { $0.id == shown }) { continue }
			let key = project?.id ?? ""
			if families[key] == nil { order.append(key) }
			families[key, default: []].append(Family(session: session, threads: under))
		}
		return order.map { key in SessionGroup(project: projects.first { $0.id == key }, families: families[key]!) }
	}

	// Whether a session's threads are folded away. The thread on show always shows.
	func isFolded(_ family: Family) -> Bool {
		folded.contains(family.id) && !family.threads.contains { $0.id == shown }
	}

	// Projects and sessions whose name holds the words typed. A session is also found by its project's name.
	func find(_ query: String) -> (projects: [Project], sessions: [SessionRow]) {
		let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
		guard !needle.isEmpty else { return ([], []) }
		let found = { (text: String) in text.lowercased().contains(needle) }
		return (
			projects.filter { found($0.name) },
			sessions.filter { row in !row.run && found("\(projectName(row.projectId) ?? "") \(Words.title(row.title))") }
		)
	}

	// The project a new session would start in, from where the window is.
	var projectHere: String? {
		if case .project(let id) = place { return projects.contains { $0.id == id && !$0.archived } ? id : nil }
		return place == .session ? current.projectId : nil
	}
}
