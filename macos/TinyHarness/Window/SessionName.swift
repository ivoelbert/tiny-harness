import SwiftUI

// Runs of the same schedule share a title. Give each its start time in the list and in Find.
struct SessionName: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow
	var showProject = false

	var body: some View {
		VStack(alignment: .leading, spacing: 1) {
			Text(Words.title(row.title)).lineLimit(1)
			if row.run || showProject {
				let detail = [row.run ? Times.when(row.createdAt) : nil, app.projectName(row.projectId)].compactMap { $0 }
				if !detail.isEmpty {
					Text(detail.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary).lineLimit(1)
				}
			}
		}
	}
}
