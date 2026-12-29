// Only the viewer page lives here. It handles the desktop connection and controls on both platforms. The view of a web app
// has that app in a frame, which asks for what a page asks a browser for.
import SwiftUI
import WebKit

@MainActor
struct MacDesktop {
	let viewer: MacViewer
	let failed: () -> Void

	func makeCoordinator() -> Coordinator { Coordinator(viewer: viewer, failed: failed) }

	private func makeView(_ coordinator: Coordinator) -> WKWebView {
		let configuration = WKWebViewConfiguration()
		configuration.websiteDataStore = .nonPersistent()
		let view = WKWebView(frame: .zero, configuration: configuration)
		view.navigationDelegate = coordinator
		view.uiDelegate = coordinator
		let url = viewer.url
		configuration.websiteDataStore.httpCookieStore.setCookie(viewer.cookie) { [weak view] in
			view?.load(URLRequest(url: url))
		}
		return view
	}

	final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
		let viewer: MacViewer
		let failed: () -> Void

		init(viewer: MacViewer, failed: @escaping () -> Void) {
			self.viewer = viewer
			self.failed = failed
		}

		func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
			// A link that opens a new tab opens in the person's browser.
			guard let target = navigationAction.targetFrame else {
				if viewer.framesApp, navigationAction.navigationType == .linkActivated, let url = navigationAction.request.url, ["https", "http"].contains(url.scheme) { Platform.open(url) }
				return .cancel
			}
			return viewer.allows(navigationAction.request.url, inFrame: !target.isMainFrame) ? .allow : .cancel
		}

		func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async -> WKNavigationResponsePolicy {
			// Whatever a web app answers is for the person to see, an error too.
			if viewer.framesApp && (!navigationResponse.isForMainFrame || navigationResponse.response.url?.host() != viewer.url.host()) { return .allow }
			guard let response = navigationResponse.response as? HTTPURLResponse, viewer.allows(response.url),
				(200 ..< 300).contains(response.statusCode) else {
				if navigationResponse.isForMainFrame { failed() }
				return .cancel
			}
			return .allow
		}

		func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed() }
		func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed() }
		func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { failed() }

		func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
			Platform.report(message)
		}

		func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
			await Platform.confirm(Question(title: "The app asks", message: message, confirm: "OK", destructive: false))
		}

		#if os(macOS)
		func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo) async -> [URL]? {
			let panel = NSOpenPanel()
			panel.allowsMultipleSelection = parameters.allowsMultipleSelection
			panel.canChooseDirectories = parameters.allowsDirectories
			guard let window = webView.window else { return nil }
			return await panel.beginSheetModal(for: window) == .OK ? panel.urls : nil
		}
		#endif
	}
}

#if os(macOS)
extension MacDesktop: NSViewRepresentable {
	func makeNSView(context: Context) -> WKWebView { makeView(context.coordinator) }
	func updateNSView(_ view: WKWebView, context: Context) {}
}
#else
extension MacDesktop: UIViewRepresentable {
	func makeUIView(context: Context) -> WKWebView { makeView(context.coordinator) }
	func updateUIView(_ view: WKWebView, context: Context) {}
}
#endif
