// Only the viewer page lives here. It handles the desktop connection and controls on both platforms.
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
		let url = viewer.url
		configuration.websiteDataStore.httpCookieStore.setCookie(viewer.cookie) { [weak view] in
			view?.load(URLRequest(url: url))
		}
		return view
	}

	final class Coordinator: NSObject, WKNavigationDelegate {
		let viewer: MacViewer
		let failed: () -> Void

		init(viewer: MacViewer, failed: @escaping () -> Void) {
			self.viewer = viewer
			self.failed = failed
		}

		func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
			viewer.allows(navigationAction.request.url) ? .allow : .cancel
		}

		func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async -> WKNavigationResponsePolicy {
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
