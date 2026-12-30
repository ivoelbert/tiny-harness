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

// Their own sessions that the project can see end in people, and a coworker's in who that is. A thread is under the
// session that has the mark. A private session keeps no place for it, so its last mark ends the row.
struct AudienceMark: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow
	var size: CGFloat = 14

	var body: some View {
		if row.parentId == nil {
			if row.owner != nil {
				PersonMark(person: row.owner, size: size)
			} else if let project = app.projects.first(where: { $0.id == row.projectId }), project.takesShares, row.shared {
				Image(systemName: "person.2").font(.caption).foregroundStyle(.secondary).frame(width: size)
					.help("Shared with \(project.name)").accessibilityLabel("Shared with \(project.name)")
			}
		}
	}
}

struct MuteMark: View {
	let row: SessionRow

	var body: some View {
		if row.muted { Image(systemName: "bell.slash").font(.caption).foregroundStyle(.secondary).frame(width: 14).accessibilityLabel("Muted") }
	}
}

// What started a session when the person did not: a calendar for a schedule, a path for a workflow, and Slack's own mark. It is grey, since
// where a session came from asks nothing of anyone.
struct OriginMark: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow

	var body: some View {
		switch row.origin {
		case .schedule:
			let workflow = app.workflows.byId(row.scheduleId) != nil
			Image(systemName: workflow ? Workflows.symbol : "calendar").font(.caption).foregroundStyle(.secondary).frame(width: 14).accessibilityLabel(workflow ? "Workflow run" : "Scheduled run")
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
	// An outline is someone who was invited and has not joined.
	var invited = false

	var body: some View {
		if let person {
			Text(person.name.prefix(1).uppercased())
				.font(.system(size: size * 0.6, weight: .semibold)).foregroundStyle(mine ? AnyShapeStyle(.white) : AnyShapeStyle(.secondary))
				.frame(width: size, height: size)
				.background(mine ? AnyShapeStyle(Th.blue) : invited ? AnyShapeStyle(.clear) : AnyShapeStyle(.quaternary), in: Circle())
				.overlay { if invited { Circle().strokeBorder(.quaternary) } }
				.help(person.name)
				.accessibilityLabel("\(person.name)’s")
		}
	}
}

// The start of a session's row says one thing: a yellow triangle for work under way, a blue dot for an answer nobody
// read, or nothing. Its place is always kept, so the name stays where it is.
struct WorkMark: View {
	let work: SessionRow.Work?

	var body: some View {
		Color.clear.frame(width: 10, height: 10)
			.overlay {
				switch work {
				case .working: Tip(size: 11).accessibilityLabel("Working").accessibilityHidden(false)
				case .unread: Circle().fill(Th.blueMark).frame(width: 9, height: 9).accessibilityElement().accessibilityLabel("Unread")
				case nil: EmptyView()
				}
			}
	}
}

// The end of a session's row in the list: whether it is muted, when a run started, its origin, and who can see it.
struct SessionState: View {
	let row: SessionRow

	var body: some View {
		MuteMark(row: row)
		if row.scheduleId != nil { Text(Times.brief(row.createdAt)).font(.caption).monospacedDigit().foregroundStyle(.secondary).fixedSize() }
		OriginMark(row: row)
		AudienceMark(row: row)
	}
}

// What is unread beyond an edge of the list. It goes to the nearest.
struct UnreadJump: View {
	let count: Int
	let up: Bool
	let go: () -> Void

	var body: some View {
		Button(action: go) {
			HStack(spacing: 7) {
				Circle().fill(Th.blueMark).frame(width: 8, height: 8)
				Text("\(count) unread").monospacedDigit()
				Image(systemName: up ? "arrow.up" : "arrow.down").imageScale(.small).foregroundStyle(.secondary)
			}
		}
		.buttonStyle(.glass)
		.buttonBorderShape(.capsule)
		.padding(8)
		.accessibilityLabel("\(count) unread \(up ? "above" : "below")")
		.accessibilityIdentifier(up ? "unread-above" : "unread-below")
	}
}

// Which rows of the list a person can see. A row behind the bar over or under the list is out of sight.
struct Sight: Equatable {
	var bounds = CGRect.null
	var rows: Set<String> = []
}

// Says whether a row is seen. A list on a screen under another one lets go of its rows, and has them back unmoved.
struct InSight: ViewModifier {
	let id: String
	@Binding var sight: Sight
	@State private var seen = false

	func body(content: Content) -> some View {
		let bounds = sight.bounds
		content
			.onGeometryChange(for: Bool.self) { $0.size.height > 0 && bounds.contains(CGPoint(x: bounds.midX, y: $0.frame(in: .global).midY)) } action: {
				seen = $0
				note($0)
			}
			.onAppear { note(seen) }
			.onDisappear { note(false) }
	}

	private func note(_ seen: Bool) {
		if seen { sight.rows.insert(id) } else { sight.rows.remove(id) }
	}
}

// Lays the two jumps over the list, whose rows say with `InSight` when they are seen. Both apps' lists take it.
struct UnreadJumps: ViewModifier {
	@Environment(AppModel.self) private var app
	@Binding var sight: Sight

	func body(content: Content) -> some View {
		let (above, below) = app.unread(beyond: sight.rows, in: app.listing.groups)
		ScrollViewReader { list in
			content
				.onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { sight.bounds = $0 }
				.overlay(alignment: .top) { jump(above, up: true, list) }
				.overlay(alignment: .bottom) { jump(below, up: false, list) }
		}
	}

	@ViewBuilder private func jump(_ rows: [String], up: Bool, _ list: ScrollViewProxy) -> some View {
		if let nearest = rows.first {
			UnreadJump(count: rows.count, up: up) { withAnimation { list.scrollTo(nearest, anchor: .center) } }
				.transition(.opacity)
		}
	}
}

extension SessionRow {
	// Its whole name, whose it is, where it came from, and when it goes by itself.
	@MainActor var help: String {
		let goes = deleteAt != nil ? nil : run ? "Deleted after 20 newer runs" : ephemeralUntil.map { "Expires \(Times.when($0)) without further activity" }
		let from = origin.map { $0 == .slack ? "Slack" : "Run of \(Times.when(createdAt))" }
		let detail = [owner.map { "\($0.name)’s session" }, muted ? "Muted" : nil, from, owner == nil ? goes : nil].compactMap { $0 }.joined(separator: " · ")
		return detail.isEmpty ? Words.title(title) : "\(Words.title(title))\n\(detail)"
	}
}
