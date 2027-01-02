// One session as the app shows it: its stored events, read from the same stream the page reads, turned into the
// transcript's items. Everything shown comes from the session's event log, so this window, the page, and a second
// device show the same. The rules for what becomes an item follow public/transcript.js.
import CoreGraphics
import Foundation
import ImageIO
import Observation

// A picture in the conversation, as the bytes it arrived in and its size in pixels.
struct Picture: Identifiable, Equatable {
	let id = UUID()
	let data: Data
	let size: CGSize

	// A picture never changes, so two with one id are the same without comparing their bytes.
	static func == (a: Picture, b: Picture) -> Bool { a.id == b.id }
}

struct Call: Identifiable, Equatable {
	let id: Int
	var tool: String
	var arguments: String
	var ms: Double
	var ok: Bool
	var error: String?
}

// A thread the agent started, wrote to again, or deleted, as its row of the steps card names it.
struct ThreadLink: Identifiable, Equatable {
	let id: Int
	var thread: String
	var name: String
	var again: Bool
	var deleted: Bool
}

// One row of a steps card: a command the agent ran, a run of calls to one MCP server, or a run of threads it started.
struct Step: Identifiable, Equatable {
	enum Kind { case command, mcp, threads }
	let id: Int
	var kind: Kind
	var title: String
	// What was called or which threads, beside the title. A command has none: it shows in the open step.
	var detail: String?
	var mono = false
	var command = ""
	var output: String?
	var running = false
	var failed = false
	var meta = ""
	var pictures: [Picture] = []
	var started: Double?
	// When it began by this device's clock, which may differ from the server's.
	var since: Date?
	var server = ""
	var calls: [Call] = []
	var threads: [ThreadLink] = []
}

// Items and what they hold are Equatable so the transcript can tell which rows changed and draw only those.
struct Item: Identifiable, Equatable {
	enum Kind { case user, reply, thought, steps, note, divider, problem, end, stopped, proposal, secret, macRequest, connection, approval, tool, artifact, preview, flow }
	let id: Int
	var kind: Kind
	var files: [ReplyFile] = []
	var text = ""
	var meta = ""
	var previews: [Picture] = []
	var followupId: String?
	var steps: [Step] = []
	// The agent is still on this run of steps and may add to it.
	var working = false
	// A successful turn ends before its disk necessarily finishes saving.
	var turn: Int?
	var savedUntil: Date?
	var forkTurn: Int? { if let savedUntil, savedUntil > Date() { turn } else { nil } }
	// The schedule the agent proposed here, which the person answers on its card (Schedules.swift).
	var proposal: ProposalInfo?
	var secret: SecretRequest?
	var connection: ConnectionRequest?
	var approval: ApprovalRequest?
	var macRequest: MacRequest?
	var tool: ToolProposal?
	var artifact: ArtifactInfo?
	var preview: PreviewInfo?
	// What a workflow's run adds between its steps (Workflows.swift).
	var flow: FlowPart?
	// Set when it went to people and not to the agent. `asked` is the line under it once the agent was asked too, which
	// `canAsk` offers on the person's own while nobody has said anything since.
	struct Chat: Equatable { var asked: String; var canAsk: Bool }
	var chat: Chat?
	// The people it went to, whom its text names. On the end of a turn, those its answer told.
	var to: [Addressee] = []
	// Someone else in the project wrote it.
	var theirs = false
	// Messages between a session and a thread are not the person's, so they are not set in their blue.
	var fromAgent = false
	// The model and effort it went out with. When the message before it had the same, they go without saying.
	var choice = ""
	var usual = false
	// Arrived while the person watched, so it animates in. History drawn while the session loads appears whole.
	var fresh = false

	// Count calls, not their rows: several calls to one server can share a row or straddle a command.
	// While the agent works on them, the line also names the last command. It keeps that name until the next command
	// starts, so it doesn't flicker between two. `since` is when the command that runs began.
	var activity: (label: String, running: Bool, since: Date?) {
		let commands = steps.filter { $0.kind == .command }
		let servers = steps.filter { $0.kind == .mcp }
		let calls = servers.flatMap(\.calls)
		let active = commands.last(where: \.running)
		let running = working || active != nil
		var parts: [String] = []
		if !commands.isEmpty { parts.append(Words.plural(commands.count, "command")) }
		if let first = servers.first {
			let single = servers.allSatisfy { $0.server == first.server }
			let reads = calls.allSatisfy { $0.tool.hasPrefix("read_") || $0.tool.hasPrefix("\(first.server)_read_") }
			let word = single ? first.title + (reads ? " read" : " call") : "call"
			parts.append(Words.plural(calls.count, word))
		}
		let threads = Set(steps.flatMap(\.threads).map(\.thread))
		if !threads.isEmpty { parts.append(Words.plural(threads.count, "thread")) }
		if running, let named = active ?? commands.last, !named.mono { parts.append(named.title) }
		return (parts.joined(separator: " · "), running, active?.since)
	}
}

// The Worker chooses which efforts to offer and in what order. These are only the words on their controls.
typealias EffortOption = (value: String, label: String, name: String, hint: String)
private let effortLabels: [EffortOption] = [
	("low", "Low", "Low", "Quick answers with little thinking."),
	("medium", "Med", "Medium", "Some thinking before each step."),
	("high", "High", "High", "Thorough. A good default."),
	("xhigh", "XHigh", "Extra high", "More thinking for hard problems."),
	("max", "Max", "Max", "As much thinking as it needs. Slowest."),
]

func effortOption(_ value: String) -> EffortOption {
	effortLabels.first { $0.value == value } ?? (value, value.capitalized, value.capitalized, "")
}

extension ModelProvider {
	// Max means the highest effort the plan offers. Otherwise prefer High when the old level isn't available.
	func adjustedEffort(_ effort: String) -> String {
		if efforts.contains(effort) { return effort }
		if effort == "max", let highest = efforts.last { return highest }
		return efforts.contains("high") ? "high" : efforts.first ?? effort
	}
}

