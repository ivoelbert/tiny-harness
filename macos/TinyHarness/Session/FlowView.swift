// What a workflow's run adds to its conversation (public/runs.js), which reads as one line from top to bottom: the head
// of each step, the way it went, a question for the person, a wait, and what each of several agents found.
import SwiftUI

struct FlowView: View {
	let part: FlowPart
	let first: Bool
	let session: SessionModel

	var body: some View {
		switch part {
		case .step(let who, let label, let text):
			HStack(spacing: 12) {
				WhoMark(who: who)
				VStack(alignment: .leading, spacing: 0) {
					Text(label).font(.ui(11.5)).foregroundStyle(Th.ink3)
					Text(text).font(.ui(14, .semibold)).fixedSize(horizontal: false, vertical: true)
				}
			}
			.padding(.top, first ? 0 : 26).padding(.bottom, 10)
			.accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
		case .way(let label):
			WayPill(text: label).padding(.bottom, 16)
		case .question(let question):
			QuestionView(question: question, session: session).padding(.bottom, 18)
		case .wait(let until):
			HStack(spacing: 8) {
				Icon(name: "clock")
				Text("Goes on \(Times.when(until))").font(.ui(12.5))
			}
			.foregroundStyle(Th.ink3).padding(.bottom, 14)
		case .lanes(let lanes):
			Lanes(lanes: lanes).padding(.bottom, 18)
		case .again:
			TryAgain(session: session).padding(.bottom, 18)
		}
	}
}

// One button for each way. A way that goes back first asks what should be different.
private struct QuestionView: View {
	let question: FlowQuestion
	let session: SessionModel
	@FocusState private var writing: Bool

	var body: some View {
		VStack(alignment: .leading, spacing: 10) {
			if let pick = question.pick {
				HStack(spacing: 8) {
					WayPill(text: pick)
					if let by = question.by { Text(by).font(.ui(12.5)).foregroundStyle(Th.ink3) }
				}
				if let note = question.note { Text(note).font(.text()).foregroundStyle(Th.ink2).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) }
			} else if let way = question.explaining {
				TextField("What should be different?", text: Binding { question.draft } set: { text in session.edit(question.request) { $0.draft = text } }, axis: .vertical)
					.textFieldStyle(.plain).font(.text()).lineLimit(3 ... 10)
					.focused($writing)
					.padding(.horizontal, 12).padding(.vertical, 8)
					.card(corner: Th.control)
					.accessibilityIdentifier("answer-note")
				HStack(spacing: 8) {
					Button("Send") { answer(way, note: note) }.buttonStyle(.paper(.act)).disabled(note.isEmpty)
					Button("Cancel") { session.edit(question.request) { $0.explaining = nil } }.buttonStyle(.paper(.quiet))
				}
				.disabled(question.busy)
				// A moment later, or the keyboard goes to the button that stands where the pressed one was.
				.onAppear { DispatchQueue.main.async { writing = true } }
			} else {
				ChipFlow(spacing: 8) {
					ForEach(Array(question.ways.enumerated()), id: \.element.id) { index, way in
						Button(way.label) { if way.note { session.edit(question.request) { $0.explaining = way.label } } else { answer(way.label) } }
							.buttonStyle(.paper(index == 0 ? .act : .plain))
							.accessibilityIdentifier("answer-\(index)")
					}
				}
				.disabled(question.busy)
			}
		}
		.frame(maxWidth: .infinity, alignment: .leading)
	}

	private var note: String { question.draft.trimmingCharacters(in: .whitespacesAndNewlines) }

	private func answer(_ way: String, note: String = "") { Task { await session.answer(question, way, note: note) } }
}

// Does the step that failed again and goes on from there.
private struct TryAgain: View {
	let session: SessionModel
	@State private var busy = false

	var body: some View {
		Button("Try this step again") {
			busy = true
			Task {
				await session.tryAgain()
				busy = false
			}
		}
		.buttonStyle(.paper(.plain)).disabled(busy)
		.accessibilityIdentifier("try-again")
	}
}

// What each agent of a step found. A click opens its conversation.
private struct Lanes: View {
	@Environment(AppModel.self) private var app
	let lanes: [FlowLane]

	var body: some View {
		PaperList(items: lanes) { lane in
			Button { Task { await app.openThread(lane.id) } } label: {
				HStack(spacing: 10) {
					Group { if lane.ok { WhoMark(who: "agent", size: 17) } else { RunMark(state: "failed") } }.frame(width: 20)
					Text(lane.name).font(.ui(13, .medium)).lineLimit(1).frame(width: 92, alignment: .leading)
					Text(lane.said).font(.ui(13)).foregroundStyle(Th.ink2).lineLimit(1)
					Spacer(minLength: 0)
					Icon(name: "chevron-right", size: 14).foregroundStyle(Th.ink3)
				}
				.padding(.horizontal, 6).frame(minHeight: Th.listRow)
			}
			.buttonStyle(.row)
			.help("Open \(lane.name)")
		}
		.hairline(.top).hairline(.bottom)
	}
}

// Buttons in a row, which goes on to the next line where it is full.
private struct ChipFlow: Layout {
	let spacing: CGFloat

	private func place(_ width: CGFloat, _ subviews: Subviews) -> (points: [CGPoint], size: CGSize) {
		var points: [CGPoint] = [], x: CGFloat = 0, y: CGFloat = 0, tall: CGFloat = 0, wide: CGFloat = 0
		for view in subviews {
			let size = view.sizeThatFits(.init(width: width, height: nil))
			if x > 0, x + size.width > width { x = 0; y += tall + spacing; tall = 0 }
			points.append(CGPoint(x: x, y: y))
			x += size.width + spacing
			tall = max(tall, size.height)
			wide = max(wide, x - spacing)
		}
		return (points, CGSize(width: wide, height: y + tall))
	}

	func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { place(proposal.width ?? .infinity, subviews).size }

	func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
		for (view, point) in zip(subviews, place(bounds.width, subviews).points) {
			view.place(at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y), proposal: .init(width: bounds.width, height: nil))
		}
	}
}
