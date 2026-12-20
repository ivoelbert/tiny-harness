import SwiftUI

struct MacRequestCard: View {
	let info: MacRequest
	let session: SessionModel

	var body: some View {
		VStack(alignment: .leading, spacing: 12) {
			VStack(alignment: .leading, spacing: 4) {
				Text("Mac access requested").font(.jost(13.5, 600)).foregroundStyle(Th.ink2)
				Text(verbatim: info.projectName).font(.geist(16, 600))
				Text(Project.macDisclosure).font(.geist(Th.text)).lineSpacing(4).foregroundStyle(Th.ink2)
			}
			.fixedSize(horizontal: false, vertical: true)
			.frame(maxWidth: .infinity, alignment: .leading)
			foot.font(.jost(13.5)).foregroundStyle(Th.ink3).frame(minHeight: Th.row)
		}
		.padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 12)
		.background(Th.surface).edge()
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("mac-request-\(info.request)")
	}

	@ViewBuilder private var foot: some View {
		switch session.macStatus(for: info) {
		case .dismissed: Text("Dismissed")
		case .unavailable: Text("Mac access unavailable")
		case .previouslyEnabled: Text("Mac access was enabled")
		case .stale: Text("No longer waiting")
		case .enabled:
			HStack(spacing: 8) {
				Circle().fill(Th.blueMark).frame(width: 7, height: 7)
				Text("Mac access enabled").font(.jost(13.5, 500)).foregroundStyle(Th.blueMark).fixedSize()
				Text("Ask the agent to continue.").foregroundStyle(Th.ink2)
			}
		case .waiting:
			HStack(spacing: 8) {
				Button("Enable Mac access") { Task { await session.answer(info, action: .enable) } }
					.buttonStyle(.paper(.act, height: Th.row))
				Button("Dismiss") { Task { await session.answer(info, action: .dismiss) } }
					.buttonStyle(.paper(.quiet, height: Th.row))
			}
			.disabled(info.busy)
		}
	}
}
