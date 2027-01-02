import Foundation

// What a service asks before it does what the agent wants, such as Gmail before it sends an email. The question, the
// preview and the answers are the service's own words (public/approvals.js).
struct ApprovalRequest: Equatable {
	struct Choice: Equatable, Identifiable {
		let value: String
		let label: String
		let allows: Bool
		var id: String { value }
	}
	struct Answer: Equatable { let label: String; let allowed: Bool }

	let request: String
	let server: String
	let title: String
	let tool: String
	let message: String
	let question: String
	let choices: [Choice]
	var answer: Answer?

	init?(_ event: [String: Any]) {
		guard let key = event["request"] as? String, !key.isEmpty, let server = event["server"] as? String, let tool = event["tool"] as? String,
			let choices = event["choices"] as? [[String: Any]] else { return nil }
		request = key
		self.server = server
		self.tool = tool
		title = event["title"] as? String ?? server
		message = event["message"] as? String ?? ""
		question = event["question"] as? String ?? ""
		self.choices = choices.compactMap { choice in
			guard let value = choice["value"] as? String else { return nil }
			return Choice(value: value, label: choice["label"] as? String ?? value, allows: choice["allows"] as? Bool ?? false)
		}
	}

	// "send_message" reads "Send message".
	var action: String {
		let words = tool.replacingOccurrences(of: "_", with: " ")
		return words.prefix(1).uppercased() + words.dropFirst()
	}
	var once: Choice? { choices.first(where: \.allows) }
	// The answers that also count for later calls.
	var always: [Choice] { Array(choices.filter(\.allows).dropFirst()) }
	var refusals: [Choice] { choices.filter { !$0.allows } }
}

extension SessionModel {
	func answerApproval(_ card: ApprovalRequest, _ choice: ApprovalRequest.Choice) async {
		guard let app, let id, host == nil, card.answer == nil else { return }
		do { settleApproval(try await app.api.object("POST", "/sessions/\(id)/approval", ["request": card.request, "choice": choice.value])) } catch {
			if items.contains(where: { $0.approval?.request == card.request && $0.approval?.answer == nil }) { app.report(error) }
		}
	}

	func settleApproval(_ event: [String: Any]) {
		guard let request = event["request"] as? String, let label = event["label"] as? String,
			let index = items.lastIndex(where: { $0.approval?.request == request }), items[index].approval?.answer == nil else { return }
		items[index].approval?.answer = .init(label: label, allowed: event["allowed"] as? Bool ?? false)
	}
}
