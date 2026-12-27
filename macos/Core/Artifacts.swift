// Artifacts: the pages an agent published, each with its own link that always shows the latest version (src/artifacts.ts).
// This holds the account's list, who can open each one, and the one that is open with its versions. The page itself is
// a stranger's: it carries the policy that keeps it off the network, and the views show it in a web view of its own
// (Session/PageWeb.swift).
import CoreGraphics
import Foundation
import ImageIO
import Observation

struct Artifact: Decodable, Identifiable, Equatable {
	struct Version: Decodable, Identifiable, Equatable {
		let version: Int
		let at: Double
		var id: Int { version }
	}
	// Who can open it, from the most people to the fewest.
	enum Audience: String { case everyone = "Public", project = "Shared", person = "Private" }

	let id: String
	var title: String
	let version: Int
	let updatedAt: Double
	let projectId: String?
	// The session that published it. Nil once it is gone, and for someone who can't open it.
	let session: String?
	var shared: Bool
	// Its project sees it because the session is shared, whatever its own switch says.
	let withSession: Bool
	let url: String
	// The link that opens without signing in, once the person made one.
	var publicUrl: String?
	// Whose it is, when a coworker shared it.
	let owner: Person?
	// Only one read by itself has them, the newest first.
	var versions: [Version]?

	// What a person can change.
	mutating func take(_ other: Artifact) {
		title = other.title
		shared = other.shared
		publicUrl = other.publicUrl
	}

	var audience: Audience { publicUrl != nil ? .everyone : shared || withSession ? .project : .person }
}

// A version of an artifact as the conversation that published it shows it.
struct ArtifactInfo: Equatable {
	let id: String
	let version: Int
	let title: String

	init(id: String, version: Int, title: String) {
		self.id = id
		self.version = version
		self.title = title
	}

	init(_ artifact: Artifact) { self.init(id: artifact.id, version: artifact.version, title: artifact.title) }

	init?(_ event: [String: Any]) {
		guard let id = event["artifact"] as? String, let version = event["version"] as? Int, let title = event["title"] as? String else { return nil }
		self.init(id: id, version: version, title: title)
	}
}

@MainActor @Observable
final class Artifacts {
	// Nil until the first answer.
	private(set) var all: [Artifact]?
	// Why there is no list yet. The place reads it again by itself, so a later failure keeps what is on show.
	private(set) var failed: String?
	var filter = Schedules.Filter.all
	// Deleted here, so no screen goes back to one.
	private(set) var deleted: Set<String> = []
	// Waiting for the Worker to answer a change.
	private(set) var changing: Set<String> = []

	@ObservationIgnored private unowned let app: AppModel
	@ObservationIgnored private var pages: [String: ArtifactPage] = [:]
	@ObservationIgnored private var request = 0
	// Pictures by artifact and version. A published version never changes, so neither does its picture.
	@ObservationIgnored private let pictures = NSCache<NSString, CGImage>()

	init(app: AppModel) {
		self.app = app
		pictures.countLimit = 120
	}

	func reset() {
		request += 1
		all = nil
		failed = nil
		filter = .all
		deleted = []
		changing = []
		pages = [:]
		pictures.removeAllObjects()
	}

	var shown: [Artifact]? {
		all?.filter {
			switch filter {
			case .all: true
			case .none: $0.projectId == nil
			case .project(let id): $0.projectId == id
			}
		}
	}

	func load() async {
		request += 1
		let mine = request
		do {
			let listed: [Artifact] = try await app.both("/artifacts", "/artifacts?shared=1")
			guard mine == request else { return }
			let sorted = listed.sorted { $0.updatedAt > $1.updatedAt }
			if sorted != all { all = sorted }
			failed = nil
		} catch {
			guard mine == request, !(error is SignedOut), !Task.isCancelled else { return }
			if all == nil { failed = error.localizedDescription }
		}
	}

	// The open artifact. It is kept, so coming back to one shows it at once.
	func page(_ id: String) -> ArtifactPage {
		if let page = pages[id] { return page }
		let page = ArtifactPage(id: id, artifact: all?.first { $0.id == id }, app: app)
		pages[id] = page
		return page
	}

	func known(_ id: String) -> Artifact? { pages[id]?.artifact ?? all?.first { $0.id == id } }

	func cached(_ info: ArtifactInfo) -> CGImage? { pictures.object(forKey: "\(info.id) \(info.version)" as NSString) }

