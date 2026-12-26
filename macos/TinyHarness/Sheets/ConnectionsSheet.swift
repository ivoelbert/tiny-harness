// MCP connections for the account (a nil project) or for one project: the built-in services with one button each,
// the person's own servers, and a form that adds one. Core/Connections.swift holds the servers and the form's rules.
import SwiftUI

struct ConnectionsSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@Environment(\.isPage) private var isPage
	let projectId: String?
	var target: String? = nil
	var completed: (() -> Void)? = nil

	@State private var error: String?
	@State private var loading = false
	// The server whose sign-in page is open, and the one signing out or being removed.
	@State private var opening: String?
	@State private var busy: String?
	@State private var adding = false
	@State private var form = ServerForm()
	@State private var saving = false
	@State private var incomplete = false
	@State private var presence = Presence()

	// Whether the sheet is still open, for work that ends after it closed. It can also be a page of
	// Settings, or the sheet of a card in a session, so AppModel.sheet does not say.
	private final class Presence { var open = true }

	private var project: Project? { app.projects.first { $0.id == projectId } }
	private var servers: [Server] {
		app.mcp.servers(for: projectId).filter { (target == nil || $0.name == target) && ($0.builtin?.ready != false || $0.oauth.signedIn) }
	}

	var body: some View {
		SheetPage(
			title: project.map { "\($0.name) Connections" } ?? (isPage ? "Connections" : "Account Connections"),
			lede: project == nil
				? "Sessions without a project use these services. Your GitHub account also lets you pick and clone repositories."
				: project?.isTeam == true
				? "Sessions you start in this project can use these services. Your accounts are yours alone."
				: "New sessions in this project can use these services. Connect a different account in each project.",
			width: 560
		) {
			if let error { Section { SheetError(text: error) } }
			Section {
				ForEach(servers) { row($0) }
				if servers.isEmpty && target == nil {
					if loading { ProgressView().controlSize(.small).frame(maxWidth: .infinity) } else { Text("No connections yet.").foregroundStyle(.secondary) }
				}
			}
			if target == nil, !adding, let project, !project.suggested.isEmpty {
				Section("Suggested in This Project") { ForEach(project.suggested) { suggestion($0, in: project) } }
			}
			// Adding a server is a button that turns into its form, so the whole of it can be clicked.
			if adding {
				Section("New Server") { fields }
			} else if target == nil {
				Section {
					LabeledContent {
						Button("Add Server…") { adding = true }.accessibilityIdentifier("add-server")
					} label: {
						SheetNote(text: "Any MCP server the agent can reach over HTTPS.")
					}
				}
			}
		}
		.sheetBar {
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
		.onAppear { presence.open = true }
		.onDisappear { presence.open = false }
		.task(id: projectId) {
			await load()
			if let target, servers.isEmpty { form.name = target; adding = true }
		}
	}

	// A project's servers load the first time they are needed.
	private func load() async {
		guard let projectId, app.mcp.byProject[projectId] == nil else { return }
		loading = true
		do { try await app.mcp.load(projectId) } catch is SignedOut {} catch {
			if !Task.isCancelled { self.error = error.localizedDescription }
		}
		loading = false
	}

	// ---- One server ----

	// On the Mac a server is one line: its mark, what it is, and what can be done with it. A phone's line is too short
	// to hold what a server needs beside its buttons, so there it goes under them at the row's whole width.
	private func row(_ server: Server) -> some View {
		VStack(alignment: .leading, spacing: 6) {
			HStack(spacing: 12) {
				ServerMark(name: server.name, title: server.shownTitle, size: 32)
				VStack(alignment: .leading, spacing: 2) {
					// Blue, because connecting it is what the person did. Beside the name where both fit, and under it on
					// a phone, so neither is ever broken across lines.
					let name = Text(server.shownTitle).fontWeight(.medium).lineLimit(1)
					let connected = Label("Connected", systemImage: "checkmark.circle.fill").font(.callout).foregroundStyle(.tint).labelStyle(.titleAndIcon).fixedSize()
					if server.oauth.signedIn {
						ViewThatFits(in: .horizontal) {
							HStack(spacing: 8) { name; connected }
							VStack(alignment: .leading, spacing: 2) { name; connected }
						}
					} else {
						name
					}
					if !Th.phone { details(server).font(.callout).foregroundStyle(.secondary).lineLimit(2) }
				}
				Spacer(minLength: 8)
				actions(server)
			}
			if Th.phone, !facts(server).isEmpty {
				VStack(alignment: .leading, spacing: 2) { details(server) }
					.font(.subheadline).foregroundStyle(.secondary)
					.fixedSize(horizontal: false, vertical: true)
					.padding(.leading, 44)
			}
		}
		.padding(.vertical, 2)
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("server-\(server.name)")
	}

	// A connection everyone in the project is offered, which each person makes with their own account.
	private func suggestion(_ item: Suggestion, in project: Project) -> some View {
		HStack(spacing: 12) {
			ServerMark(name: item.name, title: item.title, size: 32)
			VStack(alignment: .leading, spacing: 2) {
				Text(item.title).fontWeight(.medium).lineLimit(1)
				Text(MCP.host(item.url)).font(.callout).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).help(item.url)
			}
			Spacer(minLength: 8)
			if app.mcp.servers(for: projectId).contains(where: { $0.name == item.name }) {
				Text("Added").foregroundStyle(.secondary)
			} else {
				Button(opening == item.name ? "Opening…" : "Connect") { connect(item) }
					.disabled(opening != nil || busy != nil)
					.accessibilityLabel("Connect \(item.title)")
			}
			if !project.archived {
				Button { suggest(project.suggested.filter { $0 != item }, in: project, from: item.name) } label: { Image(systemName: "xmark") }
					.buttonStyle(.borderless)
					.disabled(busy != nil)
					.help("Stop suggesting \(item.title)")
					.accessibilityLabel("Stop suggesting \(item.title)")
			}
		}
		.padding(.vertical, 2)
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("suggested-\(item.name)")
	}

	private func suggest(_ suggested: [Suggestion], in project: Project, from name: String) {
		error = nil
		busy = name
		Task {
			do { try await app.suggest(suggested, in: project) } catch { failed(error) }
			busy = nil
		}
	}

	// A server without OAuth needs this person's own token, so a failed sign-in opens the form with the rest filled in.
	private func connect(_ item: Suggestion) {
		let scope = projectId
		error = nil
		opening = item.name
		Task {
			do {
				try await app.mcp.save(title: item.title, url: item.url, headers: [:], tools: nil, project: scope)
				try await app.mcp.signIn(item.name, project: scope)
			} catch is SignedOut {} catch is WebSheet.Cancelled {} catch {
				form = ServerForm()
				form.url = item.url
				form.name = item.title
				form.token = true
				adding = true
				self.error = "\(error.localizedDescription) If \(item.title) uses a token, add yours below."
			}
			opening = nil
		}
	}

	// Whether a server of the person's own can be suggested to the project: it is the project's, and not suggested yet.
	private func suggestable(_ server: Server) -> Project? {
		guard target == nil, server.builtin == nil, let project, project.isTeam, !project.archived, !project.suggested.contains(where: { $0.name == server.name }) else { return nil }
		return project
	}

	// What a server's row says under its name, a fact to a line.
	private func facts(_ server: Server) -> [String] {
		if server.builtin != nil { return [] }
		// A server of the person's own: where the agent calls it and where that goes, then how it signs in.
		let place = ["tiny mcp list \(server.name)", MCP.host(server.url)]
		let signIn = MCP.facts(server)
		return Th.phone ? place + signIn.components(separatedBy: " · ") : [place.joined(separator: " · "), signIn]
	}

	@ViewBuilder private func details(_ server: Server) -> some View {
		let facts = facts(server)
		ForEach(facts.indices, id: \.self) { index in
			if server.builtin != nil { Text(LocalizedStringKey(facts[index])).textSelection(.enabled) }
			else { Text(facts[index]).help(index == 0 ? server.url : facts[index]) }
		}
	}

	@ViewBuilder private func actions(_ server: Server) -> some View {
		let builtin = server.builtin != nil
		let opens = opening == server.name
		if server.oauth.signedIn {
			Button(builtin ? "Disconnect" : "Sign Out") { act(server, signIn: false) }
				.disabled(busy == server.name)
		} else {
			Button(opens ? "Opening…" : builtin ? "Connect" : "Sign In") { act(server, signIn: true) }
				.disabled(busy == server.name || opening != nil || server.builtin?.ready == false)
		}
		if !builtin && target != nil {
			if !server.requiresOAuth { Button("Use without OAuth") { completed?() }.disabled(opening != nil) }
		} else if !builtin {
			if let project = suggestable(server) {
				Button("Suggest") { suggest(project.suggested + [Suggestion(title: server.shownTitle, url: server.url, name: server.name)], in: project, from: server.name) }
					.disabled(busy != nil)
					.help("Suggest \(server.shownTitle) to everyone in \(project.name). Each person connects their own account.")
			}
			Button(role: .destructive) { remove(server) } label: { Image(systemName: "trash") }
				.buttonStyle(.borderless)
				.disabled(busy == server.name)
				.help("Remove \(server.shownTitle)")
				.accessibilityLabel("Remove \(server.shownTitle)")
		}
	}

	// A failure shows in this sheet while it is still the one open, and in an alert once it has closed.
	private func failed(_ error: Error) {
		if error is SignedOut || error is WebSheet.Cancelled { return }
		if presence.open { self.error = error.localizedDescription } else { app.report(error) }
	}

	private func act(_ server: Server, signIn: Bool) {
		let scope = projectId
		error = nil
		if signIn { opening = server.name } else { busy = server.name }
		Task {
			do {
				if signIn {
					try await app.mcp.signIn(server.name, project: scope)
					if target == server.name { completed?() }
				} else { try await app.mcp.signOut(server.name, project: scope) }
			} catch { failed(error) }
			if signIn { opening = nil } else { busy = nil }
		}
	}

	private func remove(_ server: Server) {
		let scope = projectId
		Task {
			let sure = await Platform.confirm(Question(title: "Remove \(server.shownTitle)?", message: "Its stored credential is deleted, and sessions can no longer use it.", confirm: "Remove"))
			guard sure else { return }
			error = nil
			busy = server.name
			do { try await app.mcp.remove(server.name, project: scope) } catch { failed(error) }
			busy = nil
		}
	}

	// ---- Adding a server ----

	@ViewBuilder private var fields: some View {
		SheetField("URL", text: $form.url, prompt: "https://example.com/mcp")
			.typedExactly()
			.onSubmit(save)
			.accessibilityIdentifier("server-url")
		SheetField("Name", text: $form.name, prompt: "Example")
			.onSubmit(save)
			.disabled(target != nil)
			.accessibilityIdentifier("server-name")
		LabeledContent("List tools with", value: form.address)
		SheetField("Allowed tools", text: $form.tools, prompt: Th.phone ? "All, or names with commas" : "All tools, or names separated by commas")
			.typedExactly()
			.onSubmit(save)
		Toggle("Use a token in a header instead of OAuth", isOn: $form.token)
		if form.token {
			SheetField("Header", text: $form.header).typedExactly()
			SecureField("Value", text: $form.value, prompt: Text("Bearer …")).onSubmit(save)
		}
		if incomplete && form.entry == nil { SheetError(text: "Enter the server’s URL and a name for it.") }
		LabeledContent {
			Button("Cancel") {
				adding = false
				if target != nil { dismiss() }
				incomplete = false
				form = ServerForm()
			}
			.disabled(saving)
			Button { save() } label: { BusyLabel(title: "Save Server", busy: saving) }
				.disabled(saving)
				.accessibilityIdentifier("save-server")
		} label: {
			SheetNote(text: "A server that uses OAuth needs nothing more. Save it, then sign in.")
		}
	}

	private func save() {
		guard !saving else { return }
		guard let entry = form.entry else { return incomplete = true }
		let scope = projectId
		incomplete = false
		error = nil
		saving = true
		Task {
			do {
				try await app.mcp.save(title: entry.title, url: entry.url, headers: entry.headers, tools: entry.tools, project: scope)
				form = ServerForm()
				adding = false
				if !entry.headers.isEmpty { completed?() }
			} catch { failed(error) }
			saving = false
		}
	}
}
