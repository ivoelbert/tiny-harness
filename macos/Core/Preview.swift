// A live preview: an app that runs on the session's cloud Mac, or a web app that runs in its workspace, which the person
// sees and uses here. The Worker's preview.html shows the first (public/preview.js), as mac.html shows the whole desktop,
// and its web view the second (public/web.js).
import Foundation

struct PreviewInfo: Equatable {
	enum Kind: String { case phone, mac, web }
	let id: String
	let kind: Kind
	// The simulated device, or the app.
	let name: String
	// Its workspace was asleep when the session was opened, so there is nothing to see until it is asked for.
	let asleep: Bool

	init?(_ event: [String: Any]?) {
		guard let event, let id = event["preview"] as? String, let kind = (event["kind"] as? String).flatMap(Kind.init(rawValue:)), let name = event["name"] as? String else { return nil }
		self.id = id
		self.kind = kind
		self.name = name
		asleep = event["asleep"] as? Bool == true
	}

	var label: String {
		switch kind {
		case .phone: "iPhone preview"
		case .mac: "Mac app preview"
		case .web: "Web app preview"
		}
	}
	var symbol: String {
		switch kind {
		case .phone: "iphone"
		case .mac: "macwindow"
		case .web: "globe"
		}
	}
	// Our own icon, for the card on paper.
	var icon: String {
		switch kind {
		case .phone: "phone"
		case .mac: "artifact"
		case .web: "globe"
		}
	}
	// The Worker's page that shows it.
	var page: String { kind == .web ? "web-preview" : "preview.html" }
}

extension SessionModel {
	// The preview on screen beside the conversation.
	var previewBeside: PreviewInfo? { app?.previewsBeside == true && !previewClosed ? preview : nil }

	// A preview opens by itself where there is room, until the person closes one. Where there is none, it is a sheet.
	func togglePreview() {
		if app?.previewsBeside == true { previewClosed.toggle() } else if preview != nil { app?.sheet = .preview }
	}
}
