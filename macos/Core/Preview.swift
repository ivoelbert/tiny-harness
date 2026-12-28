// A live preview: an app that runs on the session's cloud Mac, which the person sees and uses here. The Worker's
// preview.html shows it (public/preview.js), as mac.html shows the whole desktop.
import Foundation

struct PreviewInfo: Equatable {
	enum Kind: String { case phone, mac }
	let id: String
	let kind: Kind
	// The simulated device, or the Mac app.
	let name: String

	init?(_ event: [String: Any]?) {
		guard let event, let id = event["preview"] as? String, let kind = (event["kind"] as? String).flatMap(Kind.init(rawValue:)), let name = event["name"] as? String else { return nil }
		self.id = id
		self.kind = kind
		self.name = name
	}

	var label: String { kind == .phone ? "iPhone preview" : "Mac app preview" }
	var symbol: String { kind == .phone ? "iphone" : "macwindow" }
}

extension SessionModel {
	// The Mac shows it beside the conversation. An iPhone has no room there, so it is a sheet.
	func togglePreview() {
		if Platform.previewsBeside {
			previewClosed = watching != nil
			watching = watching == nil ? preview : nil
		} else if preview != nil { app?.sheet = .preview }
	}

	// A new preview opens by itself where there is room, until the person closes one. One that ended stays, and says so.
	func previewChanged(from last: PreviewInfo?) {
		guard let preview, preview.id != last?.id, Platform.previewsBeside, watching != nil || !previewClosed else { return }
		watching = preview
	}
}
