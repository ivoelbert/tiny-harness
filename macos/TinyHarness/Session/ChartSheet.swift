import SwiftUI

// The Worker's page of one chart, with its data in it. It has no origin and loads nothing.
struct ChartPage: Identifiable {
	let id = UUID()
	let html: String
}

struct ChartSheet: View {
	@Environment(\.dismiss) private var dismiss
	let page: ChartPage

	var body: some View {
		PageWeb(html: page.html)
			#if os(macOS)
			// A title here would rename the window, and the page has its own.
			.frame(minWidth: 720, minHeight: 480)
			#else
			.navigationTitle("Chart").navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
	}
}
