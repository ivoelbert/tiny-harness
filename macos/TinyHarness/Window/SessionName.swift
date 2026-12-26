import SwiftUI

// Runs of the same schedule share a title. Find gives each its start time beside its project.
struct SessionName: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow
	var showProject = false

	var body: some View {
		VStack(alignment: .leading, spacing: 1) {
			Text(Words.title(row.title)).lineLimit(1)
			if showProject {
				let detail = [row.scheduleId == nil ? nil : Times.when(row.createdAt), app.projectName(row.projectId), row.owner?.name].compactMap { $0 }
				if !detail.isEmpty {
					Text(detail.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary).lineLimit(1)
				}
			}
		}
	}
}

// What started a session when the person did not: a calendar for a schedule, and Slack's own mark. It is grey, since
// where a session came from asks nothing of anyone.
struct OriginMark: View {
	let row: SessionRow

	var body: some View {
		switch row.origin {
		case .schedule: Image(systemName: "calendar").font(.caption).foregroundStyle(.secondary).frame(width: 14).accessibilityLabel("Scheduled run")
		case .slack: Image("slack").renderingMode(.template).resizable().scaledToFit().frame(width: 11, height: 11).frame(width: 14).foregroundStyle(.secondary).accessibilityLabel("Slack")
		case nil: EmptyView()
		}
	}
}

// Whose session or schedule it is, when a coworker shared it: their initial in a grey circle. The person's own have no
// mark, and a thread is under the session that has one.
struct PersonMark: View {
	let person: Person?
	var size: CGFloat = 14
	// Blue is the person reading. Everyone else is grey.
	var mine = false

	var body: some View {
		if let person {
			Text(person.name.prefix(1).uppercased())
				.font(.system(size: size * 0.6, weight: .semibold)).foregroundStyle(mine ? AnyShapeStyle(.white) : AnyShapeStyle(.secondary))
				.frame(width: size, height: size)
				.background(mine ? AnyShapeStyle(Th.blue) : AnyShapeStyle(.quaternary), in: Circle())
				.help(person.name)
				.accessibilityLabel("\(person.name)’s")
		}
	}
}

// The start of a session's row: the running shape while it is at work. The place is kept when it is not, so the name
// stays where it is as work comes and goes.
struct WorkMark: View {
	let busy: Bool

	var body: some View {
		Color.clear.frame(width: 10, height: 10)
			.overlay { if busy { Morph(size: 10).accessibilityLabel("Working").accessibilityHidden(false) } }
	}
}

// The end of a session's row in the list: when a run started, whether the session holds a draft, its origin, and whose
// it is.
struct SessionState: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow
	let busy: Bool

	var body: some View {
		if row.scheduleId != nil { Text(Times.brief(row.createdAt)).font(.caption).monospacedDigit().foregroundStyle(.secondary).fixedSize() }
		if !busy, app.hasDraft(row.id) {
			Text("Draft").font(.caption).foregroundStyle(.secondary)
		}
		OriginMark(row: row)
		if row.parentId == nil { PersonMark(person: row.owner) }
	}
}

extension SessionRow {
	// Its whole name, whose it is, where it came from, and when it goes by itself.
	@MainActor var help: String {
		let goes = deleteAt != nil ? nil : run ? "Deleted after 20 newer runs" : ephemeralUntil.map { "Expires \(Times.when($0)) without further activity" }
		let from = origin.map { $0 == .slack ? "Slack" : "Scheduled run, \(Times.when(createdAt))" }
		let detail = [owner.map { "\($0.name)’s session" }, from, owner == nil ? goes : nil].compactMap { $0 }.joined(separator: " · ")
		return detail.isEmpty ? Words.title(title) : "\(Words.title(title))\n\(detail)"
	}
}
