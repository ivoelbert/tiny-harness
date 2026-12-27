// An artifact's new name, asked for from its menu.
import SwiftUI

struct RenameArtifactSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let id: String
	@State private var title = ""
	@FocusState private var naming: Bool

	private var ready: Bool { !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

	var body: some View {
		SheetPage(title: "Rename Artifact", width: 380) {
			Section { SheetField("Title", text: $title, focus: $naming).onSubmit(save).accessibilityIdentifier("artifact-title") }
		}
		.toolbar {
			ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
			ToolbarItem(placement: .confirmationAction) { Button("Rename", action: save).disabled(!ready) }
		}
		.onAppear {
			title = app.artifacts.known(id)?.title ?? ""
			DispatchQueue.main.async { naming = true }
		}
	}

	private func save() {
		guard ready else { return }
		dismiss()
		Task { await app.artifacts.rename(id, to: title) }
	}
}
