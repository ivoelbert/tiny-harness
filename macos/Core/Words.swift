// Words for durations and titles, as the page says them.
import Foundation

enum Words {
	static func duration(_ ms: Double) -> String {
		let seconds = max(0, Int((ms / 1000).rounded()))
		if seconds < 60 { return "\(seconds)s" }
		let minutes = seconds / 60
		if minutes < 60 { return "\(minutes)m \(String(format: "%02d", seconds % 60))s" }
		return "\(minutes / 60)h \(String(format: "%02d", minutes % 60))m"
	}

	static func short(_ ms: Double) -> String {
		if ms < 1000 { return "\(Double(max(1, Int((ms / 100).rounded()))) / 10)s" }
		if ms < 10_000 { return String(format: "%.1fs", ms / 1000) }
		return duration(ms)
	}

	static func plural(_ n: Int, _ word: String) -> String { "\(n) \(word)\(n == 1 ? "" : "s")" }

	// A title of 80 characters may be the start of the first message, which the Worker keeps when naming fails.
	static func title(_ title: String?) -> String {
		guard let title, !title.isEmpty else { return "New session" }
		return title.count >= 80 ? title + "…" : title
	}
}

extension String {
	// The text, or nil when there is none, for `??` to fill in.
	var nonEmpty: String? { isEmpty ? nil : self }
}
