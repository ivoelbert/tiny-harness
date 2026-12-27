// An artifact as a picture: the card in the conversation that published it, and the picture the place shows too.
import SwiftUI

// It shows the version that was published there, and opens the latest.
struct ArtifactCard: View {
	@Environment(AppModel.self) private var app
	let info: ArtifactInfo

	var body: some View {
		Button { app.showArtifact(info.id) } label: {
			VStack(alignment: .leading, spacing: 8) {
				ArtifactPicture(info: info)
				VStack(alignment: .leading, spacing: 1) {
					Text(info.title).font(.ui(13.5, .medium)).lineLimit(1)
					Text(info.version > 1 ? "Version \(info.version)" : "Artifact").font(.ui(11.5)).foregroundStyle(Th.ink3)
				}
				.padding(.horizontal, 2)
			}
		}
		.buttonStyle(ImagePreviewStyle())
		.frame(maxWidth: 400, alignment: .leading)
		.accessibilityLabel("Open artifact \(info.title)")
		.accessibilityIdentifier("artifact-card-\(info.id)")
	}
}

// The frame has its size before the picture is here, and keeps it when there is none, so nothing around it moves.
struct ArtifactPicture: View {
	@Environment(AppModel.self) private var app
	let info: ArtifactInfo
	@State private var loaded: CGImage?
	@State private var failed = false

	var body: some View {
		let image = app.artifacts.cached(info) ?? loaded
		Th.codeBg.aspectRatio(1.6, contentMode: .fit)
			.overlay(alignment: .top) {
				if let image {
					Image(decorative: image, scale: 1).resizable().interpolation(.high).aspectRatio(contentMode: .fill).transition(.opacity)
				}
			}
			.overlay { if image == nil, failed { Icon(name: "artifact", size: 24).foregroundStyle(Th.ink3) } }
			.framed(corner: Th.card)
			.task(id: info) {
				guard app.artifacts.cached(info) == nil else { return }
				let picture = await app.artifacts.picture(info)
				guard !Task.isCancelled else { return }
				withAnimation(Th.ease(0.25)) {
					if picture != nil { loaded = picture }
					failed = picture == nil
				}
			}
	}
}
