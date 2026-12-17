// Updates come from the repository's GitHub releases. Every push to main that changes the app publishes one, tagged
// mac-<build> (.github/workflows/mac.yml). The app looks for a newer build periodically and when it comes forward, and
// when the person asks, it puts the new build where it is and opens it again.
import AppKit
import Foundation

private let releases = URL(string: "https://github.com/ivoelbert/tiny-harness/releases")!

@MainActor @Observable
final class Updater {
	enum State: Equatable { case current, available(URL), downloading(Progress), installing }

	private(set) var state = State.current
	@ObservationIgnored private var lastCheck: ContinuousClock.Instant?
	@ObservationIgnored private var checking = false

	static let build = Int(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") ?? 0

	func watch() async {
		while !Task.isCancelled {
			await check()
			try? await Task.sleep(for: .seconds(30))
		}
	}

	func check() async {
		switch state {
		case .current, .available: break
		case .downloading, .installing: return
		}
		// Launch, the timer and switching apps can all ask at once.
		guard !checking else { return }
		if let lastCheck, lastCheck.duration(to: .now) < .seconds(5) { return }
		lastCheck = .now
		#if DEBUG
		if ProcessInfo.processInfo.environment["TH_DEMO_UPDATE"] != nil { state = .available(releases) }
		#else
		// GitHub redirects latest to the published tag. HEAD gets just the headers and avoids the REST API's
		// 60 requests per hour per IP. Pin the download to that tag even if another release lands before the click.
		checking = true
		defer { checking = false }
		let before = state
		var request = URLRequest(url: releases.appending(path: "latest"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 10)
		request.httpMethod = "HEAD"
		guard let (_, response) = try? await URLSession.shared.data(for: request), (response as? HTTPURLResponse)?.statusCode == 200,
		      let tag = response.url?.lastPathComponent, tag.hasPrefix("mac-"),
		      let build = Int(tag.dropFirst(4)), build > Self.build, state == before else { return }
		let download = releases.appending(path: "download/\(tag)/tiny-harness-arm64.dmg")
		guard before != .available(download) else { return }
		request.url = download
		guard let (_, asset) = try? await URLSession.shared.data(for: request), (asset as? HTTPURLResponse)?.statusCode == 200,
		      state == before else { return }
		state = .available(download)
		#endif
	}

	// Returns false when the app could not replace itself, such as when it runs from the disk image. The person then
	// gets the new build in their browser instead.
	func install() async -> Bool {
		guard case .available(let download) = state else { return true }
		let transfer = Download()
		state = .downloading(transfer.progress)
		#if DEBUG
		// The demo shows both phases without replacing the debug build.
		for percent in 1...100 {
			try? await Task.sleep(for: .milliseconds(40))
			transfer.progress.completedUnitCount = Int64(percent)
		}
		state = .installing
		try? await Task.sleep(for: .seconds(2))
		state = .available(download)
		return true
		#else
		do {
			let (image, response) = try await URLSession.shared.download(from: download, delegate: transfer)
			defer { try? FileManager.default.removeItem(at: image) }
			guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failed() }
			state = .installing
			try await Self.replace(Bundle.main.bundleURL, with: image)
		} catch {
			state = .available(download)
			NSWorkspace.shared.open(download)
			return false
		}
		// Opens the new build once this one has quit.
		let reopen = Process()
		reopen.executableURL = URL(fileURLWithPath: "/bin/sh")
		reopen.arguments = ["-c", "while kill -0 \(ProcessInfo.processInfo.processIdentifier) 2>/dev/null; do sleep 0.2; done; /usr/bin/open \"$0\"", Bundle.main.bundleURL.path]
		try? reopen.run()
		NSApp.terminate(nil)
		return true
		#endif
	}

	struct Failed: Error {}

	// The async download API owns the task. Follow its progress through redirects to GitHub's file server.
	private final class Download: NSObject, URLSessionTaskDelegate {
		let progress = Progress(totalUnitCount: 100)

		func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) {
			progress.addChild(task.progress, withPendingUnitCount: progress.totalUnitCount)
		}
	}

	// Checks that the disk image holds this app, and swaps the new app in for this one in one step, so a
	// failure leaves the old app as it was. A download made by the app itself is not quarantined, so the new build
	// opens without asking again.
	nonisolated private static func replace(_ app: URL, with image: URL) async throws {
		let mount = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
		try run("/usr/bin/hdiutil", "attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount.path, image.path)
		defer { try? run("/usr/bin/hdiutil", "detach", "-force", mount.path) }
		let fresh = mount.appending(path: "tiny-harness.app")
		guard let id = Bundle(url: fresh)?.bundleIdentifier, id == Bundle.main.bundleIdentifier else { throw Failed() }
		let staged = try FileManager.default.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: app, create: true)
			.appending(path: app.lastPathComponent)
		try run("/usr/bin/ditto", fresh.path, staged.path)
		_ = try FileManager.default.replaceItemAt(app, withItemAt: staged)
	}

	nonisolated private static func run(_ tool: String, _ arguments: String...) throws {
		let process = Process()
		process.executableURL = URL(fileURLWithPath: tool)
		process.arguments = arguments
		process.standardOutput = FileHandle.nullDevice
		process.standardError = FileHandle.nullDevice
		try process.run()
		process.waitUntilExit()
		guard process.terminationStatus == 0 else { throw Failed() }
	}
}
