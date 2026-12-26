// A tool the agent asks to install in every new session of the project (Core/Tools.swift). The script runs as it stands,
// so the card shows all of it.
import SwiftUI

struct ToolCard: View {
	let info: ToolProposal
	let session: SessionModel

	var body: some View {
		VStack(alignment: .leading, spacing: 12) {
			VStack(alignment: .leading, spacing: 4) {
				Text(info.replaces == nil ? "Tool proposed" : "Tool update proposed").font(.ui(12.5, .semibold)).foregroundStyle(Th.ink2)
				Text(verbatim: info.label).font(.ui(15, .semibold))
				Text(verbatim: "\(info.replaces.map { "Replaces \($0) in" } ?? "Installed in") every new session in \(info.projectName). It worked on a clean machine.")
					.font(.text(Th.text)).lineSpacing(4).foregroundStyle(Th.ink2)
			}
			.fixedSize(horizontal: false, vertical: true)
			VStack(alignment: .leading, spacing: 8) {
				ScrollView {
					ProseText(text: Prose.code(info.script, lang: "sh"))
						.frame(maxWidth: .infinity, alignment: .leading)
						.padding(.horizontal, 12).padding(.vertical, 10)
				}
				.scrollBounceBehavior(.basedOnSize)
				.frame(maxHeight: 220)
				.fixedSize(horizontal: false, vertical: true)
				.background(Th.codeBg)
				.framed()
				Text("Checked with \(Text(verbatim: info.check).font(.mono(Th.code)))")
					.font(.ui(12.5)).foregroundStyle(Th.ink3).fixedSize(horizontal: false, vertical: true)
			}
			foot.font(.ui(12.5)).foregroundStyle(Th.ink3).fixedSize(horizontal: false, vertical: true).frame(minHeight: Th.row)
		}
		.frame(maxWidth: .infinity, alignment: .leading)
		.padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 12)
		.card()
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("tool-\(info.request)")
	}

	@ViewBuilder private var foot: some View {
		switch session.toolStatus(for: info) {
		case .dismissed: Text("Dismissed")
		case .replaced: Text("Replaced by a newer proposal")
		case .theirs(let name): Text("\(name) can answer this")
		case .needsAdmin: Text("A project admin can add this")
		case .unavailable(let why): Text(why)
		case .added:
			HStack(spacing: 8) {
				Circle().fill(Th.blueMark).frame(width: 7, height: 7)
				Text(verbatim: "\(info.replaces == nil ? "Added to" : "Updated in") \(info.projectName)").font(.ui(12.5, .medium)).foregroundStyle(Th.blueMark)
			}
		case .waiting:
			HStack(spacing: 8) {
				Button(info.replaces == nil ? "Add to project" : "Update project") { Task { await session.answer(info, .add) } }
					.buttonStyle(.paper(.act, height: Th.row))
				Button("Dismiss") { Task { await session.answer(info, .dismiss) } }
					.buttonStyle(.paper(.quiet, height: Th.row))
			}
			.disabled(info.busy)
		}
	}
}
