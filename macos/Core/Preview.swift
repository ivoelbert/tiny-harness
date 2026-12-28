// A live preview: an app that runs on the session's cloud Mac, which the person sees and uses here. The Worker's
// preview.html shows it (public/preview.js), as mac.html shows the whole desktop.
import Foundation

struct PreviewInfo: Equatable {
	enum Kind: String { case phone, mac }
	let id: String
	let kind: Kind
	// The simulated device, or the Mac app.
	let name: String
	// An iPhone Duo, which needs the room of its open screen.
	let folds: Bool

	init?(_ event: [String: Any]?) {
		guard let event, let id = event["preview"] as? String, let kind = (event["kind"] as? String).flatMap(Kind.init(rawValue:)), let name = event["name"] as? String else { return nil }
		self.id = id
		self.kind = kind
		self.name = name
		folds = event["folds"] as? Bool == true
	}

	var label: String { kind == .phone ? "iPhone preview" : "Mac app preview" }
	var symbol: String { kind == .phone ? "iphone" : "macwindow" }
}

extension SessionModel {
	// The preview on screen beside the conversation.
	var previewBeside: PreviewInfo? { app?.previewsBeside == true && !previewClosed ? preview : nil }

	// A preview opens by itself where there is room, until the person closes one. Where there is none, it is a sheet.
	func togglePreview() {
		if app?.previewsBeside == true { previewClosed.toggle() } else if preview != nil { app?.sheet = .preview }
	}
}
