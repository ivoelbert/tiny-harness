// A Slack workspace serves all of this account’s projects. The picker over this sheet changes only the channels for the project on show.
import SwiftUI

struct ChannelsSheet: View {
	@Environment(AppModel.self) private var app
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
						if app.me?.admin == true {
							Link("Set Up Slack", destination: URL(string: "https://github.com/ivoelbert/tiny-harness/blob/main/docs/slack.md")!)
						} else {
							Text("Ask the owner to enable Slack for this workspace.")
						}
					}
				}
			} else if error == nil { SheetProgress(title: "Loading Slack workspaces…") }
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
				Text(model.managed ? "Connect your Slack account once per workspace, then choose channels for this project."
					: "Connect your Slack account to start sessions from this project’s channels.")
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
					Button(model.managed ? "Choose…" : "View…") { error = nil; picker = workspace }
						.fixedSize().accessibilityLabel("\(model.managed ? "Choose channels" : "Channels") in \(workspace.name)")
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
				Text("A thread is one session, shared with this project. It belongs to whoever started it and runs on their plan and connections, including when someone else in the channel mentions @Tiny in it. DMs stay private.")
				Text("Questions appear in this project with a Slack mark. They expire after 7 days of inactivity unless you keep the session or ask Tiny to make changes.")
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
		SheetPage(title: model.managed ? "Choose Channels" : "\(workspace.name) Channels", lede: model.managed ? "Connect channels in \(workspace.name) to \(model.name). For private channels, invite Tiny in Slack first." : "An admin chooses the channels of \(model.name).", width: 480) {
			if model.managed { choices } else {
				if let error { Section { SheetError(text: error) } }
				Section {
					if workspace.channels.isEmpty { Text("No channels connected.").foregroundStyle(.secondary) }
					ForEach(workspace.channels) { name($0) }
				}
			}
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
		.task { if model.managed { await load() } }
	}

	private func name(_ channel: SlackChannel) -> some View {
		Label(channel.name, systemImage: channel.isPrivate ? "lock" : "number").lineLimit(1)
	}

	@ViewBuilder private var choices: some View {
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
				SheetProgress(title: "Loading channels…")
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
			name(channel)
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
