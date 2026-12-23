// Records mono 16 kHz samples from the microphone chosen in Settings, or from the system's default while there is none
// or it is not connected. A Mac app picks a device for a capture session, because AVAudioRecorder only hears the
// system's default there. An iPhone has one audio session, which is told which input to prefer.
import AVFoundation
import Combine

private let sampleRate = 16_000
private let limit = 120 * sampleRate * 2
private let format: [String: Any] = [
	AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: sampleRate, AVNumberOfChannelsKey: 1,
	AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
]
private let failed = APIError(message: "Couldn’t start recording. Check your microphone.")

#if os(macOS)
final class MicrophoneRecorder: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
	// A microphone came or went.
	static let changes = NotificationCenter.default.publisher(for: AVCaptureDevice.wasConnectedNotification)
		.merge(with: NotificationCenter.default.publisher(for: AVCaptureDevice.wasDisconnectedNotification))
		.receive(on: RunLoop.main).eraseToAnyPublisher()
	private let session = AVCaptureSession()
	private let output = AVCaptureAudioDataOutput()
	// Starting and stopping wait on the hardware, so they take turns away from the main thread.
	private let control = DispatchQueue(label: "dictation.control")
	private let lock = NSLock()
	private var device: AVCaptureDevice?
	private var samples = Data()
	private var level: Float = -160

	static var inputs: [Microphone] {
		AVCaptureDevice.DiscoverySession(deviceTypes: [.microphone, .external], mediaType: .audio, position: .unspecified).devices
			.map { Microphone(id: $0.uniqueID, name: $0.localizedName) }
	}
	var power: Float { lock.withLock { level } }
	var isRecording: Bool { lock.withLock { device?.isConnected == true && samples.count < limit } }

	func start(_ saved: Microphone?) async throws {
		try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
			control.async { done.resume(with: Result { try self.connect(saved) }) }
		}
	}

	private func connect(_ saved: Microphone?) throws {
		let chosen = Microphone.find(saved, in: Self.inputs).flatMap { AVCaptureDevice(uniqueID: $0.id) }
		guard let device = chosen ?? AVCaptureDevice.default(for: .audio) else { throw failed }
		let input = try AVCaptureDeviceInput(device: device)
		guard session.canAddInput(input) else { throw failed }
		session.addInput(input)
		output.audioSettings = format
		output.setSampleBufferDelegate(self, queue: DispatchQueue(label: "dictation.samples"))
		session.addOutput(output)
		session.startRunning()
		guard session.isRunning else { throw failed }
		lock.withLock { self.device = device }
	}

	func captureOutput(_ output: AVCaptureOutput, didOutput buffer: CMSampleBuffer, from connection: AVCaptureConnection) {
		guard let block = buffer.dataBuffer, let bytes = try? block.dataBytes(), !bytes.isEmpty else { return }
		let sum = bytes.withUnsafeBytes { raw in
			raw.bindMemory(to: Int16.self).reduce(Float(0)) { $0 + pow(Float($1) / 32768, 2) }
		}
		lock.withLock {
			level = max(-160, 10 * log10(sum / Float(bytes.count / 2)))
			samples.append(bytes.prefix(limit - samples.count))
		}
	}

	// Lets go of the microphone and answers with what it heard.
	func stop() -> Data {
		control.async { self.session.stopRunning() }
		return lock.withLock { samples }
	}
}
#else
@MainActor
final class MicrophoneRecorder {
	// A microphone came or went. Listing them can change the route too, which must not list them again.
	static let changes = NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification)
		.filter { change in
			let reason = (change.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt).flatMap(AVAudioSession.RouteChangeReason.init)
			return reason == .newDeviceAvailable || reason == .oldDeviceUnavailable
		}
		.receive(on: RunLoop.main).eraseToAnyPublisher()
	private static var audio: AVAudioSession { .sharedInstance() }
	private var recorder: AVAudioRecorder?
	private var file: URL?

	// The system lists a Bluetooth headset only with an option that also makes it the default, so the session, which
	// is not active meanwhile, gets its own options back.
	private static var ports: [AVAudioSessionPortDescription] {
		let before = (audio.category, audio.mode, audio.categoryOptions)
		try? audio.setCategory(.record, mode: .default, options: .allowBluetoothHFP)
		defer { try? audio.setCategory(before.0, mode: before.1, options: before.2) }
		return audio.availableInputs ?? []
	}
	private static func describe(_ port: AVAudioSessionPortDescription) -> Microphone { Microphone(id: port.uid, name: port.portName) }

	static var inputs: [Microphone] { ports.map(describe) }
	var power: Float {
		recorder?.updateMeters()
		return recorder?.averagePower(forChannel: 0) ?? -160
	}
	var isRecording: Bool { recorder?.isRecording == true }

	func start(_ saved: Microphone?) async throws {
		let audio = Self.audio
		let ports = Self.ports
		let chosen = Microphone.find(saved, in: ports.map(Self.describe))
		let port = ports.first { $0.uid == chosen?.id }
		try audio.setCategory(.record, mode: .default, options: port?.portType == .bluetoothHFP ? .allowBluetoothHFP : [])
		try audio.setActive(true)
		try audio.setPreferredInput(port)
		let url = URL.temporaryDirectory.appending(path: UUID().uuidString + ".caf")
		file = url
		let recorder = try AVAudioRecorder(url: url, settings: format)
		self.recorder = recorder
		recorder.isMeteringEnabled = true
		guard recorder.record(forDuration: 120) else { throw failed }
	}

	// Lets go of the microphone, drops the temporary file, and answers with what it heard.
	func stop() -> Data {
		recorder?.stop()
		recorder = nil
		try? Self.audio.setActive(false, options: .notifyOthersOnDeactivation)
		guard let file else { return Data() }
		self.file = nil
		defer { try? FileManager.default.removeItem(at: file) }
		guard let audio = try? AVAudioFile(forReading: file, commonFormat: .pcmFormatInt16, interleaved: false), audio.length > 0,
			let buffer = AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: AVAudioFrameCount(audio.length)),
			(try? audio.read(into: buffer)) != nil, let channel = buffer.int16ChannelData else { return Data() }
		return Data(bytes: channel[0], count: Int(buffer.frameLength) * 2).prefix(limit)
	}
}
#endif
