// A page of the Worker's in a web view of its own: a chart with its data in it, or an artifact. It is loaded from
// memory, so it has no origin, no cookies and no address to go back to, and the policy written in it keeps it off the
// network (src/page.ts). Links to its own sections work, and any other opens in the browser.
import SwiftUI
import WebKit

@MainActor
struct PageWeb {
	let html: String

	func makeCoordinator() -> Coordinator { Coordinator(html: html) }

	private func makeView(_ coordinator: Coordinator) -> WKWebView {
		let configuration = WKWebViewConfiguration()
		configuration.websiteDataStore = .nonPersistent()
		let view = WKWebView(frame: .zero, configuration: configuration)
		view.navigationDelegate = coordinator
		view.loadHTMLString(html, baseURL: nil)
		return view
	}

	final class Coordinator: NSObject, WKNavigationDelegate {
		private let html: String
		init(html: String) { self.html = html }

		func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
			// The web view's own Reload would replace the page with an empty one.
			guard let url = action.request.url, action.navigationType != .reload else { return .cancel }
			if url.absoluteString.split(separator: "#").first == "about:blank" { return .allow }
			if action.navigationType == .linkActivated, ["https", "http"].contains(url.scheme?.lowercased()) { Platform.open(url) }
			return .cancel
		}

		// The system can end a page's process, on an iPhone while the app is away, which leaves the view empty.
		func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.loadHTMLString(html, baseURL: nil) }
	}
}

#if os(macOS)
extension PageWeb: NSViewRepresentable {
	func makeNSView(context: Context) -> WKWebView { makeView(context.coordinator) }
	func updateNSView(_ view: WKWebView, context: Context) {}
}
#else
extension PageWeb: UIViewRepresentable {
	func makeUIView(context: Context) -> WKWebView { makeView(context.coordinator) }
	func updateUIView(_ view: WKWebView, context: Context) {}
}
#endif
