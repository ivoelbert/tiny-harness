import AVFoundation
import SwiftUI

// Only the visible composer owns the microphone. Drop the temporary file
// before uploading, retaining just the samples for a retry.
@MainActor @Observable
final class Dictation {
	enum Phase { case idle, permission, recording, transcribing, retry }
	private(set) var phase = Phase.idle
	private(set) var levels: [CGFloat] = []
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
					phase = .recording
					while !Task.isCancelled {
						try await Task.sleep(for: .milliseconds(40))
						guard let recorder else { return }
						if !recorder.isRecording {
							finish(in: app)
							return
						}
						recorder.updateMeters()
						let db = CGFloat(recorder.averagePower(forChannel: 0))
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
		microphone.isMeteringEnabled = true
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
		levels.removeAll()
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
