import SwiftUI

struct MacSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let session: SessionModel
	@State private var failed = false

	var body: some View {
		VStack {
			if session.mac == .ready {
				if failed {
					SheetError(text: "Couldn’t load the Mac desktop.")
					Button("Try Again") { failed = false }
				} else if let id = session.id, let viewer = MacViewer(api: app.api, session: id) {
					MacDesktop(viewer: viewer) { failed = true }
				} else {
					SheetError(text: "Couldn’t sign in to the Mac desktop.")
				}
			} else {
				SheetProgress(title: "Starting Mac…")
			}
		}
		.desktopFrame()
		.navigationTitle("Cloud Mac")
		.toolbar {
			ToolbarItem(placement: .sheetAside) {
				Button(role: .destructive) { Task { await session.stopMac() } } label: {
					BusyLabel(title: "Stop Mac…", busy: session.stoppingMac)
				}
				.disabled(session.mac == nil || session.stoppingMac)
			}
			ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
		}
		.onChange(of: session.ready && session.mac == nil, initial: true) { _, stopped in if stopped { dismiss() } }
		.onChange(of: session.id) { dismiss() }
	}
}
