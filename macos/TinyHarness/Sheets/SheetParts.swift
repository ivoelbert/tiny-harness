// What every sheet is made of. A sheet is the Mac's own: a heading, a grouped form of system controls in the system
// font, and its buttons in the sheet's own bar, which `.toolbar` items with `.confirmationAction`,
// `.cancellationAction`, and `.destructiveAction` fill. Return presses the confirming button and Esc the cancelling
// one without any code here. Nothing in a sheet uses the paper styles of Design/Controls.swift.
import AppKit
import SwiftUI

struct SheetPage<Content: View>: View {
	@Environment(\.dismiss) private var dismiss
	let title: String
	var lede: String?
	var width: CGFloat = 460
	@ViewBuilder let content: () -> Content

	// A sheet is as tall as what it holds, up to the room its window has. Past that the form scrolls, and the heading
	// and the buttons stay in view.
	private var room: CGFloat {
		let window = NSApp.windows.first { $0.identifier?.rawValue == "main" }?.frame.height ?? 700
		return max(220, window - 230)
	}

	var body: some View {
		VStack(alignment: .leading, spacing: 0) {
			VStack(alignment: .leading, spacing: 4) {
				Text(title).font(.title2.weight(.semibold)).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
				if let lede { Text(lede).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
			}
			.padding(.horizontal, 20).padding(.top, 20).padding(.bottom, 2)
			Form { content() }
				.formStyle(.grouped)
				.scrollBounceBehavior(.basedOnSize)
				.frame(maxHeight: room)
		}
		.frame(width: width)
		.fixedSize(horizontal: false, vertical: true)
		// Esc closes every sheet, also one whose only button is Done.
		.background { Button("Close") { dismiss() }.keyboardShortcut(.cancelAction).hidden().accessibilityHidden(true) }
	}
}

// What went wrong in a sheet, in the form, next to what it is about.
struct SheetError: View {
	let text: String?
	var body: some View {
		if let text {
			Label(text, systemImage: "exclamationmark.triangle.fill")
				.foregroundStyle(.red)
				.fixedSize(horizontal: false, vertical: true)
				.accessibilityIdentifier("sheet-error")
		}
	}
}

// A quiet line under a section: what a choice means, or what happens next.
struct SheetNote: View {
	let text: String
	var symbol: String?
	var body: some View {
		Group {
			if let symbol { Label(text, systemImage: symbol) } else { Text(text) }
		}
		.font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
	}
}

// A button of a sheet's bar that shows it is waiting on the network, without changing its size.
struct BusyLabel: View {
	let title: String
	let busy: Bool
	var body: some View {
		Text(title).opacity(busy ? 0 : 1).overlay { if busy { ProgressView().controlSize(.small) } }
	}
}
