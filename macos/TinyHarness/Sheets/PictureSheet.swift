// A picture opened from the conversation. On the Mac it is a sheet as large as the window allows, because Quick Look
// there is a window of its own that leaves the app. On the iPhone, Quick Look already opens inside the app.
import SwiftUI

#if os(macOS)
import AppKit

extension View {
	func pictureViewer(_ picture: Binding<URL?>) -> some View {
		sheet(isPresented: Binding { picture.wrappedValue != nil } set: { if !$0 { picture.wrappedValue = nil } }) {
			if let url = picture.wrappedValue { PictureSheet(url: url) }
		}
	}
}

private struct PictureSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let url: URL
	private let image: NSImage?
	private let scale: PictureScale
	private let frame: CGSize
	@State private var zoomed = false
	@State private var document: ExportedFile?

	init(url: URL) {
		self.url = url
		let image = Self.read(url)
		self.image = image
		let window = NSApp.windows.first { $0.identifier?.rawValue == "main" }?.frame.size ?? CGSize(width: 1000, height: 700)
		// Room for the window's edge around the sheet and for the sheet's buttons.
		let room = CGSize(width: window.width - 80, height: window.height - 160)
		let size = image?.size ?? CGSize(width: 480, height: 240)
		scale = PictureScale(size, in: room)
		// A narrow picture still leaves the buttons their width.
		frame = CGSize(width: max(360, size.width * scale.fit), height: max(200, size.height * scale.fit))
	}

	// A picture's points are its pixels, whatever density its file claims.
	private static func read(_ url: URL) -> NSImage? {
		guard let image = NSImage(contentsOf: url), image.size.width > 0, image.size.height > 0 else { return nil }
		let pixels = image.representations.map { max($0.pixelsWide, $0.pixelsHigh) }.max() ?? 0
		if pixels > 0 {
			let density = CGFloat(pixels) / max(image.size.width, image.size.height)
			image.size = CGSize(width: image.size.width * density, height: image.size.height * density)
		}
		return image
	}

	var body: some View {
		Group {
			if let image {
				PictureCanvas(image: image, scale: scale, zoomed: $zoomed) { dismiss() }
			} else {
				Text("This picture can’t be shown here. Save it to open it in another app.").foregroundStyle(.secondary)
			}
		}
		.frame(width: frame.width, height: frame.height)
		.toolbar {
			ToolbarItem(placement: .sheetAside) { Button("Save…") { save() } }
			if image != nil {
				ToolbarItem(placement: .cancellationAction) {
					Button { zoomed.toggle() } label: {
						// The button keeps the width of its longer name, so the bar stays still.
						Text("Zoom Out").hidden().overlay { Text(zoomed ? "Zoom Out" : "Zoom In") }
					}
					.keyboardShortcut(zoomed ? "-" : "+")
					.accessibilityLabel(zoomed ? "Zoom Out" : "Zoom In")
				}
			}
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
		.background { Button("Close") { dismiss() }.keyboardShortcut(.cancelAction).hidden().accessibilityHidden(true) }
		.fileExporter(isPresented: Binding { document != nil } set: { if !$0 { document = nil } }, document: document, contentType: .data, defaultFilename: url.lastPathComponent) { result in
			if case .failure(let error) = result { app.report(error) }
		}
	}

	private func save() {
		do { document = ExportedFile(try Data(contentsOf: url)) } catch { app.report(error) }
	}
}

// AppKit's scroll view brings the pinch and the trackpad's smart zoom.
private struct PictureCanvas: NSViewRepresentable {
	let image: NSImage
	let scale: PictureScale
	@Binding var zoomed: Bool
	let close: () -> Void

	func makeNSView(context: Context) -> PictureScroll {
		let view = PictureScroll(image, scale)
		view.zoomChanged = { zoomed = $0 }
		view.close = close
		return view
	}

	func updateNSView(_ view: PictureScroll, context: Context) {
		view.zoomChanged = { zoomed = $0 }
		view.close = close
		view.zoom(zoomed)
	}
}

private final class PictureScroll: NSScrollView {
	var zoomChanged: (Bool) -> Void = { _ in }
	var close: () -> Void = {}
	private let scale: PictureScale
	private var zoomed = false
	private var watch: Any?

