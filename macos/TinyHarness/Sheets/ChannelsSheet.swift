// Slack workspaces are shared. The picker over this sheet changes only the channels for the project on show.
import SwiftUI

struct ChannelsSheet: View {
	@Environment(\.dismiss) private var dismiss
	@State var model: ProjectChannels
	@State var team: String?
	@State private var picker: SlackWorkspace?
	@State private var opening = false
	@State private var error: String?

	var body: some View {
		SheetPage(title: "\(model.name) Channels", width: 520) {
			if let error {
				Section {
					SheetError(text: error)
					if model.ready == nil || team != nil { Button("Try Again") { Task { await load() } } }
				}
			}
			if let ready = model.ready {
				if ready { workspaces } else {
					Section {
						Text("Ask your deployment admin to enable Slack before you add Tiny to a workspace.")
						Link("Slack Setup Guide", destination: URL(string: "https://github.com/ivoelbert/tiny-harness/blob/main/docs/slack.md")!)
					}
				}
			} else if error == nil { ChannelProgress(title: "Loading Slack workspaces…") }
		}
		.toolbar {
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.disabled(opening) }
		}
		.interactiveDismissDisabled(opening)
		.sheet(item: $picker) { workspace in
			SheetStack { ChannelPicker(model: model, workspace: workspace, directory: ChannelDirectory(channels: workspace.channels)) }
		}
		.task { if model.ready == nil { await load() } }
	}

	private var workspaces: some View {
		Section {
			if !model.active {
				Text("Restore this project to connect new channels.")
			} else if model.workspaces.isEmpty {
				Text("Authorize Tiny once per Slack workspace, then choose channels for this project.")
			}
			ForEach(model.workspaces) { workspace in
				HStack(spacing: 12) {
					ServerMark(name: "slack", title: "Slack", size: 32)
					VStack(alignment: .leading, spacing: 2) {
						Text(workspace.name).fontWeight(.medium).lineLimit(1).help(workspace.name)
						let names = workspace.channels.map { "#\($0.name)" }.joined(separator: ", ")
						Text(names.nonEmpty ?? "No channels connected").font(.callout).foregroundStyle(.secondary).lineLimit(2).help(names)
					}
					Spacer(minLength: 0)
					Button("Choose…") { error = nil; picker = workspace }
						.fixedSize().accessibilityLabel("Choose channels in \(workspace.name)")
						.accessibilityIdentifier("choose-\(workspace.id)")
				}
			}
			if model.active {
				Button(action: install) {
					BusyLabel(title: model.workspaces.isEmpty ? "Add to Slack…" : "Add Slack Workspace…", busy: opening)
				}
				.accessibilityIdentifier("add-slack")
			}
		} footer: {
			VStack(alignment: .leading, spacing: 8) {
				Text("Mention @Tiny in a connected channel, or DM Tiny to choose an active project.")
				Text("Only the person who connected Slack can start a session. Then anyone can mention @Tiny in that thread to ask questions or make changes using the project’s model and connections. Everyone in the channel can read the replies.")
				Text("Find questions under Ephemeral. They expire after 7 days of inactivity unless you keep the session or ask Tiny to make changes.")
			}
			.font(.callout).fixedSize(horizontal: false, vertical: true)
		}
		.disabled(opening || team != nil)
	}

	private func install() {
		opening = true
		error = nil
		Task {
			defer { opening = false }
			do {
				team = try await model.install()
				await load()
			} catch is WebSheet.Cancelled {} catch is SignedOut {} catch { self.error = error.localizedDescription }
		}
	}

	// Keep the team through a failed refresh so Try Again doesn't ask for authorization twice.
	private func load() async {
		error = nil
		do {
			try await model.load()
			if let team, model.ready == true {
				guard let workspace = model.workspaces.first(where: { $0.id == team }) else {
					throw APIError(message: "The Slack workspace isn’t available yet.")
				}
				self.team = nil
				picker = workspace
			}
		} catch is SignedOut {} catch {
			if !Task.isCancelled { self.error = error.localizedDescription }
		}
	}
}

private struct ChannelPicker: View {
	@Environment(\.dismiss) private var dismiss
	let model: ProjectChannels
	let workspace: SlackWorkspace
	@State var directory: ChannelDirectory
	@State private var query = ""
	@State private var loading = true
	@State private var pageError: String?
	@State private var error: String?
	@State private var forgetting = false

	private var busy: Bool { forgetting || !model.saving.isEmpty }

	var body: some View {
		SheetPage(title: "Choose Channels", lede: "Connect channels in \(workspace.name) to \(model.name). For private channels, invite Tiny in Slack first.", width: 480) {
			Section {
				SheetField("Find", text: $query, prompt: "Channel name").typedExactly().accessibilityIdentifier("channel-search")
			}
			if let error { Section { SheetError(text: error) } }
			Section {
				let matches = directory.matching(query)
				ForEach(matches) { channel in row(channel) }
				if let pageError {
					SheetError(text: pageError)
					Button("Try Again") { Task { await load() } }
				} else if loading && directory.cursor.isEmpty {
					ChannelProgress(title: "Loading channels…")
				} else {
					if matches.isEmpty {
						SheetNote(text: !directory.cursor.isEmpty ? "No matches on these pages." : query.isEmpty ? "No channels found." : "No matching channels.")
					}
					if !directory.cursor.isEmpty {
						Button { Task { await load() } } label: { BusyLabel(title: "Load More", busy: loading) }.disabled(loading)
					}
				}
			}
			.disabled(forgetting)
		}
		.toolbar {
			ToolbarItem(placement: .sheetAside) {
				Button("Forget Workspace…", role: .destructive, action: forget).disabled(busy)
			}
			ToolbarItem(placement: .confirmationAction) {
				Button("Done") { dismiss() }.disabled(busy).accessibilityIdentifier("channels-done")
			}
		}
		.interactiveDismissDisabled(busy)
		.task { await load() }
	}

	private func row(_ channel: SlackChannel) -> some View {
		let title = channel.isPrivate ? "Private channel: \(channel.name)" : "#\(channel.name)"
		return Toggle(isOn: Binding {
			model.connected(channel, team: workspace.id)
		} set: { on in
			error = nil
			Task {
				do { try await model.set(channel, team: workspace.id, on: on) }
				catch is SignedOut {} catch { self.error = error.localizedDescription }
			}
		}) {
			Label(channel.name, systemImage: channel.isPrivate ? "lock" : "number").lineLimit(1)
		}
		.disabled(model.saving.contains(channel.id) || (!model.active && !model.connected(channel, team: workspace.id)))
		.help(title).accessibilityLabel(title).accessibilityIdentifier("channel-\(channel.id)")
	}

	private func load() async {
		loading = true
		pageError = nil
		defer { loading = false }
		do {
			let page = try await model.page(team: workspace.id, cursor: directory.cursor)
			directory.append(page)
		} catch is SignedOut {} catch {
			if !Task.isCancelled { pageError = error.localizedDescription }
		}
	}

	private func forget() {
		forgetting = true
		Task {
			defer { forgetting = false }
			do { if try await model.forget(workspace) { dismiss() } }
			catch is SignedOut {} catch { self.error = error.localizedDescription }
		}
	}
}

private struct ChannelProgress: View {
	let title: String
	@State private var slow = false

	var body: some View {
		ProgressView(title).controlSize(.small).frame(maxWidth: .infinity).opacity(slow ? 1 : 0)
			.listRowBackground(Color.clear)
			.task {
				try? await Task.sleep(for: .milliseconds(250))
				if !Task.isCancelled { slow = true }
			}
	}
}
