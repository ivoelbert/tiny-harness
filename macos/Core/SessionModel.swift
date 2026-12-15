// One session as the app shows it: its stored events, read from the same stream the page reads, turned into the
// transcript's items. Everything shown comes from the session's event log, so this window, the page, and a second
// device show the same. The rules for what becomes an item follow public/transcript.js.
import CoreGraphics
import Foundation
import ImageIO
import Observation

// A picture a command returned to the agent, as the bytes it arrived in and its size in pixels.
struct Picture: Identifiable {
	let id = UUID()
	let data: Data
	let size: CGSize
}

struct Call: Identifiable {
	let id: Int
	var tool: String
	var arguments: String
	var ms: Double
	var ok: Bool
	var error: String?
}

// A thread the agent started, wrote to again, or deleted, as its row of the steps card names it.
struct ThreadLink: Identifiable {
	let id: Int
	var thread: String
	var name: String
	var again: Bool
	var deleted: Bool
}

// One row of a steps card: a command the agent ran, a run of calls to one MCP server, or a run of threads it started.
struct Step: Identifiable {
	enum Kind { case command, mcp, threads }
	let id: Int
	var kind: Kind
	var title: String
	var detail: String?
	var mono = false
	var command = ""
	var output: String?
	var running = false
	var failed = false
	var meta = ""
	var pictures: [Picture] = []
	var started: Double?
	var server = ""
	var calls: [Call] = []
	var threads: [ThreadLink] = []
}

struct Item: Identifiable {
	enum Kind { case user, reply, thought, steps, note, divider, problem, end, stopped, proposal }
	let id: Int
	var kind: Kind
	var text = ""
	var meta = ""
	var steps: [Step] = []
	// The schedule the agent proposed here, which the person answers on its card (Schedules.swift).
	var proposal: ProposalInfo?
	// A message to a thread from the agent of its session. It is not the person's, so it is not set in their blue.
	var fromAgent = false
	// Arrived while the person watched, so it animates in. History drawn while the session loads appears whole.
	var fresh = false
}

let MODELS: [(value: String, label: String, hint: String)] = [
	("opus", "Opus", "Strong all-rounder for long tasks"),
	("fable", "Fable", "Deepest reasoning, slower"),
	("sonnet", "Sonnet", "Faster, for everyday work"),
]
let EFFORTS: [(value: String, label: String, name: String, hint: String)] = [
	("low", "Low", "Low", "Quick answers with little thinking."),
	("medium", "Med", "Medium", "Some thinking before each step."),
	("high", "High", "High", "Thorough. A good default."),
	("xhigh", "XHigh", "Extra high", "More thinking for hard problems."),
	("max", "Max", "Max", "As much thinking as it needs. Slowest."),
]

@MainActor @Observable
final class SessionModel {
	var id: String?
	var projectId: String?
	var items: [Item] = []
	var live = ""
	var running = false
	var startedAt: Date?
	var status = "Working"
	// The turn's result takes the status line's place. The turn itself ends a moment later.
	var resultShown = false
	// A session is ready once its history is drawn: until then the transcript waits off screen, so it appears whole.
	var ready: Bool
	var sending = false
	var stopping = false
	var started = false
	var draft = ""
	var model: String
	var effort: String
	var setup: (repo: String, branch: String)?
	// What GET /sessions/<id> adds to the starting point: the project whose connections it uses, and its instructions.
	var scope: String?
	var instructions: String?
	// The branch could not be checked out; the dock says why and offers to change it or retry.
	var checkoutError: String?
	// Where the reader left the transcript, when not at the newest output, so coming back shows the same place.
	@ObservationIgnored var readingAt: CGFloat?
	var error: String?

	@ObservationIgnored weak var app: AppModel?
	@ObservationIgnored var lastSeq = 0
	@ObservationIgnored private var pending: [String: (item: Int, step: Int)] = [:]
	@ObservationIgnored private var nextID = 0
	@ObservationIgnored private var task: Task<Void, Never>?
	@ObservationIgnored private var heard = Date()
	@ObservationIgnored private var sent: (id: Int, text: String)?
	@ObservationIgnored var lastDurationMs: Double?

	var showStatus: Bool { running && ready && !resultShown }

