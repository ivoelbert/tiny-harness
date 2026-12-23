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
				let detail = [row.scheduleId == nil ? nil : Times.when(row.createdAt), app.projectName(row.projectId)].compactMap { $0 }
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

// The end of a session's row in the list: when a run started, whether the session is at work or holds a draft, and its
// origin. The origin comes last, so it stays in its column while the running shape comes and goes.
struct SessionState: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow
	let busy: Bool

	var body: some View {
		if row.scheduleId != nil { Text(Times.brief(row.createdAt)).font(.caption).monospacedDigit().foregroundStyle(.secondary).fixedSize() }
		if busy {
			Morph(size: 10).accessibilityLabel("Working").accessibilityHidden(false)
		} else if app.hasDraft(row.id) {
			Text("Draft").font(.caption).foregroundStyle(.secondary)
		}
		OriginMark(row: row)
	}
}

extension SessionRow {
	// Its whole name, where it came from, and when it goes by itself.
	@MainActor var help: String {
		let goes = deleteAt != nil ? nil : run ? "Deleted after 20 newer runs" : ephemeralUntil.map { "Expires \(Times.when($0)) without further activity" }
		let from = origin.map { $0 == .slack ? "Slack" : "Scheduled run, \(Times.when(createdAt))" }
		let detail = [from, goes].compactMap { $0 }.joined(separator: " · ")
		return detail.isEmpty ? Words.title(title) : "\(Words.title(title))\n\(detail)"
	}
}