@MainActor @Observable
final class SessionModel {
	var id: String?
	var projectId: String?
	var items: [Item] = []
	// The cards of the artifacts this turn published, by artifact.
	@ObservationIgnored private var published: [String: Int] = [:]
	@ObservationIgnored private var submittingFollowup: String?
	// The reply being written, as the transcript shows it. Words arrive faster than the screen draws, and each change
	// here lays the reply out again, so `written` takes every word and `live` follows it about 30 times a second.
	var live = ""
	@ObservationIgnored private var written = ""
	@ObservationIgnored private var liveAt = Date.distantPast
	@ObservationIgnored private var liveTask: Task<Void, Never>?
	var running = false
	var startedAt: Date?
	var status = "Working"
	// A session is ready once its history is drawn: until then the transcript waits off screen, so it appears whole.
	var ready: Bool
	var sending = false
	var stopping = false
	enum MacState: String { case starting, ready }
	private(set) var mac: MacState? {
		// A late confirmation or DELETE response must not stop or hide a replacement Mac.
		didSet { if mac == nil { macStop = nil } }
	}
	// The app its Mac shows now (Preview.swift).
	private(set) var preview: PreviewInfo?
	var previewClosed = false
	private var macStop: UUID?
	var stoppingMac: Bool { macStop != nil }
	private(set) var forking: Int?
	var started = false
	var draft = ""
	var dictating = false
	var draftImages: [PastedImage] = []
	@ObservationIgnored private var sendingImages = 0
	var model: String
	// A choice in the composer follows the draft; a project's default stays in the project.
	var choseModel = false
	private var preferredEffort: String
	var effort: String {
		get { provider?.adjustedEffort(preferredEffort) ?? preferredEffort }
		set { preferredEffort = newValue }
	}
	var setup: (repo: String, branch: String)?
	// What GET /sessions/<id> adds to the starting point: the project whose connections it uses, and its instructions.
	var scope: String?
	var instructions: String?
	// The branch could not be checked out; the dock says why and offers to change it or retry.
	var checkoutError: String?
	// Where the reader left the transcript, when not at the newest output, so coming back shows the same place: an
	// item, and where its top edge stood in the view. An item and not a distance, because a transcript draws only
	// the rows near the screen and can only estimate how tall the rest are.
	@ObservationIgnored var readingAt: (item: Int, top: CGFloat)?
	// The thoughts and steps the reader opened, by id. Kept here and not in their rows, because a row that scrolls
	// far off screen is discarded and would come back closed.
	var unfolded: Set<Int> = []
	var error: String?

	@ObservationIgnored weak var app: AppModel?
	@ObservationIgnored var lastSeq = 0
	@ObservationIgnored private var pending: [String: (item: Int, step: Int)] = [:]
	@ObservationIgnored private var workingSteps: Int?
	@ObservationIgnored private var nextID = 0
	@ObservationIgnored private var task: Task<Void, Never>?
	@ObservationIgnored private var heard = Date()
	@ObservationIgnored private var sent: Item?
	@ObservationIgnored private var summary: String?
	@ObservationIgnored private var finishing: Task<Void, Never>?

