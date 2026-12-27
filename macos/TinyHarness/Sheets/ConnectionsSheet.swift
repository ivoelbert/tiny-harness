// MCP connections for the account (a nil project) or for one project: what the project uses, with one button each, the
// person's own servers, and a form that adds one. Core/Connections.swift holds the servers and the form's rules.
import SwiftUI

struct ConnectionsSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@Environment(\.isPage) private var isPage
	let projectId: String?
	var target: String? = nil
	var completed: (() -> Void)? = nil
	// A service without a sign-in, whose form opens for this person's token.
	var token: Suggestion? = nil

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
	// Whether a new server is for everyone in the project.
	@State private var everyone = true

	private var project: Project? { app.projects.first { $0.id == projectId } }
	private var servers: [Server] {
		app.mcp.servers(for: projectId).filter { (target == nil || $0.name == target) && ($0.builtin?.ready != false || $0.oauth.signedIn) }
	}
	// What the project itself uses: GitHub, and the services it names. A card's sheet is about one server alone.
	private var github: Server? { target == nil && project != nil ? servers.first { $0.name == "github" } : nil }
	private var declared: [Suggestion] {
		guard target == nil, let project else { return [] }
		return project.suggested.filter { item in servers.contains { $0.name == item.name } || !app.mcp.servers(for: projectId).contains { $0.name == item.name } }
	}
	private var rest: [Server] {
		let shown = Set(declared.map(\.name))
		return servers.filter { $0.name != github?.name && !shown.contains($0.name) }
	}

	var body: some View {
		SheetPage(
			title: project.map { "\($0.name) Connections" } ?? (isPage ? "Connections" : "Account Connections"),
			lede: project == nil
				? "GitHub works in all your projects. The others are for sessions without a project."
				: project?.isTeam == true
				? "New sessions you start here can use these. Everyone connects their own accounts."
				: "New sessions here can use these. Anyone you invite connects their own accounts.",
			width: 560
		) {
			if let error { Section { SheetError(text: error) } }
			if let project, github != nil || !declared.isEmpty {
				Section("This Project Uses") {
					if let github { githubRow(github, in: project) }
					ForEach(declared) { declaredRow($0, in: project) }
				}
			}
			if project == nil || target != nil || !rest.isEmpty || loading {
				Section {
					ForEach(rest) { row($0) }
					if rest.isEmpty && target == nil {
						if loading { ProgressView().controlSize(.small).frame(maxWidth: .infinity) } else { Text("No connections yet.").foregroundStyle(.secondary) }
					}
				} header: {
					if project != nil, target == nil, !rest.isEmpty { Text(rest.contains(where: \.connected) ? "Only You" : "Also Available") }
				}
			}
			// Adding a server is a button that turns into its form, so the whole of it can be clicked.
			if adding {
				Section("New Server") { fields }
			} else if target == nil {
				Section {
					LabeledContent {
						Button("Add Another Service…") { adding = true }.accessibilityIdentifier("add-server")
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
			if let token {
				fill(token)
				error = MCP.NeedsToken(service: token).localizedDescription
			}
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
					let connected = connectedLabel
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

	// GitHub is the person's one connection. A project only says whether its sessions may use it.
	private func githubRow(_ server: Server, in project: Project) -> some View {
		HStack(spacing: 12) {
			ServerMark(name: server.name, title: server.shownTitle, size: 32)
			VStack(alignment: .leading, spacing: 2) {
				Text(server.shownTitle).fontWeight(.medium)
				Text(server.account == .separate ? "Signed in just for this project"
					: server.account == nil ? "Clone, push and open pull requests as you, in every project"
					: server.oauth.signedIn ? "New sessions here push and open pull requests as you" : "Sessions here can’t push or open pull requests")
					.font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
			}
			Spacer(minLength: 8)
			switch server.account {
			case nil: actions(server)
			case .separate:
				let mine = app.servers.first { $0.name == "github" }?.oauth.signedIn == true
				Button(mine ? "Use Your Account" : "Disconnect") { use(mine, in: project) }.disabled(busy != nil)
			case .connected:
				Toggle("Let sessions in this project use GitHub as you", isOn: Binding { server.oauth.signedIn } set: { use($0, in: project) })
					.labelsHidden().toggleStyle(.switch).disabled(busy != nil)
					.accessibilityIdentifier("project-github")
			}
		}
		.padding(.vertical, 2)
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("server-github")
	}

	private func use(_ on: Bool, in project: Project) {
		error = nil
		busy = "github"
		Task {
			do { try await app.mcp.useGithub(on, in: project.id) } catch { failed(error) }
			busy = nil
		}
	}

	// A service everyone in the project is asked for, which each person connects with their own account.
	private func declaredRow(_ item: Suggestion, in project: Project) -> some View {
		let mine = servers.first { $0.name == item.name }
		let connected = mine?.connected == true
		return HStack(spacing: 12) {
			ServerMark(name: item.name, title: item.title, size: 32)
			VStack(alignment: .leading, spacing: 2) {
				Text(item.title).fontWeight(.medium).lineLimit(1)
				if connected { connectedLabel } else {
					Text(MCP.host(item.url)).font(.callout).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).help(item.url)
				}
			}
			Spacer(minLength: 8)
			if connected, let mine {
				// Disconnecting forgets the person's own credential. The project goes on asking for it.
				Button("Disconnect") { act(mine, signIn: false) }
					.disabled(busy != nil)
					.accessibilityLabel("Disconnect \(item.title)")
			} else {
				Button(opening == item.name ? "Opening…" : "Connect") { connect(item, in: project) }
					.disabled(opening != nil || busy != nil)
					.accessibilityLabel("Connect \(item.title)")
			}
			if !project.archived && app.manages(project) {
				Button { change(item.name) { try await app.suggest(project.suggested.filter { $0 != item }, in: project) } } label: { Image(systemName: "xmark") }
					.buttonStyle(.borderless)
					.disabled(busy != nil)
					.help("Remove \(item.title) from the project")
					.accessibilityLabel("Remove \(item.title) from the project")
			}
		}
		.padding(.vertical, 2)
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("declared-\(item.name)")
	}

	private var connectedLabel: some View {
		Label("Connected", systemImage: "checkmark.circle.fill").font(.callout).foregroundStyle(.tint).labelStyle(.titleAndIcon).fixedSize()
	}

	// Changes what the project uses, for everyone in it.
	private func change(_ name: String, _ work: @escaping @MainActor () async throws -> Void) {
		let scope = projectId
		error = nil
		busy = name
		Task {
			do { try await work() } catch { failed(error) }
			busy = nil
		}
	}

	private func fill(_ item: Suggestion) {
		form = ServerForm()
		form.url = item.url
		form.name = item.title
		form.token = true
		adding = true
	}

	// A server without OAuth needs this person's own token, so a failed sign-in opens the form with the rest filled in.
	private func connect(_ item: Suggestion, in project: Project) {
		error = nil
		opening = item.name
		Task {
			do { try await app.mcp.connect(item, project: project.id) } catch {
				if error is MCP.NeedsToken { fill(item) }
				failed(error)
			}
			opening = nil
		}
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
		if target == nil, server.connected, let project, app.canDeclare(server, in: project) {
			Button("Add to Project") { change(server.name) { try await app.declare([server], in: project) } }
				.disabled(busy != nil)
				.help("Ask everyone in \(project.name) to connect their own account to \(server.shownTitle)")
				.accessibilityLabel("Add \(server.shownTitle) to the project")
		}
		if server.oauth.signedIn {
			Button(builtin ? "Disconnect" : "Sign Out") { act(server, signIn: false) }
				.disabled(busy == server.name)
		} else if builtin || target != nil || !server.connected {
			Button(opens ? "Opening…" : builtin ? "Connect" : "Sign In") { act(server, signIn: true) }
				.disabled(busy == server.name || opening != nil || server.builtin?.ready == false)
		}
		if !builtin && target != nil {
			if !server.requiresOAuth { Button("Use without OAuth") { completed?() }.disabled(opening != nil) }
		} else if !builtin {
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
				} else if server.builtin == nil, project?.suggested.contains(where: { $0.name == server.name }) == true {
					try await app.mcp.remove(server.name, project: scope)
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
		if let project, app.manages(project), target == nil, !declared.contains(where: { $0.name == MCP.key(form.name) }) {
			Toggle(isOn: $everyone) {
				Text("Everyone in this project uses it")
				Text("They’re asked to connect their own account. Your token is never shared.")
			}
			.accessibilityIdentifier("server-everyone")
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
				if everyone, target == nil, let project, let saved = app.mcp.servers(for: scope).first(where: { $0.name == MCP.key(entry.title) }), app.canDeclare(saved, in: project) {
					try await app.declare([saved], in: project)
				}
				form = ServerForm()
				adding = false
				if !entry.headers.isEmpty { completed?() }
			} catch { failed(error) }
			saving = false
		}
	}
}