	func picture(_ info: ArtifactInfo) async -> CGImage? {
		if let known = cached(info) { return known }
		guard let data = try? await app.api.call("GET", "/artifacts/\(info.id)/preview?version=\(info.version)"),
		      let source = CGImageSourceCreateWithData(data as CFData, nil),
		      let image = CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary) else { return nil }
		pictures.setObject(image, forKey: "\(info.id) \(info.version)" as NSString)
		return image
	}

	// ---- What the person changes ----

	func share(_ id: String, _ on: Bool) async { await change(id, ["shared": on]) { $0.shared = on } }

	// Only the Worker can make the address, so the switch waits for it.
	func publish(_ id: String, _ on: Bool) async { await change(id, ["public": on]) { if !on { $0.publicUrl = nil } } }

	func rename(_ id: String, to text: String) async {
		let title = String(text.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(80))
		guard !title.isEmpty, title != known(id)?.title else { return }
		await change(id, ["title": title]) { $0.title = title }
	}

	// A change shows at once and is taken back if the Worker refuses it.
	private func change(_ id: String, _ body: [String: Any], now edit: (inout Artifact) -> Void) async {
		guard let before = known(id), changing.insert(id).inserted else { return }
		defer { changing.remove(id) }
		update(id, edit)
		do {
			let saved = try JSONDecoder().decode(Artifact.self, from: try await app.api.call("PATCH", "/artifacts/\(id)", body))
			update(id) { $0.take(saved) }
		} catch {
			update(id) { $0.take(before) }
			app.report(error)
		}
	}

	// An answer already on its way was written before this, so it no longer counts.
	private func update(_ id: String, _ edit: (inout Artifact) -> Void) {
		request += 1
		if let index = all?.firstIndex(where: { $0.id == id }) { edit(&all![index]) }
		pages[id]?.update(edit)
	}

	func delete(_ artifact: Artifact) async {
		let count = artifact.versions?.count ?? 1
		let sure = await Platform.confirm(Question(
			title: "Delete “\(artifact.title)”?",
			message: "\(count > 1 ? "It and its \(count) versions are" : "It is") deleted\(artifact.publicUrl == nil ? "" : ", and its public link stops working"). This cannot be undone.",
			confirm: "Delete Artifact"
		))
		guard sure else { return }
		do { try await app.api.call("DELETE", "/artifacts/\(artifact.id)") } catch { return app.report(error) }
		request += 1
		all?.removeAll { $0.id == artifact.id }
		pages[artifact.id] = nil
		app.left(artifact: artifact.id)
		deleted.insert(artifact.id)
	}
}

// One artifact as it is read: the version on show, and what else there is.
@MainActor @Observable
final class ArtifactPage {
	let id: String
	private(set) var artifact: Artifact?
	// The version on show and its page, which change together.
	private(set) var shown: Int?
	private(set) var html: String?
	private(set) var failed: String?
	// It was deleted, or is no longer shared with this person, so there is nothing to try again.
	private(set) var gone = false
	// The earlier version the person chose. Without one, the page is the latest.
	private var chosen: Int?
	// Counts each time the person came here from a card, the place or a link, which reads it again.
	private(set) var visits = 0
	// Someone who just came sees the latest at once, not an offer of it.
	@ObservationIgnored private var arriving = true

	@ObservationIgnored private unowned let app: AppModel
	@ObservationIgnored private var request = 0
	@ObservationIgnored private var reading = 0

	fileprivate init(id: String, artifact: Artifact?, app: AppModel) {
		self.id = id
		self.artifact = artifact
		self.app = app
	}

	// A page someone is reading stays as it is until they ask for the new one.
	var newer: Int? {
		guard chosen == nil, let shown, let latest = artifact?.version, latest > shown else { return nil }
		return latest
	}

	fileprivate func update(_ edit: (inout Artifact) -> Void) {
		request += 1
		if artifact != nil { edit(&artifact!) }
	}

	// Coming to it, from a card or a link, shows the latest, or the version the link names.
	func open(_ version: Int?) {
		chosen = version
		arriving = true
		visits += 1
	}

	func refresh() async {
		request += 1
		let mine = request
		do {
			let fresh = try await app.api.get("/artifacts/\(id)", as: Artifact.self)
			guard mine == request else { return }
			if fresh != artifact { artifact = fresh }
			failed = nil
			gone = false
			if chosen == fresh.version || !(fresh.versions ?? []).contains(where: { $0.version == chosen }) { chosen = nil }
			let wanted = chosen ?? fresh.version
			if shown == nil || (arriving && shown != wanted) { await read(wanted) }
			arriving = false
		} catch {
			guard mine == request, !(error is SignedOut), !Task.isCancelled else { return }
			gone = (error as? APIError)?.status == 404
			// A lost connection leaves the page that is already open.
			guard gone || html == nil else { return }
			if gone { (artifact, shown, html) = (nil, nil, nil) }
			failed = error.localizedDescription
		}
	}

	func show(_ version: Int) async {
		chosen = version == artifact?.version ? nil : version
		guard version != shown else { return }
		await read(version)
	}

	// The page on show stays until the next one is here.
	private func read(_ version: Int) async {
		reading += 1
		let mine = reading
		do {
			let page = String(decoding: try await app.api.call("GET", "/artifacts/\(id)/page?version=\(version)"), as: UTF8.self)
			guard mine == reading else { return }
			(shown, html, failed) = (version, page, nil)
		} catch {
			guard mine == reading, !(error is SignedOut), !Task.isCancelled else { return }
			if html == nil { failed = error.localizedDescription } else { app.report(error) }
		}
	}
}
