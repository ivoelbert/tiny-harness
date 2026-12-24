import AVKit
import SwiftUI
import UniformTypeIdentifiers

struct ExportedFile: FileDocument {
	static var readableContentTypes: [UTType] { [.data] }
	let data: Data
	init(_ data: Data) { self.data = data }
	init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
	func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

// Only previews load while reading. The authenticated original is fetched for Save,
// the picture viewer or playback, so no session credential has to be passed to a player.
struct ReplyFileView: View {
	@Environment(AppModel.self) private var app
	let file: ReplyFile
	let session: String
	@Binding var preview: URL?
	@State private var image: NativeImage?
	@State private var player: AVPlayer?
	@State private var failed = false
	@State private var busy = false
	@State private var exporting = false
	@State private var document: ExportedFile?
	@State private var original: URL?
	@State private var chart: ChartPage?

	private var path: String { "/sessions/\(session)/files/\(file.id ?? "")" }

	var body: some View {
		VStack(alignment: .leading, spacing: 6) {
			if let error = file.error {
				Text("\(file.label) · \(error)").font(.ui(13)).foregroundStyle(Th.ink2)
			} else if file.image || file.video {
				media
					.frame(maxWidth: .infinity, maxHeight: 360)
					.background(Th.codeBg).framed(corner: Th.card)
				HStack(alignment: .firstTextBaseline, spacing: 8) {
					Text(file.label).font(.text(Th.text)).fixedSize(horizontal: false, vertical: true)
					if file.video, let seconds = file.duration, seconds > 0 {
						Text(String(format: "%d:%02d", seconds / 60, seconds % 60)).font(.ui(12)).foregroundStyle(Th.ink2)
					}
					Spacer(minLength: 0)
					if file.chart == true { Button("Explore") { open(save: false) }.buttonStyle(.paperLink) }
					save("Save")
				}
			} else {
				save(file.label)
			}
		}
		.disabled(busy)
		.task(id: file.id) { await loadPreview() }
		.onDisappear { player?.pause() }
		.sheet(item: $chart) { page in SheetStack { ChartSheet(page: page) } }
		.fileExporter(isPresented: $exporting, document: document, contentType: .data, defaultFilename: file.name) { result in
			document = nil
			if case .failure(let error) = result { app.report(error) }
		}
	}

	private func save(_ title: String) -> some View {
		Button(title) { open(save: true) }.buttonStyle(.paperLink)
	}

	@ViewBuilder private var media: some View {
		if let player {
			ReplyPlayer(player: player).aspectRatio(ratio, contentMode: .fit)
		} else {
			Button {
				if failed { Task { await loadPreview() } } else { open(save: false) }
			} label: {
				Th.codeBg.aspectRatio(ratio, contentMode: .fit)
					.overlay {
						if let image { Image(native: image).resizable().scaledToFit() }
						if busy { ProgressView() }
						else if failed { Text("Retry").font(.ui(13)) }
						else if file.video {
							Image(systemName: "play.circle.fill").font(.largeTitle).foregroundStyle(Th.white, Th.black)
						}
					}
			}
			.buttonStyle(ImagePreviewStyle())
			.accessibilityLabel(failed ? "Retry" : (file.video ? "Play " : "Open ") + file.label)
		}
	}

	private var ratio: CGFloat {
		if let w = file.width, let h = file.height, w > 0, h > 0 { return CGFloat(w) / CGFloat(h) }
		if let image, image.size.height > 0 { return image.size.width / image.size.height }
		return 16.0 / 9.0
	}

	private func loadPreview() async {
		guard file.id != nil, image == nil, file.image || file.preview == true else { return }
		failed = false
		do {
			let data = try await app.api.call("GET", path + "?preview")
			image = NativeImage(data: data)
			failed = image == nil
		} catch { failed = !Task.isCancelled }
	}

	private func open(save: Bool) {
		guard !busy, let name = file.name, let id = file.id, UUID(uuidString: id) != nil else { return }
		busy = true
		Task {
			defer { busy = false }
			do {
				if file.chart == true, !save {
					chart = ChartPage(html: String(decoding: try await app.api.call("GET", path + "?chart"), as: UTF8.self))
					return
				}
				if let original, !save { preview = original; return }
				let bytes = try await app.api.call("GET", path)
				if save {
					document = ExportedFile(bytes)
					exporting = true
					return
				}
				let ext = (name as NSString).pathExtension
				let url = FileManager.default.temporaryDirectory.appendingPathComponent(id).appendingPathExtension(ext)
				try bytes.write(to: url, options: .atomic)
				if file.video {
					let asset = AVURLAsset(url: url)
					guard try await asset.load(.isPlayable) else {
						app.report("This video can’t play here. Save it to open in another player.")
						return
					}
					let next = AVPlayer(playerItem: AVPlayerItem(asset: asset))
					player = next
					next.play()
				} else {
					original = url
					preview = url
				}
			} catch { app.report(error) }
		}
	}
}

// SwiftUI's generic VideoPlayer can crash while constructing the underlying view on macOS 26.
// Host the platform player directly, including its transport and full-screen controls.
#if os(macOS)
private struct ReplyPlayer: NSViewRepresentable {
	let player: AVPlayer

	func makeNSView(context: Context) -> AVPlayerView {
		let view = AVPlayerView()
		view.showsFullScreenToggleButton = true
		view.player = player
		return view
	}

	func updateNSView(_ view: AVPlayerView, context: Context) {
		if view.player !== player { view.player = player }
	}
}
#else
private struct ReplyPlayer: UIViewControllerRepresentable {
	let player: AVPlayer

	func makeUIViewController(context: Context) -> AVPlayerViewController {
		let controller = AVPlayerViewController()
		controller.player = player
		return controller
	}

	func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {
		if controller.player !== player { controller.player = player }
	}
}
#endif
