import AVFoundation
import SwiftUI

// Only the visible composer owns the microphone, and lets go of it before
// uploading, retaining just the samples for a retry.
@MainActor @Observable
final class Dictation {
	enum Phase { case idle, permission, recording, transcribing, retry }
	private(set) var phase = Phase.idle
	private(set) var levels: [CGFloat] = []
	@ObservationIgnored private var task: Task<Void, Never>?
	@ObservationIgnored private weak var owner: SessionModel?
	// The microphones connected, the one recording, and the one the person chose, which may be away.
	private(set) var microphones: [Microphone] = []
	private(set) var microphone: Microphone?
	private(set) var choice: Microphone?
	@ObservationIgnored private var recorder: MicrophoneRecorder?
	@ObservationIgnored private var observers: [NSObjectProtocol] = []
	@ObservationIgnored private var samples: Data?

	var missing: Bool { choice != nil && Microphone.find(choice, in: microphones) == nil }
	// The recording row names the microphone when there is another to choose, or when the chosen one is away.
	var choosable: Bool { phase == .recording && microphone != nil && (microphones.count > 1 || missing) }

	var label: String {
		switch phase {
		case .idle: "Dictate with Whisper"
		case .permission: "Waiting for microphone"
		case .recording: "Finish dictation"
		case .transcribing: "Transcribing…"
		case .retry: "Retry dictation"
		}
	}

	func toggle(_ session: SessionModel, in app: AppModel) {
		switch phase {
		case .idle:
			owner = session
			session.dictating = true
			phase = .permission
			task = Task {
				let allowed = await AVCaptureDevice.requestAccess(for: .audio)
				guard !Task.isCancelled else { return }
				guard allowed else {
					cancel()
					return app.report("Allow microphone access for tiny-harness in Settings under Privacy & Security.")
				}
				do {
					try await start(in: app)
					guard !Task.isCancelled else { return }
					phase = .recording
					while !Task.isCancelled {
						try await Task.sleep(for: .milliseconds(40))
						guard let recorder else { return }
						if !recorder.isRecording {
							finish(in: app)
							return
						}
						let db = CGFloat(recorder.power)
						// Expand differences between syllables without losing quiet voices.
						let level = min(1, max(0, (db + 55) / 52))
						levels.append(level * level)
						if levels.count > Int(Th.column / 5) { levels.removeFirst() }
					}
				} catch {
					if Task.isCancelled { return }
					cancel()
					app.report(error)
				}
			}
		case .recording: finish(in: app)
		case .retry: transcribe(in: app)
		case .permission, .transcribing: break
		}
	}

	private func start(in app: AppModel) async throws {
		let recorder = MicrophoneRecorder()
		self.recorder = recorder
		#if os(iOS)
		try recorder.list()
		#endif
		choice = app.microphone
		try await recorder.use(Microphone.find(choice, in: recorder.inputs))
		guard self.recorder === recorder else { return }
		refresh()
		observers = MicrophoneRecorder.changes.map { change in
			NotificationCenter.default.addObserver(forName: change, object: nil, queue: .main) { [weak self] _ in
				MainActor.assumeIsolated { self?.refresh() }
			}
		}
	}

	private func refresh() {
		guard let recorder else { return }
		microphones = recorder.inputs
		if let current = recorder.microphone { microphone = current }
	}

	// Records the rest with another microphone and remembers it. Nil is the system's default.
	func choose(_ next: Microphone?, in app: AppModel) {
		guard phase == .recording, let recorder else { return }
		let before = choice
		choice = next
		app.microphone = next
		if let next { microphone = next }
		Task {
			do {
				try await recorder.use(next)
			} catch {
				guard self.recorder === recorder, choice == next else { return }
				choice = before
				app.microphone = before
				app.report("Couldn’t switch to \(next?.name ?? "the system default").")
			}
			if self.recorder === recorder { refresh() }
		}
	}

	private func clearRecording() -> Data? {
		observers.forEach(NotificationCenter.default.removeObserver)
		observers = []
		let heard = recorder?.stop()
		recorder = nil
		microphone = nil
		microphones = []
		return heard
	}

	func cancel() {
		task?.cancel()
		task = nil
		_ = clearRecording()
		samples = nil
		levels.removeAll()
		owner?.dictating = false
		owner = nil
		phase = .idle
	}

