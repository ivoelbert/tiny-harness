// A project's own icon. Whatever picture an admin picks becomes one square PNG here, so the Worker keeps a single small
// size and every device draws the same thing. public/icon.js is the twin of this file: change them together.
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum ProjectIcon {
	static let side = 256
	// How much of the square a mark on a ground takes.
	static let inset = 176.0

	// How far to scale a small copy of the picture, and the point of it that goes in the middle.
	struct Place: Equatable {
		let scale: Double, x: Double, y: Double
		let dark: Bool
	}

	// Where a picture goes, from the pixels of a small copy of it (RGBA, premultiplied). A photo or a finished app icon
	// fills the square. A mark on its own stands on white, or on black when the mark itself is light, so it reads in
	// both themes.
	static func place(_ pixels: [UInt8], width: Int, height: Int) -> Place? {
		var left = width, right = -1, top = height, bottom = -1, light = 0.0, solid = 0.0
		for y in 0 ..< height {
			for x in 0 ..< width {
				let i = (y * width + x) * 4, alpha = Double(pixels[i + 3])
				// A soft shadow around a mark is not part of it.
				if alpha < 128 { continue }
				left = min(left, x)
				right = max(right, x)
				top = min(top, y)
				bottom = y
				light += (0.2126 * Double(pixels[i]) + 0.7152 * Double(pixels[i + 1]) + 0.0722 * Double(pixels[i + 2])) * 255 / alpha
				solid += 1
			}
		}
		guard solid > 0 else { return nil }
		let w = Double(right - left + 1), h = Double(bottom - top + 1), full = solid / (w * h)
		// Rounded corners leave about a twentieth of a square clear. A little closer in, ours cover them.
		let scale = full > 0.9 ? Double(side) / min(w, h) * (full < 1 ? 1.06 : 1) : inset / max(w, h)
		return Place(scale: scale, x: Double(left) + w / 2, y: Double(top) + h / 2, dark: light / solid > 190)
	}

	// The icon a file makes, nil when it holds no picture. A vector comes drawn already (`make(_:)` below).
	static func make(from data: Data) -> Data? {
		guard let source = CGImageSourceCreateWithData(data as CFData, nil),
		      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
		      	kCGImageSourceCreateThumbnailFromImageAlways: true,
		      	kCGImageSourceCreateThumbnailWithTransform: true,
		      	kCGImageSourceThumbnailMaxPixelSize: 1024,
		      ] as CFDictionary) else { return nil }
		return make(image)
	}

	static func make(_ image: CGImage) -> Data? {
		let small = min(1, Double(side) / Double(max(image.width, image.height)))
		let w = max(1, Int((Double(image.width) * small).rounded())), h = max(1, Int((Double(image.height) * small).rounded()))
		guard let sample = canvas(w, h, .premultipliedLast) else { return nil }
		sample.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
		guard let memory = sample.data else { return nil }
		let pixels = [UInt8](UnsafeRawBufferPointer(start: memory, count: w * h * 4))
		guard let place = place(pixels, width: w, height: h), let icon = canvas(side, side, .noneSkipLast) else { return nil }
		icon.setFillColor(place.dark ? CGColor(srgbRed: 28 / 255, green: 27 / 255, blue: 25 / 255, alpha: 1) : CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
		icon.fill(CGRect(x: 0, y: 0, width: side, height: side))
		// This canvas counts up from the bottom, and the place counts down from the top.
		let middle = Double(side) / 2
		icon.draw(image, in: CGRect(x: middle - place.x * place.scale, y: middle - (Double(h) - place.y) * place.scale, width: Double(w) * place.scale, height: Double(h) * place.scale))
		let result = NSMutableData()
		guard let drawn = icon.makeImage(), let destination = CGImageDestinationCreateWithData(result, UTType.png.identifier as CFString, 1, nil) else { return nil }
		CGImageDestinationAddImage(destination, drawn, nil)
		return CGImageDestinationFinalize(destination) ? result as Data : nil
	}

	static func read(_ data: Data) -> CGImage? {
		CGImageSourceCreateWithData(data as CFData, nil).flatMap { CGImageSourceCreateImageAtIndex($0, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary) }
	}

	private static func canvas(_ width: Int, _ height: Int, _ alpha: CGImageAlphaInfo) -> CGContext? {
		let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: alpha.rawValue)
		context?.interpolationQuality = .high
		return context
	}
}

// What the settings form does to a project's icon.
enum IconChange: Equatable {
	case none, new(Data), remove

	// As the Worker takes it (parseProject in src/projects.ts). Without the field it leaves the icon alone.
	var field: Any? {
		switch self {
		case .none: nil
		case .new(let png): png.base64EncodedString()
		case .remove: NSNull()
		}
	}
}

// Icons by project and version. A version never changes, so its picture is read once.
@MainActor
final class ProjectIcons {
	private let api: API
	private let pictures = NSCache<NSString, CGImage>()

	init(api: API) { self.api = api }

	private func key(_ project: Project) -> NSString? { project.icon.map { "\(project.id) \($0)" as NSString } }

	func cached(_ project: Project) -> CGImage? { key(project).flatMap(pictures.object) }

	func picture(_ project: Project) async -> CGImage? {
		if let known = cached(project) { return known }
		guard let key = key(project), let icon = project.icon,
		      let data = try? await api.call("GET", "/projects/\(project.id)/icon?v=\(icon)"), let image = ProjectIcon.read(data) else { return nil }
		pictures.setObject(image, forKey: key)
		return image
	}

	// One just saved from here is there at once.
	func keep(_ png: Data, for project: Project) {
		if let key = key(project), let image = ProjectIcon.read(png) { pictures.setObject(image, forKey: key) }
	}

	func reset() { pictures.removeAllObjects() }
}
