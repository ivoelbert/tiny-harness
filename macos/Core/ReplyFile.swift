import Foundation

struct ReplyFile: Equatable, Decodable {
	let line: Int
	let label: String
	let id: String?
	let name: String?
	let mime: String?
	let width, height, duration: Int?
	let preview: Bool?
	let chart: Bool?
	let error: String?

	var image: Bool { mime?.hasPrefix("image/") == true }
	var video: Bool { mime?.hasPrefix("video/") == true }

	static func rows(_ text: String, _ attachments: Any?) -> [(String, [ReplyFile])] {
		guard let array = attachments as? [[String: Any]], !array.isEmpty,
			  let data = try? JSONSerialization.data(withJSONObject: array),
			  let files = try? JSONDecoder().decode([ReplyFile].self, from: data) else { return [(text, [])] }
		let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
		var result: [(String, [ReplyFile])] = []
		var next = 0
		for file in files {
			guard file.line >= next, file.line < lines.count else { continue }
			let before = lines[next ..< file.line].joined(separator: "\n")
			if !before.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { result.append((before, [])) }
			if file.image, let last = result.last, last.1.count == 1, last.1[0].image {
				result[result.count - 1].1.append(file)
			} else { result.append(("", [file])) }
			next = file.line + 1
		}
		if next < lines.count { result.append((lines[next...].joined(separator: "\n"), [])) }
		return result
	}
}
