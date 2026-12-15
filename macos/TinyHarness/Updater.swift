// Updates come from the repository's GitHub releases. Every push to main that changes the app publishes one, tagged
// mac-<build> (.github/workflows/mac.yml). The app looks for a newer build when it opens and every few hours after, and
// when the person asks, it puts the new build where it is and opens it again.
import AppKit
import Foundation

let LATEST_RELEASE = URL(string: "https://api.github.com/repos/ivoelbert/tiny-harness/releases/latest")!

@MainActor @Observable
final class Updater {
	enum State { case current, available, installing }

	var state = State.current
	@ObservationIgnored private var download: URL?

	static let build = Int(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") ?? 0

	func watch() async {
		#if DEBUG
		// A debug build is never one of the releases. TH_DEMO_UPDATE shows what an update looks like.
		if ProcessInfo.processInfo.environment["TH_DEMO_UPDATE"] != nil { state = .available }
		return
		#else
		while !Task.isCancelled {
			await check()
			try? await Task.sleep(for: .seconds(4 * 60 * 60))
		}
		#endif
	}

	private func check() async {
		struct Release: Decodable {
			struct Asset: Decodable { let name: String; let browser_download_url: URL }
			let tag_name: String
			let assets: [Asset]
		}
		var request = URLRequest(url: LATEST_RELEASE)
		request.setValue("application/vnd.github+json", forHTTPHeaderField: "accept")
		guard state == .current,
		      let (data, response) = try? await URLSession.shared.data(for: request), (response as? HTTPURLResponse)?.statusCode == 200,
		      let release = try? JSONDecoder().decode(Release.self, from: data), release.tag_name.hasPrefix("mac-"),
		      let build = Int(release.tag_name.dropFirst(4)), build > Self.build,
		      let asset = release.assets.first(where: { $0.name == "tiny-harness.dmg" }) else { return }
		download = asset.browser_download_url
		state = .available
	}

	// Returns false when the app could not replace itself, such as when it runs from the disk image. The person then
	// gets the new build in their browser instead.
	func install() async -> Bool {
		guard state == .available, let download else { return false }
		state = .installing
		do {
			try await Self.replace(Bundle.main.bundleURL, with: download)
		} catch {
			state = .available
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
	}

	struct Failed: Error {}

	// Downloads the disk image, checks that it holds this app, and swaps the new app in for this one in one step, so a
	// failure leaves the old app as it was. A download made by the app itself is not quarantined, so the new build
	// opens without asking again.
	nonisolated private static func replace(_ app: URL, with download: URL) async throws {
		let (image, response) = try await URLSession.shared.download(from: download)
		defer { try? FileManager.default.removeItem(at: image) }
		guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw Failed() }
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
