// The Mac opens the CLI's own browser sign-in. Closing the sheet closes the short-lived SSH tunnel.
import AppKit

@MainActor
enum CodexLogin {
	static func run(instance: String, cloudflare: Bool, opened: (URL) -> Void) async throws {
		#if DEBUG
		let environment = ProcessInfo.processInfo.environment
		if environment["TH_DEMO"] != nil {
			let state = environment["TH_DEMO_STATE"] ?? ""
			if state.contains("codex-cloudflare") && !cloudflare { throw CodexSignInError.cloudflare }
			opened(URL(string: "https://auth.openai.com/")!)
			try await Task.sleep(for: .seconds(2))
			return
		}
		#endif
		guard let helper = Bundle.main.url(forResource: "codex-login", withExtension: "mjs") else { throw CodexSignInError.failed }
		// Finder's PATH omits Homebrew, the Node installer and version managers.
		let home = FileManager.default.homeDirectoryForCurrentUser.path
		let nvm = "\(home)/.nvm/versions/node"
		let versions = (try? FileManager.default.contentsOfDirectory(atPath: nvm)) ?? []
		let paths = ["/opt/homebrew/bin", "/usr/local/bin", "\(home)/.volta/bin", "\(home)/.local/share/mise/shims"]
			+ versions.sorted { $0.localizedStandardCompare($1) == .orderedDescending }.map { "\(nvm)/\($0)/bin" }
		guard let bin = paths.first(where: { FileManager.default.isExecutableFile(atPath: $0 + "/node") && FileManager.default.isExecutableFile(atPath: $0 + "/npx") }) else { throw CodexSignInError.node }
		let process = Process()
		process.executableURL = URL(fileURLWithPath: bin + "/node")
		process.arguments = [helper.path, instance] + (cloudflare ? ["login"] : [])
		process.currentDirectoryURL = URL(fileURLWithPath: "/")
		process.environment = ["HOME": home, "PATH": "\(bin):/usr/bin:/bin:/usr/sbin:/sbin"]
		let output = Pipe()
		process.standardInput = Pipe()
		process.standardOutput = output
		process.standardError = FileHandle.nullDevice
		try process.run()
		defer { if process.isRunning { process.terminate() } }
		try await withTaskCancellationHandler {
			for try await line in output.fileHandleForReading.bytes.lines {
				try Task.checkCancellation()
				if line == "done" { NSApp.activate(); return }
				if let issue = CodexSignInError(rawValue: line) { throw issue }
				guard line.hasPrefix("https://auth.openai.com/oauth/authorize?"),
					let url = URL(string: line), NSWorkspace.shared.open(url) else { throw CodexSignInError.failed }
				opened(url)
			}
			throw CodexSignInError.failed
		} onCancel: {
			if process.isRunning { process.terminate() }
		}
	}
}
