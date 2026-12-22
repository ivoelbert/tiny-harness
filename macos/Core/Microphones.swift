// The microphone dictation listens to, chosen on this device. Nothing saved means the system's default.
import Foundation

struct Microphone: Codable, Equatable, Identifiable {
	let id: String
	let name: String

	// The saved microphone among those connected. A name outlives the id some devices get anew when they reconnect.
	static func find(_ saved: Microphone?, in inputs: [Microphone]) -> Microphone? {
		guard let saved else { return nil }
		return inputs.first { $0.id == saved.id } ?? inputs.first { $0.name == saved.name }
	}
}

extension AppModel {
	var microphone: Microphone? {
		get { defaults.data(forKey: "microphone").flatMap { try? JSONDecoder().decode(Microphone.self, from: $0) } }
		set { defaults.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: "microphone") }
	}
}
