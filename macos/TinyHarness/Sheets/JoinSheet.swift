// An invitation to a project: who asks, what everyone in it shares, and the answer.
import SwiftUI

struct JoinSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let invitation: ProjectInvitation
	@State private var error: String?
	@State private var answering = false
	@State private var joining = false
	// The keyboard starts on Join, not on Decline, which comes first in the sheet's bar.
	@FocusState private var ready: Bool

	var body: some View {
		SheetPage(title: "Join \(invitation.project)?") {
			Section {
				LabeledContent("Invited by", value: invitation.by)
			} footer: {
				SheetNote(text: "Everyone in the project shares its repository, settings, secrets and Slack channels. Your plans, connections and sessions stay yours.")
			}
			if let error { Section { SheetError(text: error) } }
		}
		.toolbar {
			ToolbarItem(placement: .sheetAside) { Button("Decline", role: .destructive) { answer(join: false) }.disabled(answering) }
			ToolbarItem(placement: .cancellationAction) { Button("Not Now") { dismiss() } }
			ToolbarItem(placement: .confirmationAction) {
				Button { answer(join: true) } label: { BusyLabel(title: "Join", busy: joining) }.disabled(answering).focused($ready).accessibilityIdentifier("join")
			}
		}
		.onAppear { DispatchQueue.main.async { ready = true } }
	}

	private func answer(join: Bool) {
		answering = true
		joining = join
		error = nil
		Task {
			do {
				if join { try await app.join(invitation) } else { try await app.decline(invitation) }
				dismiss()
			} catch is SignedOut {} catch { self.error = error.localizedDescription }
			answering = false
			joining = false
		}
	}
}
