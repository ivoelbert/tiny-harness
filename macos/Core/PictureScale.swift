// How large the Mac's picture viewer draws a picture, as a share of its own pixels.
import CoreGraphics

struct PictureScale: Equatable {
	// The whole picture in the room there is. A small one is drawn larger, so opening it is always worth it.
	let fit: CGFloat
	// One step closer: the picture's own size, or twice what already fits when that is no closer.
	let close: CGFloat

	private static let least: CGFloat = 480

	init(_ picture: CGSize, in room: CGSize) {
		let width = max(1, picture.width), height = max(1, picture.height)
		fit = min(max(1, room.width) / width, max(1, room.height) / height, max(1, Self.least / max(width, height)))
		close = max(1, fit * 2)
	}
}