	private func finish(in app: AppModel) {
		task?.cancel()
		guard let heard = clearRecording(), !heard.isEmpty else {
			cancel()
			return app.report("No audio recorded. Try again.")
		}
		samples = heard
		transcribe(in: app)
	}

	private func transcribe(in app: AppModel) {
		guard let samples, let owner else { return cancel() }
		phase = .transcribing
		task = Task {
			do {
				let reply = try await app.api.object("POST", "/dictation", samples)
				guard !Task.isCancelled else { return }
				guard app.current === owner else { return cancel() }
				guard let text = reply["text"] as? String, !text.isEmpty else { throw APIError(message: "No speech detected. Try again.") }
				if owner.draft.last?.isWhitespace == false { owner.draft += " " }
				owner.draft += text
				cancel()
			} catch {
				guard !Task.isCancelled else { return }
				if error is URLError || (error as? APIError)?.code == "transcription-failed" {
					phase = .retry
				} else {
					cancel()
				}
				app.report(error)
			}
		}
	}
}

// Only this view observes the meters. The draft and the controls stay still.
struct VoiceWave: View {
	let voice: Dictation
	@Environment(\.accessibilityReduceMotion) private var reduceMotion

	var body: some View {
		let recording = voice.phase == .recording
		let label = recording ? "Recording" : "Transcribing"
		if reduceMotion {
			Text(label).font(.ui(13, .medium)).lineLimit(1)
		} else {
			let levels = voice.levels
			Canvas { context, size in
				var bars = Path()
				for i in 0..<Int(size.width / 5) {
					let level = i < levels.count ? levels[levels.count - 1 - i] : 0
					let height = 3 + 2 * (level * 12).rounded()
					bars.addRect(CGRect(x: size.width - CGFloat(i * 5 + 3), y: (size.height - height) / 2, width: 3, height: height))
				}
				context.fill(bars, with: .color(recording ? Th.ink : Th.ink3))
			}
			.frame(height: 27)
			.padding(.horizontal, 6)
			.accessibilityLabel(label)
		}
	}
}

// Which microphone is recording, and the menu to change it.
struct MicrophoneChip: View {
	let voice: Dictation
	@State private var open = false

	var body: some View {
		let name = voice.microphone?.name ?? ""
		Button { open.toggle() } label: {
			HStack(spacing: 6) {
				Text(name).lineLimit(1).truncationMode(.tail)
				Icon(name: "chevron-down", size: 14).foregroundStyle(Th.ink3)
			}
		}
		.buttonStyle(.chip(active: open))
		.accessibilityLabel("Microphone: \(name)")
		.popover(isPresented: $open, attachmentAnchor: .chipStart, arrowEdge: .chipMenu) { MicrophoneMenu(voice: voice) { open = false }.paperMenu() }
		.help(name)
		.accessibilityIdentifier("microphone")
	}
}

private struct MicrophoneMenu: View {
	@Environment(AppModel.self) private var app
	let voice: Dictation
	let close: () -> Void

	private func row(_ name: String, chosen: Bool, hint: String? = nil, _ microphone: Microphone?) -> some View {
		Button {
			close()
			if !chosen { voice.choose(microphone, in: app) }
		} label: {
			HStack(spacing: 6) {
				VStack(alignment: .leading, spacing: 1) {
					Text(name).font(.ui(13, chosen ? .semibold : .regular)).fixedSize(horizontal: false, vertical: true)
					if let hint { MenuHint(text: hint) }
				}
				Spacer(minLength: 0)
				ChosenMark().opacity(chosen ? 1 : 0)
			}
		}
		.buttonStyle(.menuRow)
		.disabled(hint != nil)
		.accessibilityAddTraits(chosen ? .isSelected : [])
	}

	var body: some View {
		let found = Microphone.find(voice.choice, in: voice.microphones)
		VStack(alignment: .leading, spacing: 0) {
			MenuLabel(text: "microphone")
			row("System default", chosen: voice.choice == nil, nil)
			ForEach(voice.microphones) { row($0.name, chosen: $0 == found, $0) }
			if voice.missing, let choice = voice.choice { row(choice.name, chosen: true, hint: "Not connected", choice) }
			Text(voice.missing ? "The system default records until it’s back." : "Remembered on this device.")
				.font(.ui(11.5)).foregroundStyle(Th.ink3).fixedSize(horizontal: false, vertical: true)
				.padding(.horizontal, 10).padding(.top, 8).padding(.bottom, 6)
		}
	}
}
