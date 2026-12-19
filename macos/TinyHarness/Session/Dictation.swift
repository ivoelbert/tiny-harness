import AVFoundation
import SwiftUI

// Only the visible composer owns the microphone. Drop the temporary file
// before uploading, retaining just the samples for a retry.
@MainActor @Observable
final class Dictation {
	enum Phase { case idle, permission, recording, transcribing, retry }
	private(set) var phase = Phase.idle
	private(set) var seconds = 120
	@ObservationIgnored private var task: Task<Void, Never>?
	@ObservationIgnored private weak var owner: SessionModel?
	@ObservationIgnored private var recorder: AVAudioRecorder?
	@ObservationIgnored private var file: URL?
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
					try start()
					seconds = 120
					phase = .recording
					while !Task.isCancelled {
						try await Task.sleep(for: .milliseconds(250))
						guard let recorder else { return }
						seconds = max(0, 120 - Int(recorder.currentTime))
						if seconds == 0 || !recorder.isRecording {
							finish(in: app)
							return
						}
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

	private func start() throws {
		#if os(iOS)
		let audio = AVAudioSession.sharedInstance()
		try audio.setCategory(.record, mode: .default)
		try audio.setActive(true)
		#endif
		let url = URL.temporaryDirectory.appending(path: UUID().uuidString + ".caf")
		file = url
		let microphone = try AVAudioRecorder(url: url, settings: [
			AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1,
			AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
		])
		recorder = microphone
		guard microphone.record(forDuration: 120) else { throw APIError(message: "Couldn’t start recording. Check your microphone.") }
	}

	private func clearRecording() {
		recorder?.stop()
		recorder = nil
		if let file {
			try? FileManager.default.removeItem(at: file)
			self.file = nil
		}
		#if os(iOS)
		try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
		#endif
	}

	func cancel() {
		task?.cancel()
		task = nil
		if phase == .recording || file != nil { clearRecording() }
		samples = nil
		owner?.dictating = false
		owner = nil
		phase = .idle
	}

	private func finish(in app: AppModel) {
		task?.cancel()
		recorder?.stop()
		guard let file else { return cancel() }
		do {
			let audio = try AVAudioFile(forReading: file, commonFormat: .pcmFormatInt16, interleaved: false)
			guard audio.length > 0, let buffer = AVAudioPCMBuffer(pcmFormat: audio.processingFormat,
				frameCapacity: AVAudioFrameCount(min(audio.length, 120 * 16_000))) else {
				throw APIError(message: "No audio recorded. Try again.")
			}
			try audio.read(into: buffer, frameCount: buffer.frameCapacity)
			guard let channel = buffer.int16ChannelData else { throw APIError(message: "Couldn’t read the recording.") }
			samples = Data(bytes: channel[0], count: Int(buffer.frameLength) * 2)
			clearRecording()
			transcribe(in: app)
		} catch {
			cancel()
			app.report(error)
		}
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
