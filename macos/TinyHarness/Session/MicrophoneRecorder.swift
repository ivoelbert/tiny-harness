// Records mono 16 kHz samples from one microphone at a time, and can change it without losing what it heard.
// A Mac app picks a device for a capture session, because AVAudioRecorder only hears the system's default there.
// An iPhone has one audio session, which is told which input to prefer.
import AVFoundation

private let sampleRate = 16_000
private let limit = 120 * sampleRate * 2
private let format: [String: Any] = [
	AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: sampleRate, AVNumberOfChannelsKey: 1,
	AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
]
private let failed = APIError(message: "Couldn’t start recording. Check your microphone.")

#if os(macOS)
final class MicrophoneRecorder: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
	static let changes = [AVCaptureDevice.wasConnectedNotification, AVCaptureDevice.wasDisconnectedNotification]
	private let session = AVCaptureSession()
	private let output = AVCaptureAudioDataOutput()
	// Starting, changing, and stopping wait on the hardware, so they take turns away from the main thread.
	private let control = DispatchQueue(label: "dictation.control")
	private let lock = NSLock()
	private var device: AVCaptureDevice?
	private var samples = Data()
	private var level: Float = -160

	var inputs: [Microphone] {
		AVCaptureDevice.DiscoverySession(deviceTypes: [.microphone, .external], mediaType: .audio, position: .unspecified).devices.map(Self.describe)
	}
	var microphone: Microphone? { lock.withLock { device }.map(Self.describe) }
	var power: Float { lock.withLock { level } }
	var isRecording: Bool { lock.withLock { device?.isConnected == true && samples.count < limit } }

	private static func describe(_ device: AVCaptureDevice) -> Microphone { Microphone(id: device.uniqueID, name: device.localizedName) }

	// Nil is the system's default. A microphone that cannot be opened leaves the one before it recording.
	func use(_ microphone: Microphone?) async throws {
		try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
			control.async { done.resume(with: Result { try self.connect(microphone) }) }
		}
	}

	private func connect(_ microphone: Microphone?) throws {
		guard let next = microphone.map({ AVCaptureDevice(uniqueID: $0.id) }) ?? AVCaptureDevice.default(for: .audio) else { throw failed }
		let input = try AVCaptureDeviceInput(device: next)
		let before = session.inputs.first
		session.beginConfiguration()
		if let before { session.removeInput(before) }
		guard session.canAddInput(input) else {
			if let before { session.addInput(before) }
			session.commitConfiguration()
			throw failed
		}
		session.addInput(input)
		if session.outputs.isEmpty {
			output.audioSettings = format
			output.setSampleBufferDelegate(self, queue: DispatchQueue(label: "dictation.samples"))
			session.addOutput(output)
		}
		session.commitConfiguration()
		if !session.isRunning { session.startRunning() }
		guard session.isRunning else { throw failed }
		lock.withLock { device = next }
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
	@discardableResult
	func stop() -> Data {
		control.async { self.session.stopRunning() }
		return lock.withLock { samples }
	}
}
#else
@MainActor
final class MicrophoneRecorder {
	static let changes = [AVAudioSession.routeChangeNotification]
	private let audio = AVAudioSession.sharedInstance()
	private var recorder: AVAudioRecorder?
	private var file: URL?
	private var samples = Data()
	private var chosen: Microphone?
	private(set) var inputs: [Microphone] = []

	var microphone: Microphone? { audio.currentRoute.inputs.first.map(Self.describe) }
	var power: Float {
		recorder?.updateMeters()
		return recorder?.averagePower(forChannel: 0) ?? -160
	}
	var isRecording: Bool { recorder?.isRecording == true }

	private static func describe(_ port: AVAudioSessionPortDescription) -> Microphone { Microphone(id: port.uid, name: port.portName) }

	// Learns which microphones there are. The system lists a Bluetooth headset only with an option that also makes it
	// the default, so the session is not active meanwhile, and only a headset the person chose keeps the option.
	func list() throws {
		try audio.setCategory(.record, mode: .default, options: .allowBluetoothHFP)
		inputs = (audio.availableInputs ?? []).map(Self.describe)
	}

	// Nil is the system's default. A microphone that cannot be opened gives the recording back to the one before it.
	func use(_ microphone: Microphone?) async throws {
		let changing = recorder != nil
		keep()
		do {
			try open(microphone)
			chosen = microphone
		} catch {
			if changing { try? open(chosen) }
			throw error
		}
	}

	private func open(_ microphone: Microphone?) throws {
		try? audio.setActive(false)
		try list()
		let port = audio.availableInputs?.first { $0.uid == microphone?.id }
		if microphone != nil && port == nil { throw failed }
		if port?.portType != .bluetoothHFP { try audio.setCategory(.record, mode: .default) }
		try audio.setActive(true)
		try audio.setPreferredInput(port)
		let url = URL.temporaryDirectory.appending(path: UUID().uuidString + ".caf")
		file = url
		let next = try AVAudioRecorder(url: url, settings: format)
		next.isMeteringEnabled = true
		guard next.record(forDuration: Double(limit - samples.count) / Double(sampleRate * 2)) else { throw failed }
		recorder = next
	}

	// Moves what the recorder heard into memory and drops its temporary file.
	private func keep() {
		recorder?.stop()
		recorder = nil
		guard let file else { return }
		self.file = nil
		defer { try? FileManager.default.removeItem(at: file) }
		guard let audio = try? AVAudioFile(forReading: file, commonFormat: .pcmFormatInt16, interleaved: false), audio.length > 0,
			let buffer = AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: AVAudioFrameCount(audio.length)),
			(try? audio.read(into: buffer)) != nil, let channel = buffer.int16ChannelData else { return }
		samples.append(Data(bytes: channel[0], count: Int(buffer.frameLength) * 2).prefix(limit - samples.count))
	}

	// Lets go of the microphone and answers with what it heard.
	@discardableResult
	func stop() -> Data {
		keep()
		try? audio.setActive(false, options: .notifyOthersOnDeactivation)
		return samples
	}
}
#endif
