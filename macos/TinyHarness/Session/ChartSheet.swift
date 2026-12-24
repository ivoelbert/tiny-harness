import SwiftUI
import WebKit

// The Worker's page of one chart, with its data in it. It has no origin and loads nothing.
struct ChartPage: Identifiable {
	let id = UUID()
	let html: String
}

struct ChartSheet: View {
	@Environment(\.dismiss) private var dismiss
	let page: ChartPage

	var body: some View {
		ChartWeb(html: page.html)
			#if os(macOS)
			// A title here would rename the window, and the page has its own.
			.frame(minWidth: 720, minHeight: 480)
			#else
			.navigationTitle("Chart").navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
	}
}

@MainActor
private struct ChartWeb {
	let html: String

	func makeCoordinator() -> Coordinator { Coordinator() }

	private func makeView(_ coordinator: Coordinator) -> WKWebView {
		let configuration = WKWebViewConfiguration()
		configuration.websiteDataStore = .nonPersistent()
		let view = WKWebView(frame: .zero, configuration: configuration)
		view.navigationDelegate = coordinator
		view.loadHTMLString(html, baseURL: nil)
		return view
	}

	final class Coordinator: NSObject, WKNavigationDelegate {
		func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
			navigationAction.request.url?.absoluteString == "about:blank" ? .allow : .cancel
		}
	}
}

#if os(macOS)
extension ChartWeb: NSViewRepresentable {
	func makeNSView(context: Context) -> WKWebView { makeView(context.coordinator) }
	func updateNSView(_ view: WKWebView, context: Context) {}
}
#else
extension ChartWeb: UIViewRepresentable {
	func makeUIView(context: Context) -> WKWebView { makeView(context.coordinator) }
	func updateUIView(_ view: WKWebView, context: Context) {}
}
#endif
