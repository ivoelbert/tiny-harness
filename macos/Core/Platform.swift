// What Core asks of the platform it runs on. Core uses no AppKit or UIKit, so the app sets these when it starts: the
// Mac app in TinyHarness/TinyHarnessApp.swift, and an iPhone app in its own.
import AuthenticationServices
import Foundation

// A question the person answers before something that cannot be undone.
struct Question {
	var title: String
	var message: String
	// The words on the button that goes ahead.
	var confirm: String
	var destructive = true
}

@MainActor
enum Platform {
	// Whether the app is in front, which decides whether a turn's end is worth a notification.
	static var isActive: () -> Bool = { true }
	// Whether the app keeps running in the background, so it can say there that a turn ended. An iPhone suspends it,
	// and its notifications come from the Worker through Apple.
	static var notifies = true
	// Asks the system for this device's address for such notifications, or with false gives it up.
	static var receiveNotices: (Bool) -> Void = { _ in }
	static var open: (URL) -> Void = { _ in }
	// Shows a page of the app's settings, or their first page. The Mac has a window for them, and without one they are a
	// sheet.
	static var showSettings: ((Sheet?) -> Void)?
	// The window a browser sign-in sheet attaches to.
	static var anchor: () -> ASPresentationAnchor = { preconditionFailure("The app sets Platform.anchor when it starts.") }
	// Asks for the person's attention when the app is in the background, as a bouncing Dock icon does.
	static var requestAttention: () -> Void = {}
	// Asks a question in the platform's own alert, and answers whether the person went ahead.
	static var confirm: (Question) async -> Bool = { _ in true }
	// Says that something the person asked for failed, in the platform's own alert.
	static var report: (String) -> Void = { _ in }
}
