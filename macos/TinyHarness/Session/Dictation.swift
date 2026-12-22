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
	@ObservationIgnored private var recorder: MicrophoneRecorder?
	@ObservationIgnored private var samples: Data?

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
					let recorder = MicrophoneRecorder()
					self.recorder = recorder
					try await recorder.start(app.microphone)
					guard !Task.isCancelled else { return }
					phase = .recording
					while !Task.isCancelled {
						try await Task.sleep(for: .milliseconds(40))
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

	func cancel() {
		task?.cancel()
		task = nil
		_ = recorder?.stop()
		recorder = nil
		samples = nil
		levels.removeAll()
		owner?.dictating = false
		owner = nil
		phase = .idle
	}

	private func finish(in app: AppModel) {
		task?.cancel()
		guard let heard = recorder?.stop(), !heard.isEmpty else {
			cancel()
			return app.report("No audio recorded. Try again.")
		}
		recorder = nil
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
