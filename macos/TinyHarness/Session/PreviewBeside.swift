// A live preview beside the conversation, with an edge between them that the person can drag. Only on the Mac.
//
// It is not the system's inspector. That is a split view inside the window's own, and each tells the other its least
// width while it is dragged. On macOS 26 they can fail to agree, and AppKit then ends the app ("more Update Constraints
// in Window passes than there are views in the window"). Here the two share the room there is and ask for none.
#if os(macOS)
import AppKit
import SwiftUI

struct PreviewBeside<Conversation: View>: View {
	let session: SessionModel
	@ViewBuilder let conversation: Conversation
	@Environment(\.accessibilityReduceMotion) private var still
	// The width the person dragged it to. Until then it is as narrow as it may be.
	@State private var wanted: CGFloat = 0

	var body: some View {
		let preview = session.previewBeside
		let least: CGFloat = preview?.kind == .phone ? 360 : 460
		SideBySide(width: max(wanted, least)) {
			conversation
			if let preview {
				PreviewView(session: session).id(preview.id)
					.background(Th.surface)
					.overlay(alignment: .leading) { Th.line.frame(width: 1).ignoresSafeArea() }
					.transition(.move(edge: .trailing))
				PreviewEdge { width in
					// Pushed most of the way to the window's edge, it closes.
					if width < least / 2 { session.previewClosed = true } else { wanted = max(width, least) }
				}
				.transition(.identity)
			}
		}
		.animation(still ? nil : Th.easeOut(0.25), value: preview == nil)
	}
}

// The conversation, the preview, and the edge over the line between them. It takes the size it is offered, whatever is
// in it, and the conversation always keeps enough room to be read.
private struct SideBySide: Layout {
	let width: CGFloat
	private static let conversation: CGFloat = 320

	func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { proposal.replacingUnspecifiedDimensions(by: .zero) }

	func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
		let beside = subviews.count > 1 ? max(0, min(width, bounds.width - Self.conversation)) : 0
		let line = bounds.maxX - beside
		subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(width: line - bounds.minX, height: bounds.height))
		guard subviews.count > 2 else { return }
		subviews[1].place(at: CGPoint(x: line, y: bounds.minY), proposal: ProposedViewSize(width: beside, height: bounds.height))
		subviews[2].place(at: CGPoint(x: line - 4, y: bounds.minY), proposal: ProposedViewSize(width: 9, height: bounds.height))
	}
}

// What the pointer takes hold of. It is a view of AppKit's because it lies over a web view and a scroll view, which are
// too, and would get the pointer first.
private struct PreviewEdge: NSViewRepresentable {
	// The width the preview would have with its edge where the pointer is.
	let dragged: (CGFloat) -> Void

	final class Grip: NSView {
		var dragged: (CGFloat) -> Void = { _ in }
		// From the pointer to the preview's far side when the drag began, less the pointer's place.
		private var far: CGFloat = 0

		override var mouseDownCanMoveWindow: Bool { false }
		override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
		override func resetCursorRects() { addCursorRect(bounds, cursor: .columnResize) }
		override func mouseDown(with event: NSEvent) {
			guard let parent = window?.contentView else { return }
			let line = convert(NSPoint(x: bounds.midX, y: 0), to: nil).x
			far = parent.convert(parent.bounds, to: nil).maxX + event.locationInWindow.x - line
		}
		override func mouseDragged(with event: NSEvent) { dragged(far - event.locationInWindow.x) }
	}

	func makeNSView(context: Context) -> Grip {
		let grip = Grip()
		grip.setAccessibilityElement(true)
		grip.setAccessibilityRole(.splitter)
		grip.setAccessibilityLabel("Preview width")
		return grip
	}

	func updateNSView(_ grip: Grip, context: Context) { grip.dragged = dragged }
}
#endif
