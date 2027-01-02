import SwiftUI

struct ApprovalCard: View {
	let card: ApprovalRequest
	let session: SessionModel
	@State private var busy = false
	@State private var open = false

	var body: some View {
		VStack(alignment: .leading, spacing: 12) {
			VStack(alignment: .leading, spacing: 8) {
				HStack(spacing: 8) {
					ServerMark(name: card.server, title: card.title)
					Text(verbatim: "\(card.title) · \(card.action)").font(.ui(12.5, .semibold)).foregroundStyle(Th.ink2)
				}
				Text(verbatim: card.question).font(.ui(15, .semibold)).fixedSize(horizontal: false, vertical: true)
				if !card.message.isEmpty {
					MarkdownView(text: card.message)
						.padding(.leading, 12).padding(.vertical, 2)
						.overlay(alignment: .leading) { Th.line.frame(width: 2) }
				}
			}
			.frame(maxWidth: .infinity, alignment: .leading)
			foot.font(.ui(12.5)).foregroundStyle(Th.ink3).frame(minHeight: Th.row)
		}
		.padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 12)
		.card()
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("approval-\(card.request)")
	}

	@ViewBuilder private var foot: some View {
		if let answer = card.answer {
			HStack(spacing: 8) {
				if answer.allowed { Circle().fill(Th.blueMark).frame(width: 7, height: 7) }
				Text(verbatim: answer.label).font(.ui(12.5, answer.allowed ? .medium : .regular)).foregroundStyle(answer.allowed ? Th.blueMark : Th.ink3)
			}
		} else if let host = session.host {
			Text("\(host.name) can answer this")
		} else {
			ViewThatFits(in: .horizontal) {
				HStack(spacing: 8) { first; always }
				VStack(alignment: .leading, spacing: 6) { HStack(spacing: 8) { first }; always }
			}
			.disabled(busy)
		}
	}

	@ViewBuilder private var first: some View {
		if let once = card.once { Button(once.label) { respond(once) }.buttonStyle(.paper(.act, height: Th.row)) }
		ForEach(card.refusals) { choice in Button(choice.label) { respond(choice) }.buttonStyle(.paper(.plain, height: Th.row)) }
	}

	@ViewBuilder private var always: some View {
		if !card.always.isEmpty {
			Button { open = true } label: { HStack(spacing: 6) { Text("Always allow"); Icon(name: "chevron-down", size: 12) } }
				.buttonStyle(.paper(.quiet, height: Th.row))
				.popover(isPresented: $open, arrowEdge: .chipMenu) {
					VStack(spacing: 0) {
						ForEach(card.always) { choice in
							Button { open = false; respond(choice) } label: { Text(verbatim: choice.label).frame(maxWidth: .infinity, alignment: .leading) }.buttonStyle(.menuRow)
						}
					}
					.paperMenu()
				}
		}
	}

	private func respond(_ choice: ApprovalRequest.Choice) {
		guard !busy else { return }
		busy = true
		Task {
			defer { busy = false }
			await session.answerApproval(card, choice)
		}
	}
}