	init(id: String?, projectId: String?, model: String, effort: String, app: AppModel) {
		self.id = id
		self.projectId = projectId
		self.model = model
		self.effort = effort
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
					// The session was deleted, here or on another device.
					if (error as? APIError)?.code == "404" {
						if app.current === self { app.open(nil, projectId: self.projectId) }
						return
					}
				} else { delay = 0.5 }
				try? await Task.sleep(for: .seconds(delay))
				delay = min(delay * 2, 8)
			}
		}
	}

	func unfollow() {
		task?.cancel()
		task = nil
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
		for try await line in lines {
			heard = Date()
			if line.hasPrefix("id: ") { seq = Int(line.dropFirst(4)) }
			else if line.hasPrefix("data: ") {
				if let seq { lastSeq = seq }
				seq = nil
				if let event = try? JSONSerialization.jsonObject(with: Data(line.utf8.dropFirst(6))) as? [String: Any] { apply(event) }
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

	func apply(_ event: [String: Any], at stored: Double? = nil) {
		let at = Self.time(event) ?? stored
		// The first timestamped event of a turn sets when it started, so a reopened session shows the right time.
		if running, startedAt == nil, let at { startedAt = Date(timeIntervalSince1970: at / 1000) }
		switch event["type"] as? String ?? "" {
		case "harness.user":
			let text = event["text"] as? String ?? ""
			// The message the person just sent is already on screen.
			if let shown = sent, shown.text == text {} else {
				if let shown = sent { items.removeAll { $0.id == shown.id } }
				// The first message of a schedule's run is the person's saved words, sent by the harness.
				let agent = event["agent"] as? Bool == true
				let sender = event["scheduled"] as? Bool == true ? "Sent by its schedule · " : agent ? "Sent by its session’s agent · " : ""
				var item = make(.user, text: text, meta: sender + Self.meta(event["model"] as? String, event["effort"] as? String))
				item.fromAgent = agent
				items.append(item)
			}
			sent = nil
			started = true
			resultShown = false
			startedAt = sending ? Date() : stored.map { Date(timeIntervalSince1970: $0 / 1000) }
			setRunning(true)
		case "assistant":
			// A reply that streamed in is already on screen, so its final copy replaces it without an entrance.
			let streamed = !live.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
			live = ""
			for block in (event["message"] as? [String: Any])?["content"] as? [[String: Any]] ?? [] { assistant(block, at: at, streamed: streamed) }
		case "user":
			for block in (event["message"] as? [String: Any])?["content"] as? [[String: Any]] ?? [] where block["type"] as? String == "tool_result" { toolResult(block, at: at) }
		case "stream_event":
			let inner = event["event"] as? [String: Any] ?? [:]
			if inner["type"] as? String == "content_block_start" {
				live = ""
				let kind = (inner["content_block"] as? [String: Any])?["type"] as? String ?? ""
				if running { status = ["text": "Writing", "thinking": "Thinking", "tool_use": "Writing a command"][kind] ?? "Working" }
			} else if inner["type"] as? String == "content_block_delta", let delta = inner["delta"] as? [String: Any], delta["type"] as? String == "text_delta" {
				live += delta["text"] as? String ?? ""
			}
		case "rate_limit_event":
			app?.showUsage(event["rate_limit_info"] as? [String: Any])
		case "system":
			if event["subtype"] as? String == "compact_boundary" { items.append(make(.divider, text: "Earlier conversation summarized to save room")) }
			else if event["subtype"] as? String == "status", event["status"] as? String == "compacting", running { status = "Summarizing the conversation so far" }
		case "result":
			resultShown = true
			if event["is_error"] as? Bool == true, let result = event["result"] { items.append(make(.problem, text: "\(result)")) }
			else if let ms = event["duration_ms"] as? Double {
				lastDurationMs = ms
				let turns = event["num_turns"] as? Int ?? 0
				items.append(make(.end, text: [Words.duration(ms), turns > 1 ? Words.plural(turns, "step") : ""].filter { !$0.isEmpty }.joined(separator: " · ")))
			}
		case "harness.mcp":
			mcpCall(event)
		case "harness.thread":
			threadEvent(event)
		case "harness.title":
			if let id, let title = event["title"] as? String { app?.titled(id, title) }
		case "harness.schedule":
			guard let schedule = event["schedule"] as? String, let proposal = event["proposal"] as? String else { break }
			var item = make(.proposal)
			item.proposal = ProposalInfo(schedule: schedule, proposal: proposal, change: event["change"] as? Bool ?? false, name: event["name"] as? String ?? "", when: event["when"] as? String ?? "", prompt: event["prompt"] as? String ?? "")
			items.append(item)
			app?.schedules.proposed(proposal, live: ready)
		case "harness.schedule_answer":
			if let proposal = event["proposal"] as? String { app?.schedules.settle(proposal, started: event["started"] as? Bool ?? false, live: ready) }
		case "harness.notice":
			items.append(make(.note, text: event["message"] as? String ?? ""))
		case "harness.turn_end":
			live = ""
			settlePending()
			let watched = ready && running
			setRunning(false)
			let stopped = event["stopped"] as? Bool == true
			let error = event["error"] as? String
			let code = event["exitCode"] as? Int
			let failed = !stopped && (error != nil || code != 0)
			if stopped { items.append(make(.stopped, text: "Stopped")) }
			else if let error { items.append(make(.problem, text: error)) }
			else if code != 0 { items.append(make(.problem, text: "The turn ended with exit code \(code.map(String.init) ?? "null").")) }
			// A turn can fail because Anthropic stopped accepting the plan. The account then says so.
			if failed { app?.refreshMe() }
			if watched, let id { app?.turnEnded(id, stopped: stopped, failed: failed) }
		case "harness.caught_up":
			if !sending { setRunning(event["running"] as? Bool ?? false) }
			if !running { settlePending() }
			ready = true
		default:
			break
		}
	}

	static func meta(_ model: String?, _ effort: String?) -> String {
		guard let model else { return "" }
		let name = MODELS.first { $0.value == model }?.label ?? model
		let level = EFFORTS.first { $0.value == effort }?.name ?? effort ?? ""
		return "\(name) · \(level) effort"
	}

	func setRunning(_ value: Bool) {
		let changed = running != value
		running = value
		if value { startedAt = startedAt ?? (sending ? Date() : nil) } else {
			startedAt = nil
			stopping = false
		}
		if changed, let id { app?.runningChanged(id, value) }
	}

	private func assistant(_ block: [String: Any], at: Double?, streamed: Bool) {
		switch block["type"] as? String {
		case "text":
			let text = block["text"] as? String ?? ""
			guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
			var item = make(.reply, text: text)
			if streamed { item.fresh = false }
			items.append(item)
		case "thinking":
			let text = block["thinking"] as? String ?? ""
			if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { items.append(make(.thought, text: text)) }
		case "tool_use":
			let input = block["input"] as? [String: Any] ?? [:]
			let command = input["command"] as? String
			let description = input["description"] as? String
			let name = block["name"] as? String ?? "tool"
			let firstLine = String((command ?? name).split(separator: "\n", omittingEmptySubsequences: false).first ?? "")
			let inputJSON = (try? JSONSerialization.data(withJSONObject: input)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
			var step = Step(id: newID(), kind: .command, title: description.map { $0 + (input["run_in_background"] as? Bool == true ? " (background)" : "") } ?? firstLine)
			step.detail = description == nil ? nil : firstLine
			step.mono = description == nil
			step.command = command ?? "\(name) \(inputJSON)"
			step.running = running
			step.started = at
			let item = stepsCard()
			items[item].steps.append(step)
			if let toolID = block["id"] as? String { pending[toolID] = (item, items[item].steps.count - 1) }
			if running { status = description ?? "Running a command" }
		default:
			break
		}
	}

	// A run of commands shares one card. A reply or note between them starts a new card.
	private func stepsCard() -> Int {
		if items.last?.kind == .steps { return items.count - 1 }
		items.append(make(.steps))
		return items.count - 1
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
		let failed = group.calls.filter { !$0.ok }.count
		group.meta = ([group.calls.count == 1 ? Words.short(ms) : Words.plural(group.calls.count, "call")] + (failed > 0 ? ["\(failed) failed"] : [])).joined(separator: " · ")
		group.failed = failed > 0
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

	// A command that never got a result, because the turn ended first.
	private func settlePending() {
		for (item, index) in pending.values where item < items.count && index < items[item].steps.count {
			items[item].steps[index].running = false
			items[item].steps[index].meta = "No result"
		}
		pending.removeAll()
	}

	// ---- Writing to the agent ----

	// The message moves from the composer to the conversation at once, and comes back if it could not be sent.
	func send() async {
		guard let app else { return }
		let text = draft
		guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, ready, !running, !sending else { return }
		let branch = !started ? setup.flatMap { $0.branch.isEmpty ? nil : $0.branch } : nil
		sending = true
		error = nil
		checkoutError = nil
		status = branch.map { "Checking out \($0)" } ?? "Starting"
		resultShown = false
		startedAt = Date()
		setRunning(true)
		draft = ""
		let shown = make(.user, text: text, meta: Self.meta(model, effort))
		items.append(shown)
		sent = (shown.id, text)
		app.askToNotify()
		do {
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
				app.created(self, row)
				follow()
			}
			// Where the person is, for the times of a schedule the agent proposes in this session.
			var body: [String: Any] = ["text": text, "model": model, "effort": effort, "timezone": TimeZone.current.identifier]
			if let branch { body["branch"] = branch }
			let answer = try await app.api.object("POST", "/sessions/\(id!)/messages", body)
			if answer["accepted"] as? Bool != true { throw APIError(message: answer["reason"] as? String ?? "The message was not accepted.", code: answer["code"] as? String) }
			started = true
			app.touched(id!)
		} catch is SignedOut {
		} catch {
			setRunning(false)
			if let shown = sent { items.removeAll { $0.id == shown.id } }
			sent = nil
			draft = draft.isEmpty ? text : text + "\n" + draft
			let code = (error as? APIError)?.code
			if code == "checkout" { checkoutError = error.localizedDescription }
			if code == "claude-missing" { app.claudeEnded() }
			else if code != "checkout" || app.current !== self { app.report(error) }
		}
		sending = false
	}

	func stop() async {
		guard let id, running else { return }
		stopping = true
		status = "Stopping"
		_ = try? await app?.api.call("POST", "/sessions/\(id)/stop")
	}
}