	var showStatus: Bool { running && ready }
	var hasDraft: Bool { !draftImages.isEmpty || !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
	// The coworker who shared this session, or nil in the person's own. Their plan and connections run it, and only
	// they change its settings or answer what its agent asks for.
	var host: Person? { app?.sessions.first { $0.id == id }?.owner }
	var provider: ModelProvider? { app?.provider(for: model) }
	var plan: Plan? { provider?.plan }
	// Nothing has been said yet, so the welcome shows.
	var welcoming: Bool { items.isEmpty && !sending && !started }
	var planUnavailable: Bool { plan == nil }
	var connected: Bool {
		guard let plan else { return false }
		return app?.me?[plan]?.state == "connected"
	}
	var modelName: String { app?.modelName(model) ?? model }
	var models: [ModelOption] {
		if id == nil { return app?.newSessionModels ?? [] }
		return (provider?.models ?? []).filter { host == nil || $0.value == model }
	}

	init(id: String?, projectId: String?, model: String, effort: String, app: AppModel) {
		self.id = id
		self.projectId = projectId
		self.model = model
		self.preferredEffort = effort
		self.ready = id == nil
		self.app = app
	}

	private func make(_ kind: Item.Kind, text: String = "", meta: String = "") -> Item {
		nextID += 1
		return Item(id: nextID, kind: kind, text: text, meta: meta, fresh: ready)
	}

	private func newID() -> Int {
		nextID += 1
		return nextID
	}

	func settled(_ itemID: Int) {
		if let index = items.firstIndex(where: { $0.id == itemID }), items[index].fresh { items[index].fresh = false }
	}

	// Adds words to the reply being written, or with nil clears it. The transcript is shown them at once when it has
	// not changed for a moment, and otherwise with the words that follow.
	private func write(_ words: String?) {
		guard let words else {
			liveTask?.cancel()
			liveTask = nil
			written = ""
			if !live.isEmpty { live = "" }
			return
		}
		written += words
		let wait = 1.0 / 30 - Date().timeIntervalSince(liveAt)
		if wait <= 0 {
			live = written
			liveAt = Date()
		} else if liveTask == nil {
			liveTask = Task { [weak self] in
				try? await Task.sleep(for: .seconds(wait))
				guard let self, !Task.isCancelled else { return }
				self.liveTask = nil
				self.live = self.written
				self.liveAt = Date()
			}
		}
	}

	// Opens a thought or a step, or closes it again.
	func fold(_ id: Int) {
		if unfolded.remove(id) == nil { unfolded.insert(id) }
	}

	// ---- The event stream ----

	// Only the open session needs a live stream. When it ends, the next one starts after the last stored event.
	func follow() {
		guard let id, let app, task == nil else { return }
		task = Task { [weak self] in
			var delay = 0.5
			while !Task.isCancelled, let self {
				let request = app.api.request("GET", "/api/sessions/\(id)/stream?after=\(self.lastSeq)")
				self.heard = Date()
				let reader = Task { @MainActor in try await self.read(request) }
				// The Worker sends a keep-alive every 5 seconds. A stream silent much longer died without closing.
				let watchdog = Task { @MainActor in
					while !Task.isCancelled {
						try? await Task.sleep(for: .seconds(5))
						if Date().timeIntervalSince(self.heard) > 20 { reader.cancel() }
					}
				}
				let result = await withTaskCancellationHandler { await reader.result } onCancel: { reader.cancel() }
				watchdog.cancel()
				if Task.isCancelled { return }
				if case .failure(let error) = result {
					if error is SignedOut { return }
					// The session was deleted, here or on another device, or a coworker stopped sharing it.
					if (error as? APIError)?.code == "404" { return app.lost(id) }
				} else { delay = 0.5 }
				try? await Task.sleep(for: .seconds(delay))
				delay = min(delay * 2, 8)
			}
		}
	}

	func unfollow() {
		task?.cancel()
		task = nil
		mac = nil
	}

	private func read(_ request: URLRequest) async throws {
		guard let app else { return }
		let (lines, status) = try await app.api.transport.lines(for: request)
		if status == 401 {
			app.signedOut()
			throw SignedOut()
		}
		if status == 404 { throw APIError(message: "No such session", code: "404") }
		guard status == 200 else { throw APIError(message: "The stream failed (\(status)).") }
		// A frame is "id: <seq>" then "data: <json>". Lines arrive without the blank line between frames.
		var seq: Int?
		var caughtUp = false
		for try await line in lines {
			heard = Date()
			if line.hasPrefix("id: ") { seq = Int(line.dropFirst(4)) }
			else if line.hasPrefix("data: ") {
				if let seq { lastSeq = seq }
				seq = nil
				guard let event = try? JSONSerialization.jsonObject(with: Data(line.utf8.dropFirst(6))) as? [String: Any] else { continue }
				// Even on reconnect, only the snapshot and events after it describe a Mac we can still reach.
				if event["type"] as? String == "harness.caught_up" { caughtUp = true }
				apply(event, replay: !caughtUp)
			}
		}
	}

	// ---- One stored event ----

	// Claude Code stamps messages with `timestamp` and its other events with `written_at`.
	private static let isoFormats: [ISO8601DateFormatter] = {
		let fractional = ISO8601DateFormatter()
		fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
		return [fractional, ISO8601DateFormatter()]
	}()

	private static func time(_ event: [String: Any]) -> Double? {
		guard let text = event["timestamp"] as? String ?? event["written_at"] as? String else { return nil }
		for format in isoFormats { if let date = format.date(from: text) { return date.timeIntervalSince1970 * 1000 } }
		return nil
	}

	func apply(_ event: [String: Any], at stored: Double? = nil, replay: Bool = false) {
		defer { endSteps(event["type"] as? String == "harness.waiting") }
		let at = Self.time(event) ?? stored
		if ["stream_event", "assistant", "user"].contains(event["type"] as? String ?? "") {
			finishing?.cancel()
			finishing = nil
			if status == "Finishing background work" { status = "Working" }
		}
		// The first timestamped event of a turn sets when it started, so a reopened session shows the right time.
		if running, startedAt == nil, let at { startedAt = Date(timeIntervalSince1970: at / 1000) }
		switch event["type"] as? String ?? "" {
		case "harness.chat":
			// People writing to each other. The turn that may be running is not touched.
			if let id = event["followupId"] as? String { _ = showMessage(event, followupId: id) }
			started = true
		case "harness.followup":
			if let id = event["followupId"] as? String { _ = showMessage(event, followupId: id) }
		case "harness.user":
			// Count workspace setup from Send. A follow-up the last turn missed gets its own clock when it starts. A
			// workflow's step says who does it, and an agent asked again about the same step says nothing.
			let step = FlowPart.head(event)
			let confirmed = step == nil && showMessage(event, followupId: event["followupId"] as? String)
			if let step, event["agent"] as? Bool != true { add(step) }
			if !confirmed {
				startedAt = at.map { Date(timeIntervalSince1970: $0 / 1000) } ?? (ready ? Date() : nil)
			}
			started = true
			if !stopping { status = "Working" }
			setRunning(true, replay: replay)
		case "assistant":
			// A reply that streamed in is already on screen, so its final copy replaces it without an entrance.
			let streamed = !written.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
			write(nil)
			for block in (event["message"] as? [String: Any])?["content"] as? [[String: Any]] ?? [] { assistant(block, at: at, streamed: streamed) }
		case "user":
			for block in (event["message"] as? [String: Any])?["content"] as? [[String: Any]] ?? [] where block["type"] as? String == "tool_result" { toolResult(block, at: at) }
		case "stream_event":
			let inner = event["event"] as? [String: Any] ?? [:]
			if inner["type"] as? String == "content_block_start" {
				write(nil)
				let kind = (inner["content_block"] as? [String: Any])?["type"] as? String ?? ""
				if running { status = ["text": "Writing", "thinking": "Thinking", "tool_use": "Writing a command"][kind] ?? "Working" }
			} else if inner["type"] as? String == "content_block_delta", let delta = inner["delta"] as? [String: Any], delta["type"] as? String == "text_delta" {
				write(delta["text"] as? String ?? "")
			}
		case "harness.usage", "rate_limit_event":
			// Older events have no provider. Only those inherit the session's plan.
			guard host == nil else { break }
			let source = event["provider"] == nil ? plan : (event["provider"] as? String).flatMap(Plan.init(rawValue:))
			if let source { app?.showUsage(event["rate_limit_info"] as? [String: Any], for: source, at: at) }
		case "system":
			if event["subtype"] as? String == "compact_boundary" { items.append(make(.divider, text: "Earlier conversation summarized to save room")) }
			else if event["subtype"] as? String == "status", event["status"] as? String == "compacting", running { status = "Summarizing the conversation so far" }
		case "result":
			// The CLI can report several results while background work drains. Only its exit ends the turn.
			// Keep the timer in place, and use the last result for a single summary at the end.
			if running, finishing == nil {
				finishing = Task { [weak self] in
					try? await Task.sleep(for: .seconds(1))
					guard !Task.isCancelled, let self else { return }
					self.finishing = nil
					if self.running && !self.stopping { self.status = "Finishing background work" }
				}
			}
			if event["is_error"] as? Bool == true, let result = event["result"] {
				summary = nil
				items.append(make(.problem, text: "\(result)"))
			} else if let ms = event["duration_ms"] as? Double {
				if startedAt == nil { startedAt = Date().addingTimeInterval(-ms / 1000) }
				let turns = event["num_turns"] as? Int ?? 0
				summary = [Words.duration(ms), turns > 1 ? Words.plural(turns, "step") : ""].filter { !$0.isEmpty }.joined(separator: " · ")
			}
		case "harness.waiting":
			// The CLI exited, but its session stays busy until its threads or background job finish.
			settlePending()
			setRunning(true, replay: replay)
			if !stopping { status = event["job"] == nil ? "Waiting for threads" : "Waiting for a background job" }
		case "harness.mcp":
			mcpCall(event)
		case "harness.thread":
			threadEvent(event)
		case "harness.title":
			if let id, let title = event["title"] as? String { app?.titled(id, title) }
		case "harness.schedule":
			guard let schedule = event["schedule"] as? String, let proposal = event["proposal"] as? String else { break }
			var item = make(.proposal)
			item.proposal = ProposalInfo(
				schedule: schedule, proposal: proposal, change: event["change"] as? Bool ?? false, remove: event["remove"] as? Bool ?? false,
				name: event["name"] as? String ?? "", when: event["when"] as? String ?? "", prompt: event["prompt"] as? String ?? "",
				model: event["model"] as? String, effort: event["effort"] as? String,
				projectId: event["projectId"] as? String, shared: event["shared"] as? Bool ?? false,
				steps: Self.decode(event["steps"]), starts: Self.decode(event["starts"]), marks: event["marks"] as? [String: String] ?? [:]
			)
			items.append(item)
			if host == nil, let info = item.proposal { app?.schedules.proposed(info, live: ready) }
		case "harness.schedule_answer":
			if let proposal = event["proposal"] as? String { app?.schedules.settle(proposal, started: event["started"] as? Bool ?? false, live: ready) }
		case "harness.secret":
			guard let info = SecretRequest(event), !items.contains(where: { $0.secret?.request == info.request }) else { break }
			var item = make(.secret)
			item.secret = info
			items.append(item)
		case "harness.secret_answer":
			if let request = event["request"] as? String, let action = event["action"] as? String, let answer = SecretAction(rawValue: action) {
				settleSecret(request, action: answer)
			}
		case "harness.connection":
			guard let card = ConnectionRequest(event), !items.contains(where: { $0.connection?.request == card.request }) else { break }
			var item = make(.connection)
			item.connection = card
			items.append(item)
		case "harness.connection_answer":
			settleConnection(event, live: ready && !replay)
		case "harness.approval":
			guard let card = ApprovalRequest(event), !items.contains(where: { $0.approval?.request == card.request }) else { break }
			var item = make(.approval)
			item.approval = card
			items.append(item)
		case "harness.approval_answer":
			settleApproval(event)
		case "harness.mac_request":
			guard let info = MacRequest(event), !items.contains(where: { $0.macRequest?.request == info.request }) else { break }
			if let index = items.lastIndex(where: { $0.macRequest != nil }), items[index].macRequest?.answer == nil {
				items[index].macRequest?.stale = true
			}
			var item = make(.macRequest)
			item.macRequest = info
			items.append(item)
		case "harness.mac_answer":
			settleMac(event, live: ready && !replay)
		case "harness.tool":
			guard let info = ToolProposal(event), !items.contains(where: { $0.tool?.request == info.request }) else { break }
			var item = make(.tool)
			item.tool = info
			items.append(item)
		case "harness.artifact":
			guard let info = ArtifactInfo(event) else { break }
			// An agent can publish several times on the way to what it meant. A turn shows where it ended up.
			if let earlier = published[info.id] { items.removeAll { $0.id == earlier } }
			var item = make(.artifact)
			item.artifact = info
			published[info.id] = item.id
			items.append(item)
		case "harness.preview":
			guard let info = PreviewInfo(event) else { break }
			var item = make(.preview)
			item.preview = info
			items.append(item)
			if !replay && host == nil {
				// Only sleep kept it closed.
				if preview?.asleep == true { previewClosed = false }
				preview = info
			}
		case "harness.preview_ended":
			if !replay, preview?.id == event["preview"] as? String { preview = nil }
		case "harness.tool_answer":
			settleTool(event, live: ready && !replay)
		case "harness.started":
			if let text = event["text"] as? String { items.append(make(.note, text: "Started by \(text)")) }
		case "harness.path":
			// The answer to a question is already there.
			if case .question = items.last?.flow { break }
			if let label = event["label"] as? String { add(.way(label)) }
		case "harness.ask":
			if let head = FlowPart.head(event) { add(head) }
			if let question = FlowQuestion(event) { add(.question(question)) }
			rest(replay: replay)
		case "harness.ask_answer":
			guard let request = event["request"] as? String else { break }
			let by = event["by"] as? [String: Any]
			edit(request) {
				$0.pick = event["pick"] as? String
				$0.note = event["note"] as? String
				$0.by = by?["id"] as? String == app?.me?.id ? nil : by?["name"] as? String
			}
		case "harness.wait":
			if let head = FlowPart.head(event) { add(head) }
			if let until = event["until"] as? Double { add(.wait(until)) }
			rest(replay: replay)
		case "harness.lanes":
			add(.lanes((event["lanes"] as? [[String: Any]] ?? []).compactMap(FlowLane.init)))
		case "harness.flow":
			items.removeAll { $0.flow == .again }
			let state = event["state"] as? String, reason = event["reason"] as? String
			if state == "running" { break }
			if state == "done" { items.append(make(.end, text: ["Done", event["out"] as? String].compactMap { $0 }.joined(separator: " · "))) }
			else {
				// The turn's end already said why, unless the harness itself ended the run.
				if let reason, items.last?.text != reason { items.append(make(.problem, text: reason)) }
				add(.again)
			}
			rest(replay: replay, stopped: state == "stopped")
		case "harness.notice":
			items.append(make(.note, text: event["message"] as? String ?? ""))
		case "harness.turn_end":
			write(nil)
			published = [:]
			let watched = ready && running
			let continuing = event["continuing"] as? Bool == true
			let stopped = event["stopped"] as? Bool == true
			let error = event["error"] as? String
			let code = event["exitCode"] as? Int
			let failed = !stopped && (error != nil || code != 0)
			settlePending()
			setRunning(continuing, replay: replay)
			if continuing { status = "Starting" }
			if stopped { items.append(make(.stopped, text: "Stopped")) }
			else if let error { items.append(make(.problem, text: error)) }
			else if code != 0 { items.append(make(.problem, text: "The turn ended with exit code \(code.map(String.init) ?? "null").")) }
			else {
				var end = make(.end, text: summary ?? "")
				end.turn = event["turn"] as? Int
				let told = Mentions.recipients(Self.people(event), in: project)
				if !told.isEmpty {
					for index in items.indices.reversed() {
						if items[index].kind == .end { break }
						if items[index].kind == .reply { items[index].to = told }
					}
					end.to = told.filter { $0.id != app?.me?.id }
				}
				// A workflow's command ends without a word of its own.
				if !continuing || summary != nil { items.append(end) }
			}
			summary = nil
			// A turn can fail because the plan connection ended.
			if failed { app?.refreshMe() }
			if watched, !continuing, let id { app?.turnEnded(id, stopped: stopped) }
		case "harness.saved":
			guard let turn = event["turn"] as? Int, let until = event["until"] as? Double,
				let index = items.lastIndex(where: { $0.turn == turn }) else { break }
			items[index].savedUntil = Date(timeIntervalSince1970: until / 1000)
		case "harness.mac":
			if !replay && host == nil { mac = (event["state"] as? String).flatMap(MacState.init(rawValue:)) }
			// A web app runs without the Mac.
			if !replay && mac == nil && preview?.kind != .web { preview = nil }
		case "harness.caught_up":
			mac = host == nil ? (event["mac"] as? String).flatMap(MacState.init(rawValue:)) : nil
			let shown = host == nil ? PreviewInfo(event["preview"] as? [String: Any]) : nil
			if let shown, shown.asleep, shown.id != preview?.id { previewClosed = true }
			preview = shown
			if sent == nil { setRunning(event["running"] as? Bool ?? false) }
			if !running { settlePending(); summary = nil }
			else if startedAt == nil { startedAt = Date() }
			ready = true
		default:
			break
		}
	}

	// ---- A workflow's run ----

	private func add(_ part: FlowPart) {
		var item = make(.flow)
		item.flow = part
		items.append(item)
	}

	// The run waits or is over, though its last turn said that more would follow.
	private func rest(replay: Bool, stopped: Bool = false) {
		let watched = ready && running
		setRunning(false, replay: replay)
		if watched, let id { app?.turnEnded(id, stopped: stopped) }
	}

	private func question(_ request: String) -> Int? {
		items.lastIndex { if case .question(let question) = $0.flow { question.request == request } else { false } }
	}

	func edit(_ request: String, _ change: (inout FlowQuestion) -> Void) {
		guard let index = question(request), case .question(var question) = items[index].flow else { return }
		change(&question)
		items[index].flow = .question(question)
	}

	// The person's answer to a question of the run, with what should be different when that way asks for it.
	func answer(_ asked: FlowQuestion, _ pick: String, note: String = "") async {
		guard let id, let app, !asked.busy else { return }
		edit(asked.request) { $0.busy = true }
		var body: [String: Any] = ["request": asked.request, "pick": pick]
		if !note.isEmpty { body["note"] = note }
		do { try await app.api.call("POST", "/sessions/\(id)/workflow", body) } catch is SignedOut {} catch { app.report(error) }
		edit(asked.request) { $0.busy = false }
		await app.workflows.load()
	}

	// Does the step that failed again, and goes on from there.
	func tryAgain() async {
		guard let id, let app else { return }
		do { try await app.api.call("POST", "/sessions/\(id)/workflow", ["resume": true]) } catch is SignedOut {} catch { app.report(error) }
		await app.workflows.load()
	}

	private static func decode<Value: Decodable>(_ json: Any?) -> Value? {
		json.flatMap { try? JSONSerialization.data(withJSONObject: $0, options: .fragmentsAllowed) }.flatMap { try? JSONDecoder().decode(Value.self, from: $0) }
	}

	// History replays the start and end of every turn. The list keeps what it says until the stream has caught up, and
	// then hears where the session stands, so its mark does not flicker while a session loads.
	func setRunning(_ value: Bool, replay: Bool = false) {
		running = value
		endSteps()
		if value { startedAt = startedAt ?? (sending ? Date() : nil) } else {
			startedAt = nil
			stopping = false
		}
		if !replay, let id { app?.runningChanged(id, value) }
	}

	private func assistant(_ block: [String: Any], at: Double?, streamed: Bool) {
		switch block["type"] as? String {
		case "text":
			let text = block["text"] as? String ?? ""
			for (part, files) in ReplyFile.rows(text, block["attachments"]) {
				guard !files.isEmpty || !part.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
				var item = make(.reply, text: part)
				item.files = files
				if streamed { item.fresh = false }
				items.append(item)
			}
		case "thinking":
			let text = (block["thinking"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
			if !text.isEmpty { items.append(make(.thought, text: text)) }
		case "tool_use":
			let input = block["input"] as? [String: Any] ?? [:]
			let command = input["command"] as? String
			let description = (input["description"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
			let name = block["name"] as? String ?? "tool"
			let firstLine = String((command ?? name).split(separator: "\n", omittingEmptySubsequences: false).first ?? "")
			let inputJSON = (try? JSONSerialization.data(withJSONObject: input)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
			var step = Step(id: newID(), kind: .command, title: description.map { $0 + (input["run_in_background"] as? Bool == true ? " (background)" : "") } ?? firstLine)
			step.mono = description == nil
			step.command = command ?? "\(name) \(inputJSON)"
			step.running = running
			step.started = at
			step.since = ready ? Date() : at.map { Date(timeIntervalSince1970: $0 / 1000) }
			let item = stepsCard()
			items[item].steps.append(step)
			if let toolID = block["id"] as? String { pending[toolID] = (item, items[item].steps.count - 1) }
			if running { status = "Working" }
		default:
			break
		}
	}

	// A run of commands shares one card. A reply or note between them starts a new card.
	private func stepsCard() -> Int {
		if items.last?.kind != .steps { items.append(make(.steps)) }
		let index = items.count - 1
		if running, !items[index].working {
			items[index].working = true
			workingSteps = items[index].id
		}
		return index
	}

	// Once the agent moves on from a run of steps, their line says only what they came to.
	private func endSteps(_ waiting: Bool = false) {
		guard let id = workingSteps, waiting || !running || !written.isEmpty || items.last?.id != id else { return }
		workingSteps = nil
		if let index = items.lastIndex(where: { $0.id == id }) { items[index].working = false }
	}

	private func toolResult(_ block: [String: Any], at: Double?) {
		guard let toolID = block["tool_use_id"] as? String, let found = pending.removeValue(forKey: toolID), found.item < items.count, found.step < items[found.item].steps.count else { return }
		let (item, index) = found
		var step = items[item].steps[index]
		step.running = false
		let parts = block["content"] as? [[String: Any]] ?? []
		// A picture a command returned to the agent. Only the formats Claude Code produces are drawn.
		var pictures: [Picture] = []
		var texts: [String] = []
		for part in parts {
			if part["type"] as? String == "image", let source = part["source"] as? [String: Any], source["type"] as? String == "base64",
			   ["image/png", "image/jpeg", "image/gif", "image/webp"].contains(source["media_type"] as? String ?? ""),
			   let data = (source["data"] as? String).flatMap({ Data(base64Encoded: $0) }), let size = Self.pixels(data) {
				pictures.append(Picture(data: data, size: size))
			} else {
				texts.append(part["text"] as? String ?? "[\(part["type"] as? String ?? "")]")
			}
		}
		var output = block["content"] as? String ?? texts.joined(separator: "\n")
		while output.hasSuffix("\n") { output.removeLast() }
		let failed = block["is_error"] as? Bool == true
		var facts: [String] = []
		if failed { facts.append("Failed") }
		if !pictures.isEmpty { facts.append(Words.plural(pictures.count, "picture")) }
		if let started = step.started, let at, at >= started { facts.append(Words.short(at - started)) }
		step.meta = facts.isEmpty && output.isEmpty && pictures.isEmpty ? "No output" : facts.joined(separator: " · ")
		step.output = output
		step.pictures = pictures
		step.failed = failed
		items[item].steps[index] = step
		if running { status = "Working" }
	}

	// A picture's size in pixels, or nil when the bytes are not a picture.
	private static func pixels(_ data: Data) -> CGSize? {
		guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0,
		      let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
		      let width = properties[kCGImagePropertyPixelWidth] as? Double, let height = properties[kCGImagePropertyPixelHeight] as? Double,
		      width > 0, height > 0 else { return nil }
		return CGSize(width: width, height: height)
	}

	// Calls in a row to the same server share one row of the steps card.
	private func mcpCall(_ event: [String: Any]) {
		let server = event["server"] as? String ?? ""
		let card = stepsCard()
		if items[card].steps.last?.kind != .mcp || items[card].steps.last?.server != server {
			// The session's own scope first, so a project's server shows the name it has there.
			let name = app?.mcp.title(of: server, for: self) ?? server
			var step = Step(id: newID(), kind: .mcp, title: name)
			step.server = server
			step.detail = ""
			items[card].steps.append(step)
		}
		let index = items[card].steps.count - 1
		var group = items[card].steps[index]
		let ms = event["ms"] as? Double ?? 0
		group.calls.append(Call(id: newID(), tool: event["tool"] as? String ?? "", arguments: event["arguments"] as? String ?? "", ms: ms, ok: event["ok"] as? Bool ?? false, error: event["error"] as? String))
		// "file_read ×6, file_list", in the order the tools were first called.
		var order: [String] = []
		var counts: [String: Int] = [:]
		for call in group.calls {
			if counts[call.tool] == nil { order.append(call.tool) }
			counts[call.tool, default: 0] += 1
		}
		group.detail = order.map { counts[$0]! > 1 ? "\($0) ×\(counts[$0]!)" : $0 }.joined(separator: ", ")
		group.meta = group.calls.count == 1 ? Words.short(ms) : Words.plural(group.calls.count, "call")
		items[card].steps[index] = group
	}

	// Threads the agent started, wrote to again, or deleted. A run of them shares one row of the steps card, which
	// names them and opens to list each one, where a click opens a thread that is still there.
	private func threadEvent(_ event: [String: Any]) {
		guard let thread = event["thread"] as? String else { return }
		let card = stepsCard()
		if items[card].steps.last?.kind != .threads {
			var step = Step(id: newID(), kind: .threads, title: "Threads")
			step.detail = ""
			items[card].steps.append(step)
		}
		let index = items[card].steps.count - 1
		var group = items[card].steps[index]
		group.threads.append(ThreadLink(id: newID(), thread: thread, name: event["name"] as? String ?? "", again: event["again"] as? Bool ?? false, deleted: event["deleted"] as? Bool ?? false))
		var names: [String] = []
		for link in group.threads where !names.contains(link.name) { names.append(link.name) }
		group.detail = names.joined(separator: ", ")
		let again = group.threads.filter(\.again).count
		let deleted = group.threads.filter(\.deleted).count
		let started = group.threads.count - again - deleted
		group.meta = [started > 0 ? "\(started) started" : "", again > 0 ? "\(again) written to" : "", deleted > 0 ? "\(deleted) deleted" : ""].filter { !$0.isEmpty }.joined(separator: " · ")
		items[card].steps[index] = group
		// The list of sessions learns of the thread from here.
		app?.threadsChanged(thread, live: ready)
	}

	// The CLI exited. A command still waiting for its result will never get one.
	private func settlePending() {
		finishing?.cancel()
		finishing = nil
		for (item, index) in pending.values where item < items.count && index < items[item].steps.count {
			items[item].steps[index].running = false
			items[item].steps[index].meta = "No result"
		}
		pending.removeAll()
	}

	func fork(_ turn: Int) async {
		guard let app, let id, provider?.forks == true, forking == nil else { return }
		forking = turn
		defer { forking = nil }
		var body: [String: Any] = ["turn": turn]
		if host != nil {
			// The copy runs on this person's own plan: the same model when they have it, or the one they start with.
			let model = connected ? self.model : app.startingModel(projectId)
			body["model"] = model
			body["effort"] = app.adjustedEffort(effort, for: model)
		}
		do {
			let data = try await app.api.call("POST", "/sessions/\(id)/fork", body)
			let row = try JSONDecoder().decode(SessionRow.self, from: data)
			guard app.sessions.contains(where: { $0.id == id }) else { return }
			if !app.sessions.contains(where: { $0.id == row.id }) { app.sessions.insert(row, at: 0) }
			if app.shown == id { app.open(row.id) }
		} catch { app.report(error) }
	}

	// ---- Writing to the agent ----

	func paste(_ images: [Data]) {
		guard provider?.images == true else { app?.report("This model doesn’t accept images."); return }
		// Reserve room for a failed send to return to the draft without losing later pastes.
		guard draftImages.count + sendingImages + images.count <= PastedImage.limit else {
			app?.report("You can send up to \(PastedImage.limit) images in one message.")
			return
		}
		let pasted = images.compactMap(PastedImage.init)
		guard pasted.count == images.count else { app?.report("Couldn’t read the pasted image."); return }
		draftImages.append(contentsOf: pasted)
	}

	private static func previews(_ event: [String: Any]) -> [Picture] {
		let encoded = event["previews"] as? [String] ?? []
		return encoded.prefix(PastedImage.limit).compactMap { text in
			guard text.utf8.count <= 24_000, let data = Data(base64Encoded: text), data.starts(with: [0xff, 0xd8]),
			      let size = pixels(data), max(size.width, size.height) <= 200 else { return nil }
			return Picture(data: data, size: size)
		}
	}

	private var lastChoice: String? { items.last { $0.kind == .user && !$0.fromAgent && $0.chat == nil }?.choice }

	// ---- Who a message is for ----

	private var project: Project? { app?.projects.first { $0.id == projectId } }
	// The people a message can name: whoever else is in the session's project.
	var crowd: [Addressee] { Mentions.people(in: project, me: app?.me?.id) }
	var route: Route { Mentions.route(draft, crowd) }

	// A thread is shared with its session.
	private var root: SessionRow? {
		let row = app?.sessions.first { $0.id == id }
		return row?.parentId.flatMap { parent in app?.sessions.first { $0.id == parent } } ?? row
	}
	var isPrivate: Bool { host == nil && root?.shared != true }

	// Nobody can open a private session, so naming someone there asks to share it first.
	private func agreeToShare(with people: [Addressee], confirm: String = "Share and Send") async -> Bool {
		await Platform.confirm(Question(
			title: "Only you can see this session",
			message: "Share it with \(project?.name ?? "the project") so \(Mentions.list(people.map(\.handle))) can open it\(people.allSatisfy(\.invited) ? " once they join" : "")? Everyone in the project will be able to read all of it and direct the agent on your plan and connections.",
			confirm: confirm, destructive: false
		))
	}

	// Tiny named them in a private session. They are told as soon as it is shared.
	func share(with people: [Addressee]) async {
		guard await agreeToShare(with: people, confirm: "Share and Notify"), isPrivate, let app, let root else { return }
		await app.setShared(root.id, true)
	}

	private static func people(_ event: [String: Any]) -> [(id: String, name: String)] {
		(event["to"] as? [[String: Any]] ?? []).compactMap { person in (person["id"] as? String).map { (id: $0, name: person["name"] as? String ?? "") } }
	}

	// The agent is asked about the last thing someone said, not about something since answered.
	private func endAsking() {
		for index in items.indices where items[index].chat?.canAsk == true { items[index].chat?.canAsk = false }
	}

	// The agent takes on something that went to people. It is the same message, so it keeps its place.
	func ask(_ item: Item) async {
		guard let app, let id, let message = item.followupId, item.chat?.canAsk == true, !sending, !stopping else { return }
		if host == nil {
			guard let plan else { return app.report("This model is no longer available.") }
			guard connected else { app.sheet = .plan(plan); return }
		}
		sending = true
		defer { sending = false }
		let joins = running
		if !joins {
			status = "Starting"
			startedAt = Date()
			setRunning(true)
		}
		do {
			let body: [String: Any] = ["text": item.text, "model": model, "effort": effort, "timezone": TimeZone.current.identifier, "followupId": message]
			let answer = try await app.api.object("POST", "/sessions/\(id)/messages", body)
			if answer["accepted"] as? Bool != true { throw APIError(message: answer["reason"] as? String ?? "The message was not accepted.") }
			app.touched(id)
		} catch is SignedOut {
		} catch {
			// The stream may have confirmed it even if the reply was lost.
			guard items.contains(where: { $0.id == item.id && $0.chat?.canAsk == true }) else { return }
			if !joins { setRunning(false) }
			app.report(error)
		}
	}

	// Returns true only when this event confirms the message that started the local timer.
	private func showMessage(_ event: [String: Any], followupId: String?) -> Bool {
		// The optimistic send, the stored follow-up and a possible next turn all share one row.
		if let followupId {
			if submittingFollowup == followupId { submittingFollowup = nil }
			if let index = items.firstIndex(where: { $0.followupId == followupId }) {
				// What went to people is the agent's too once it was asked.
				if event["type"] as? String != "harness.chat", let chat = items[index].chat {
					items[index].meta = chat.asked
					items[index].chat?.canAsk = false
				}
				return false
			}
		}
		let text = event["text"] as? String ?? ""
		let previews = Self.previews(event)
		let agent = event["agent"] as? Bool == true
		let approved = event["approved"] as? Bool == true
		if followupId == nil, let shown = sent {
			sent = nil
			if shown.text == text && shown.previews.map(\.data) == previews.map(\.data) && !agent && event["scheduled"] as? Bool != true && !approved { return true }
			removeMessage(shown.id)
		}
		// Approving a card continues the work beneath it. The person wrote no message.
		if approved { return false }
		var sender = ""
		if event["fromJob"] as? Bool == true { sender = "Resumed after a background job" }
		else if let title = event["fromThread"] as? String { sender = "From thread “\(title)”" }
		else if agent {
			let thread = app?.sessions.first { $0.id == self.id }?.parentId != nil
			sender = thread ? "Sent by its session’s agent" : "Resumed after waiting for threads"
		}
		else if event["scheduled"] as? Bool == true { sender = "Sent by its schedule" }
		let choice = app?.meta(event["model"] as? String, event["effort"] as? String) ?? ""
		// Someone else's message carries their name. One without a name is from the session's owner.
		var person: String?
		if sender.isEmpty {
			if let by = event["by"] as? [String: Any] { person = by["id"] as? String == app?.me?.id ? nil : by["name"] as? String }
			else { person = host?.name }
		}
		let said = sender.isEmpty && choice == lastChoice
		let chat = event["type"] as? String == "harness.chat"
		// A message that joins a running turn leaves it its own model.
		let joins = event["type"] as? String == "harness.followup"
		let to = Self.people(event)
		func meta(tiny: Bool) -> String {
			[person ?? sender, to.isEmpty ? "" : Mentions.words(to: Mentions.joined(to, in: project), me: app?.me?.id, tiny: tiny), chat || joins && agent || said && (person != nil || !to.isEmpty) ? "" : joins ? Self.next(choice) : choice]
				.filter { !$0.isEmpty }.joined(separator: " · ")
		}
		if sender.isEmpty { endAsking() }
		var item = make(.user, text: text, meta: meta(tiny: !chat))
		// The log keeps no full pictures, so the agent can't be asked about those later.
		if chat { item.chat = .init(asked: meta(tiny: true), canAsk: person == nil && previews.isEmpty) }
		item.choice = choice
		item.previews = previews
		item.followupId = followupId
		item.fromAgent = agent
		item.to = Mentions.recipients(to, in: project)
		item.theirs = person != nil
		item.usual = said && person == nil && to.isEmpty
		items.append(item)
		return false
	}

	private static func next(_ choice: String) -> String { choice.isEmpty ? "" : "\(choice) from the next turn" }

	private func removeMessage(_ id: Int) {
		guard let index = items.firstIndex(where: { $0.id == id }) else { return }
		items.remove(at: index)
		// A command may have started after the optimistic message but before the refusal.
		for (tool, location) in pending where location.item > index {
			pending[tool] = (location.item - 1, location.step)
		}
	}

	func send() async {
		guard let app, hasDraft, !dictating, ready, !sending, !stopping, app.archive(for: id) == nil else { return }
		let route = route, people = route.to
		// A shared session runs on its owner's plan, so only one's own needs one. What is for people alone needs none.
		if host == nil, route.tiny {
			guard let plan else { return }
			guard connected else { app.sheet = .plan(plan); return }
			if id == nil { guard await app.hasRepository(for: self), !sending else { return } }
		}
		if route.tiny, !draftImages.isEmpty && provider?.images != true { return app.report("This model doesn’t accept images. Remove the images or choose another model.") }
		let sharing = !people.isEmpty && isPrivate
		if sharing { guard await agreeToShare(with: people), !sending, hasDraft else { return } }
		let followupId = running || !route.tiny ? UUID().uuidString : nil
		let text = draft
		let images = draftImages
		let previews = images.map(\.preview)
		let model = self.model, effort = self.effort
		let branch = !started ? setup.flatMap { $0.branch.isEmpty ? nil : $0.branch } : nil
		sending = true
		sendingImages = images.count
		submittingFollowup = followupId
		defer { sending = false; sendingImages = 0; submittingFollowup = nil }
		error = nil
		checkoutError = nil
		draft = ""
		draftImages = []
		let choice = app.meta(model, effort)
		// A running turn keeps its own model.
		let choiceWords = followupId == nil ? choice : Self.next(choice)
		var shown = make(.user, text: text, meta: choiceWords)
		shown.previews = previews
		shown.followupId = followupId
		shown.choice = choice
		shown.usual = choice == lastChoice && people.isEmpty
		shown.to = people
		endAsking()
		if !people.isEmpty {
			func words(tiny: Bool) -> String { Mentions.words(to: people.map { ($0.id, $0.name) }, me: app.me?.id, tiny: tiny) }
			shown.meta = route.tiny && choice != lastChoice ? "\(words(tiny: true)) · \(choiceWords)" : words(tiny: route.tiny)
			if !route.tiny { shown.chat = .init(asked: words(tiny: true), canAsk: previews.isEmpty) }
		}
		items.append(shown)
		if followupId == nil {
			status = branch == nil ? "Starting" : "Preparing workspace"
			startedAt = Date()
			setRunning(true)
			sent = shown
		}
		app.askToNotify()
		do {
			var attachments: [[String: String]] = []
			for image in images {
				guard let data = await image.data.value else { throw APIError(message: "Couldn’t prepare the image. Remove it and try pasting it again.") }
				attachments.append(["data": data, "preview": image.preview.data.base64EncodedString()])
			}
			// A switch flipped a moment ago must reach the Worker before the turn can use it.
			if !(await app.mcp.waitForSaves(self)) { throw APIError(message: "Check the session’s connections before sending again.") }
			if id == nil {
				var body: [String: Any] = ["model": model, "effort": effort]
				if let projectId { body["projectId"] = projectId }
				if let branch { body["branch"] = branch }
				// The connections chosen before the session existed apply as it is created.
				body.merge(app.mcp.creationFields(for: self)) { $1 }
				let data = try await app.api.call("POST", "/sessions", body)
				let row = try JSONDecoder().decode(SessionRow.self, from: data)
				id = row.id
				app.mcp.created(self, view: (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:])
				app.created(self, row, running: route.tiny)
				follow()
			}
			if sharing, let root {
				try await app.api.call("PATCH", "/sessions/\(root.id)", ["shared": true])
				app.shared(root.id)
			}
			// Where the person is, for the times of a schedule the agent proposes in this session.
			var body: [String: Any] = !route.tiny ? ["text": text, "chat": true] : ["text": text, "model": model, "effort": effort, "timezone": TimeZone.current.identifier]
			if !attachments.isEmpty { body["images"] = attachments }
			if !people.isEmpty { body["mentions"] = people.map(\.id) }
			if let branch, route.tiny { body["branch"] = branch }
			if let followupId { body["followupId"] = followupId }
			await app.waitForRestore(of: id!)
			let answer = try await app.api.object("POST", "/sessions/\(id!)/messages", body)
			if answer["accepted"] as? Bool != true { throw APIError(message: answer["reason"] as? String ?? "The message was not accepted.", code: answer["code"] as? String) }
			started = true
			app.touched(id!)
		} catch is SignedOut {
		} catch {
			// A lost HTTP reply must not restore a draft the stream already confirmed.
			if let followupId {
				guard submittingFollowup == followupId else { return }
			} else {
				guard sent != nil else { return }
				setRunning(false)
				sent = nil
			}
			removeMessage(shown.id)
			if !text.isEmpty { draft = draft.isEmpty ? text : text + "\n" + draft }
			draftImages.insert(contentsOf: images, at: 0)
			let code = (error as? APIError)?.code
			if code == "checkout" { checkoutError = error.localizedDescription }
			if let plan, code == "\(plan.rawValue)-missing", app.current === self { app.planEnded(plan) }
			else if code != "checkout" || app.current !== self { app.report(error) }
		}
	}

	func stopMac() async {
		guard let app, let id, mac != nil, !stoppingMac else { return }
		let request = UUID()
		macStop = request
		defer { if macStop == request { macStop = nil } }
		let sure = await Platform.confirm(Question(title: "Stop this Mac?", message: "The Mac and any changes saved only on it will be lost.", confirm: "Stop Mac"))
		guard sure, macStop == request else { return }
		do {
			let reply = try await app.api.object("DELETE", "/sessions/\(id)/mac")
			guard macStop == request else { return }
			guard reply["stopped"] as? Bool == true else { return app.report("The Mac couldn’t be stopped. Try again.") }
			mac = nil
		} catch { if macStop == request { app.report(error) } }
	}

	func stop() async {
		guard let id, running, !stopping else { return }
		let previous = status
		stopping = true
		status = "Stopping"
		do {
			let reply = try await app?.api.object("POST", "/sessions/\(id)/stop")
			if stopping, reply?["stopping"] as? Bool == false {
				stopping = false
				status = previous
			}
		} catch {
			guard stopping else { return }
			stopping = false
			status = previous
			app?.report(error)
		}
	}
}