	init(_ image: NSImage, _ scale: PictureScale) {
		self.scale = scale
		super.init(frame: .zero)
		let clip = CenteredClip()
		clip.drawsBackground = false
		contentView = clip
		drawsBackground = false
		hasVerticalScroller = true
		hasHorizontalScroller = true
		autohidesScrollers = true
		scrollerStyle = .overlay
		allowsMagnification = true
		// The largest first: AppKit throws when the least is over it, as a tiny picture's is over the default.
		maxMagnification = max(4, scale.close * 2)
		minMagnification = scale.fit
		let picture = PictureView(frame: NSRect(origin: .zero, size: image.size))
		picture.image = image
		picture.imageScaling = .scaleAxesIndependently
		picture.animates = true
		picture.clicked = { [weak self] in self?.toggle(at: $0) }
		picture.setAccessibilityLabel("Picture")
		documentView = picture
		magnification = scale.fit
		NotificationCenter.default.addObserver(self, selector: #selector(pinched), name: NSScrollView.didEndLiveMagnifyNotification, object: self)
	}

	required init?(coder: NSCoder) { fatalError("PictureScroll is made in code") }

	// Moves what is on show by a distance on the screen.
	func pan(_ across: CGFloat, _ down: CGFloat) {
		let shown = contentView.bounds
		let moved = shown.offsetBy(dx: across / magnification, dy: down / magnification)
		contentView.scroll(to: contentView.constrainBoundsRect(moved).origin)
		reflectScrolledClipView(contentView)
	}

	// The sheet's buttons keep the keyboard, so the arrow keys that move the picture are taken before any view has them.
	// A click on the window behind the sheet closes the picture, as it does on the page.
	override func viewWillMove(toWindow window: NSWindow?) {
		super.viewWillMove(toWindow: window)
		if let watch { NSEvent.removeMonitor(watch) }
		watch = window == nil ? nil : NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .keyDown]) { [weak self] event in
			self?.answer(event) == true ? nil : event
		}
	}

	// Whether the event was dealt with here.
	private func answer(_ event: NSEvent) -> Bool {
		// While the sheet to save in is open, everything is that sheet's.
		guard let sheet = window, sheet.attachedSheet == nil else { return false }
		if event.type == .leftMouseDown {
			guard let parent = sheet.sheetParent, event.window === parent, parent.contentLayoutRect.contains(event.locationInWindow) else { return false }
			close()
			return true
		}
		guard event.window === sheet, event.modifierFlags.isDisjoint(with: [.command, .option, .control]) else { return false }
		switch event.keyCode {
		case 123: pan(-60, 0)
		case 124: pan(60, 0)
		case 125: pan(0, -60)
		case 126: pan(0, 60)
		default: return false
		}
		return true
	}

	func zoom(_ closer: Bool, at point: NSPoint? = nil) {
		guard zoomed != closer else { return }
		zoomed = closer
		let target = closer ? scale.close : scale.fit
		let shown = contentView.bounds
		let center = point ?? NSPoint(x: shown.midX, y: shown.midY)
		if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
			setMagnification(target, centeredAt: center)
		} else {
			NSAnimationContext.runAnimationGroup {
				$0.duration = 0.2
				$0.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0, 0, 1)
				animator().setMagnification(target, centeredAt: center)
			}
		}
	}

	private func toggle(at point: NSPoint) {
		zoom(!zoomed, at: point)
		zoomChanged(zoomed)
	}

	@objc private func pinched() {
		zoomed = magnification > scale.fit * 1.01
		zoomChanged(zoomed)
	}
}

// A picture smaller than its view stands in the middle of it.
private final class CenteredClip: NSClipView {
	override func constrainBoundsRect(_ proposed: NSRect) -> NSRect {
		var bounds = super.constrainBoundsRect(proposed)
		guard let picture = documentView?.frame else { return bounds }
		if bounds.width > picture.width { bounds.origin.x = picture.midX - bounds.width / 2 }
		if bounds.height > picture.height { bounds.origin.y = picture.midY - bounds.height / 2 }
		return bounds
	}
}

// A click zooms, and a drag moves the picture under the pointer.
private final class PictureView: NSImageView {
	var clicked: (NSPoint) -> Void = { _ in }
	private var pressed = NSPoint.zero
	private var held = NSPoint.zero
	private var dragged = false

	override func draw(_ dirty: NSRect) {
		// A picture of a few pixels keeps its sharp edges, as in the conversation.
		if let size = image?.size, max(size.width, size.height) < 48 { NSGraphicsContext.current?.imageInterpolation = .none }
		super.draw(dirty)
	}

	override func mouseDown(with event: NSEvent) {
		pressed = event.locationInWindow
		held = pressed
		dragged = false
	}

	override func mouseDragged(with event: NSEvent) {
		guard let scroll = enclosingScrollView as? PictureScroll else { return }
		let now = event.locationInWindow
		// A hand that trembles in a click is not a drag.
		if !dragged && hypot(now.x - pressed.x, now.y - pressed.y) < 3 { return }
		dragged = true
		scroll.pan(held.x - now.x, held.y - now.y)
		held = now
	}

	override func mouseUp(with event: NSEvent) {
		if !dragged { clicked(convert(event.locationInWindow, from: nil)) }
	}
}
#else
import QuickLook

extension View {
	func pictureViewer(_ picture: Binding<URL?>) -> some View { quickLookPreview(picture) }
}
#endif
