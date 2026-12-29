// A live preview: its card in the conversation, and the view of it beside the conversation or over it.
import SwiftUI

struct PreviewCard: View {
	let info: PreviewInfo
	let session: SessionModel

	var body: some View {
		let live = session.preview?.id == info.id
		HStack(spacing: 12) {
			Icon(name: info.icon, size: 20).foregroundStyle(live ? Th.ink : Th.ink3)
			VStack(alignment: .leading, spacing: 1) {
				Text(verbatim: info.name).font(.ui(13.5, .medium)).lineLimit(1)
				Text(live ? info.label : "\(info.label) · \(session.host.map { "Only \($0.name) can open it" } ?? "Ended")").font(.ui(11.5)).foregroundStyle(Th.ink3)
			}
			Spacer(minLength: 0)
			if live {
				Button(session.previewBeside != nil ? "Close" : "Open") { session.togglePreview() }
					.buttonStyle(.paper(.plain, height: Th.chip)).fixedSize()
					.accessibilityIdentifier("preview-open")
			}
		}
		.padding(.leading, 14).padding(.trailing, 10).padding(.vertical, 10)
		.frame(minHeight: 56)
		.card()
		.frame(maxWidth: 400, alignment: .leading)
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("preview-card-\(info.id)")
	}
}

struct PreviewView: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	@State private var failed = false

	var body: some View {
		VStack {
			if failed {
				SheetError(text: "Couldn’t load the preview.")
				Button("Try Again") { failed = false }
			} else if let id = session.id, let info = session.preview, let viewer = MacViewer(api: app.api, session: id, page: info.page, framesApp: info.kind == .web) {
				MacDesktop(viewer: viewer) { failed = true }
			} else {
				SheetError(text: "Couldn’t sign in to the preview.")
			}
		}
		.frame(maxWidth: .infinity, maxHeight: .infinity)
	}
}

// Over the conversation, on an iPhone. Swipes belong to the app in it, so only Close puts it away.
struct PreviewSheet: View {
	@Environment(\.dismiss) private var dismiss
	let session: SessionModel

	var body: some View {
		PreviewView(session: session)
			.ignoresSafeArea(edges: .bottom)
			.desktopFrame()
			.navigationTitle(session.preview?.name ?? "Preview")
			.toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
			.interactiveDismissDisabled()
			.onChange(of: session.id) { dismiss() }
	}
}
