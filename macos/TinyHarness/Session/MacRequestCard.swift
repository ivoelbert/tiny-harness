import SwiftUI

struct MacRequestCard: View {
	let info: MacRequest
	let session: SessionModel

	var body: some View {
		VStack(alignment: .leading, spacing: 12) {
			VStack(alignment: .leading, spacing: 4) {
				Text("Mac access requested").font(.ui(12.5, .semibold)).foregroundStyle(Th.ink2)
				Text(verbatim: info.projectName).font(.ui(15, .semibold))
				Text(Project.macDisclosure).font(.text(Th.text)).lineSpacing(4).foregroundStyle(Th.ink2)
			}
			.fixedSize(horizontal: false, vertical: true)
			.frame(maxWidth: .infinity, alignment: .leading)
			foot.font(.ui(12.5)).foregroundStyle(Th.ink3).frame(minHeight: Th.row)
		}
		.padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 12)
		.card()
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("mac-request-\(info.request)")
	}

	@ViewBuilder private var foot: some View {
		switch session.macStatus(for: info) {
		case .dismissed: Text("Dismissed")
		case .unavailable: Text(session.host.map { "\($0.name) can answer this" } ?? "Mac access unavailable")
		case .needsAdmin: Text("A project admin can allow a Mac")
		case .previouslyEnabled: Text("Mac access was enabled")
		case .stale: Text("No longer waiting")
		case .enabled:
			HStack(spacing: 8) {
				Circle().fill(Th.blueMark).frame(width: 7, height: 7)
				Text("Mac access enabled").font(.ui(12.5, .medium)).foregroundStyle(Th.blueMark).fixedSize()
			}
		case .waiting:
			HStack(spacing: 8) {
				Button("Enable and continue") { Task { await session.answer(info, action: .enable) } }
					.buttonStyle(.paper(.act, height: Th.row))
				Button("Dismiss") { Task { await session.answer(info, action: .dismiss) } }
					.buttonStyle(.paper(.quiet, height: Th.row))
			}
			.disabled(info.busy)
		}
	}
}
