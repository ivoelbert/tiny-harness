// The draft owns both sizes. Only the small JPEG follows a message into the transcript.
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct PastedImage: Identifiable {
	static let limit = 4
	// The longest side the agent gets, in pixels.
	static let side = 2000
	let preview: Picture
	var id: UUID { preview.id }
	// The preview is ready at paste. Encode the larger image off the main thread while the person writes.
	let data: Task<String?, Never>

	init?(_ bytes: Data) {
		guard let preview = Self.jpeg(bytes, side: 200, limit: 18_000) else { return nil }
		self.preview = preview
		data = Task.detached(priority: .userInitiated) {
			Self.jpeg(bytes, side: Self.side, limit: 750_000)?.data.base64EncodedString()
		}
	}

	// Apply the camera orientation before discarding metadata. Prefer keeping the resolution for small type in
	// screenshots, then reduce the dimensions if lowering the quality alone won't fit a detailed photo.
	private static func jpeg(_ bytes: Data, side: Int, limit: Int) -> Picture? {
		guard let source = CGImageSourceCreateWithData(bytes as CFData, nil) else { return nil }
		var length = side
		while length >= 64 {
			guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
				kCGImageSourceCreateThumbnailFromImageAlways: true,
				kCGImageSourceCreateThumbnailWithTransform: true,
				kCGImageSourceThumbnailMaxPixelSize: length,
			] as CFDictionary) else { return nil }
			for quality in [0.9, 0.75, 0.6, 0.45] {
				let result = NSMutableData()
				guard let destination = CGImageDestinationCreateWithData(result, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
				CGImageDestinationAddImage(destination, image, [
					kCGImageDestinationLossyCompressionQuality: quality,
					kCGImageDestinationBackgroundColor: CGColor(gray: 1, alpha: 1),
				] as CFDictionary)
				if CGImageDestinationFinalize(destination), result.length <= limit {
					return Picture(data: result as Data, size: CGSize(width: image.width, height: image.height))
				}
			}
			length = length * 3 / 4
		}
		return nil
	}
}
