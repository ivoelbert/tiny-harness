// Creating a project, changing its settings, and archiving it. Choosing a repository
// opens a second sheet over this one, as an Open panel would. Core/Projects.swift saves the project and searches
// GitHub.
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct ProjectEditorSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let projectId: String?
	@State private var name = ""
	@State private var emblem = Emblem.more(1)[0]
	@State private var icon = IconChange.none
	@State private var choosing = false
	// Where the person said the icon is, which opens once the popover is gone.
	@State private var source: IconSource?
	@State private var browsing = false
	@State private var photos = false
	@State private var photo: PhotosPickerItem?
	@State private var reading = false
	@State private var repo = ""
	@State private var branch = "main"
	@State private var accountCheckout = false
	@State private var defaultModel: String?
	@State private var machine = Project.defaultMachine
	@State private var mac = false
	@State private var instructions = ""
	@State private var error: String?
	@State private var saving = false
	@State private var picking = false
	@State private var showingTools = false
	@State private var showingConnections = false
	@FocusState private var naming: Bool

	private var project: Project? { app.projects.first { $0.id == projectId } }
	// A developer changes only what is their own.
	private var managed: Bool { project.map(app.manages) ?? true }

	var body: some View {
		SheetPage(title: projectId == nil ? "New Project" : "Project Settings", lede: projectId == nil ? "Group related sessions and give them their own repository and connections." : nil) {
			if managed { work }
			Section {
				let models = app.newSessionModels
				Picker(project?.isTeam == true ? "Your default model" : "Default model", selection: $defaultModel) {
					Text("Last used").tag(String?.none)
					if let defaultModel, !models.contains(where: { $0.value == defaultModel }) {
						Text("\(defaultModel) (unavailable)").tag(Optional(defaultModel)).disabled(true)
					}
					ForEach(models, id: \.value) { Text($0.label).tag(Optional($0.value)) }
				}
				.accessibilityIdentifier("project-model")
			} footer: {
				SheetNote(text: "For new sessions and Slack. With Last used, Slack picks a connected plan.")
			}
			if managed { computers }
			if let project { tools(of: project) }
			if let error { Section { SheetError(text: error) } }
		}
		.toolbar {
			if projectId != nil && project?.owner == nil {
				ToolbarItem(placement: .sheetAside) { Button("Archive", role: .destructive, action: archive).disabled(saving) }
			}
			ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
			ToolbarItem(placement: .confirmationAction) {
				Button(projectId == nil ? "Create" : "Save", action: submit).disabled(saving || reading)
			}
		}
		.sheet(isPresented: $showingTools) { if let projectId { SheetStack { ToolsSheet(projectId: projectId) } } }
		.sheet(isPresented: $showingConnections) { if let projectId { SheetStack { ConnectionsSheet(projectId: projectId) } } }
		.sheet(isPresented: $picking) { SheetStack { RepoPicker(search: RepoSearch(app: app), pick: choose) } }
		.onAppear {
			if let project {
				name = project.name
				emblem = project.shownEmblem
				repo = project.repo
				branch = project.branch
				accountCheckout = project.accountCheckout
				defaultModel = project.defaultModel
				machine = project.machine
				mac = project.mac == true
				instructions = project.instructions
			}
			// Leave room for the settings below the name when editing on iPhone.
			naming = project == nil || !Th.phone
		}
		.onChange(of: project?.mac) { mac = project?.mac == true }
	}

	// What it is called, where its sessions start and what they use.
	@ViewBuilder private var work: some View {
		Section {
			SheetField("Name", text: $name, focus: $naming)
				.onSubmit(submit)
				.onChange(of: name) { if name.count > 64 { name = String(name.prefix(64)) } }
				.accessibilityIdentifier("project-name")
			LabeledContent("Icon") {
				HStack(spacing: 10) {
					switch icon {
					case .new(let png): IconMark(image: ProjectIcon.read(png))
					case .none where project?.icon != nil: if let project { ProjectMark(project: project) }
					default: EmblemMark(emblem: emblem)
					}
					Button("Change…") { choosing = true }
						.accessibilityLabel("Change the icon")
						.accessibilityIdentifier("choose-emblem")
						.popover(isPresented: $choosing) {
							EmblemPicker(emblem: emblem, pictured: pictured, choose: { emblem = $0; dropIcon() }, remove: dropIcon) { source = $0 }
								.onDisappear(perform: browse)
						}
				}
			}
			.fileImporter(isPresented: $browsing, allowedContentTypes: [.image]) { result in
				guard case .success(let file) = result else { return }
				read {
					let opened = file.startAccessingSecurityScopedResource()
					defer { if opened { file.stopAccessingSecurityScopedResource() } }
					return try? Data(contentsOf: file)
				}
			}
			.photosPicker(isPresented: $photos, selection: $photo, matching: .images)
			.onChange(of: photo) {
				guard let photo else { return }
				self.photo = nil
				read { try? await photo.loadTransferable(type: Data.self) }
			}
		}
		Section {
			LabeledContent("Repository") {
				HStack(spacing: 8) {
					if !repo.isEmpty { Text(repo).lineLimit(1).truncationMode(.middle).help(repo) }
					Button(repo.isEmpty ? "Choose from GitHub…" : "Change…") { picking = true }
						.accessibilityIdentifier("choose-repo")
					if !repo.isEmpty {
						Button { removeRepo() } label: { Image(systemName: "xmark.circle.fill") }
							.buttonStyle(.borderless)
							.help("Remove the repository")
							.accessibilityLabel("Remove the repository")
					}
				}
			}
			// The branch of an existing project can change. A new one starts on the repository's default.
			if projectId != nil && !repo.isEmpty {
				SheetField("Starting branch", text: $branch)
					.typedExactly()
					.onSubmit(submit)
					.onChange(of: branch) { if branch.count > 200 { branch = String(branch.prefix(200)) } }
			}
		} footer: {
			if repo.isEmpty {
				SheetNote(text: "Optional. Without one, sessions start in an empty workspace.")
			} else {
				SheetNote(text: projectId != nil ? "Changes apply to new sessions only." : "New sessions start on \(branch)\(accountCheckout ? " using your GitHub account" : "").")
			}
		}
		if let project { connections(of: project) }
		Section {
			TextEditor(text: $instructions)
				.font(.body)
				.frame(height: 96)
				.scrollContentBackground(.hidden)
				.overlay(alignment: .topLeading) {
					if instructions.isEmpty {
						Text("What should every agent know about this project?").foregroundStyle(.tertiary).padding(.leading, 5).padding(.top, Th.phone ? 8 : 0).allowsHitTesting(false)
					}
				}
				.accessibilityLabel("Instructions")
				.accessibilityIdentifier("project-instructions")
		} header: {
			Text("Instructions")
		} footer: {
			SheetNote(text: "Agents read this in every new session. Everyone in the project can see it, so keep secrets out.")
		}
	}

	private var pictured: Bool {
		switch icon {
		case .none: project?.icon != nil
		case .new: true
		case .remove: false
		}
	}

	private func dropIcon() { icon = project?.icon == nil ? .none : .remove }

	private func browse() {
		switch source {
		case .file: browsing = true
		case .photos: photos = true
		case nil: break
		}
		source = nil
	}

	private func read(_ bytes: @escaping @Sendable () async -> Data?) {
		reading = true
		error = nil
		Task {
			let png = await Task.detached { await bytes().flatMap { ProjectIcon.make(from: $0) ?? Self.vector($0) } }.value
			if let png { icon = .new(png) } else { error = "Couldn’t read that image. Try a PNG or JPEG." }
			reading = false
		}
	}

	// ImageIO reads no SVG. The Mac can draw one.
	nonisolated private static func vector(_ data: Data) -> Data? {
		#if os(macOS)
		guard let image = NSImage(data: data), image.size.width > 0, image.size.height > 0 else { return nil }
		let scale = 1024 / max(image.size.width, image.size.height)
		var box = CGRect(x: 0, y: 0, width: image.size.width * scale, height: image.size.height * scale)
		return image.cgImage(forProposedRect: &box, context: nil, hints: nil).flatMap(ProjectIcon.make)
		#else
		return nil
		#endif
	}

	// Where its sessions run.
	@ViewBuilder private var computers: some View {
		if app.me?.mac == true {
			Section {
				Toggle("Allow a cloud Mac", isOn: $mac)
					.accessibilityIdentifier("project-mac")
			} footer: {
				SheetNote(text: Project.macDisclosure)
			}
		}
		Section {
			Picker("Machine size", selection: $machine) {
				ForEach(Project.machines, id: \.value) { Text($0.label).tag($0.value) }
			}
			.accessibilityIdentifier("project-machine")
		} footer: {
			SheetNote(text: "Larger machines cost more. Applies to new sessions and their threads.")
		}
	}

	// Connections has its own sheet, which saves as it goes, so the form only says what it holds.
	private func connections(of project: Project) -> some View {
		Section {
			LabeledContent("Connections") {
				HStack(spacing: 8) {
					let names = project.services.joined(separator: ", ")
					Text(names.isEmpty ? "None yet" : names).lineLimit(1).truncationMode(.tail).help(names)
					Button("Show…") { showingConnections = true }
						.fixedSize()
						.accessibilityLabel("Show connections").accessibilityIdentifier("project-connections")
				}
			}
		}
	}

	private func tools(of project: Project) -> some View {
		Section {
			LabeledContent("Tools") {
				HStack(spacing: 8) {
					let names = project.tools.map(\.label).joined(separator: ", ")
					Text(names.isEmpty ? "None yet" : names).lineLimit(1).truncationMode(.tail).help(names)
					Button("Show…") { showingTools = true }
						.fixedSize()
						.accessibilityLabel("Show tools").accessibilityIdentifier("project-tools")
				}
			}
		} footer: {
			SheetNote(text: "Installed in every new session.")
		}
	}

	private func choose(_ item: Repo, _ account: Bool) {
		repo = item.repo
		branch = item.branch
		accountCheckout = account
		if name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
			name = String((item.repo.split(separator: "/").last ?? "").prefix(64))
		}
	}

	private func removeRepo() {
		repo = ""
		branch = "main"
		accountCheckout = false
	}

	// The Worker checks every field and words what is wrong (parseProject in src/projects.ts), so the form sends what
	// it has and shows that answer.
	private func submit() {
		guard !saving else { return }
		if let project, !managed { return finish { try await app.chooseModel(defaultModel, in: project) } }
		// One its id gives stays unsaved, as it was.
		let chosen = emblem == project?.shownEmblem ? project?.emblem : emblem
		var data: [String: Any] = [
			"name": name, "repo": repo, "accountCheckout": accountCheckout, "branch": branch.trimmingCharacters(in: .whitespacesAndNewlines),
			"defaultModel": defaultModel.map { $0 as Any } ?? NSNull(), "machine": machine, "mac": mac, "instructions": instructions,
		]
		data["emblem"] = chosen
		data["image"] = icon.field
		save(data)
	}

	// Archiving keeps the project as it was saved, not what is in the form.
	private func archive() {
		guard let project, !saving else { return }
		save(project.fields.merging(["archived": true]) { $1 })
	}

	private func save(_ data: [String: Any]) {
		let creating = projectId == nil
		finish {
			let saved = try await app.saveProject(project, data)
			// A new project is there to work in: a new session starts in it, with the words already written.
			if creating { app.fresh(saved.id, carry: true) }
		}
	}

	private func finish(_ work: @escaping @MainActor () async throws -> Void) {
		saving = true
		Task {
			do {
				try await work()
				dismiss()
			} catch is SignedOut {
			} catch {
				self.error = error.localizedDescription
			}
			saving = false
		}
	}
}

// ---- Choosing an icon ----

private enum IconSource { case file, photos }

// A dozen emblems to choose from, the one it has first, or a picture of the person's own. The emblems stay put until the
// person asks for others.
private struct EmblemPicker: View {
	@Environment(\.dismiss) private var dismiss
	let emblem: String
	// A picture shows instead of the emblem.
	let pictured: Bool
	let choose: (String) -> Void
	let remove: () -> Void
	let browse: (IconSource) -> Void
	@State private var offered: [String] = []

	var body: some View {
		// Words alone need room between them for a finger.
		VStack(spacing: Th.phone ? 20 : 12) {
			Grid(horizontalSpacing: 8, verticalSpacing: 8) {
				ForEach(0 ..< 3) { row in
					GridRow {
						ForEach(0 ..< 4) { column in
							let index = row * 4 + column
							if index < offered.count { option(offered[index], index) }
						}
					}
				}
			}
			Button("Show Others", action: offer).accessibilityIdentifier("more-emblems")
			Divider()
			#if os(macOS)
			Button("Choose an Image…") { from(.file) }.accessibilityIdentifier("upload-icon")
			#else
			Button("Choose a Photo…") { from(.photos) }.accessibilityIdentifier("upload-photo")
			Button("Choose a File…") { from(.file) }.accessibilityIdentifier("upload-icon")
			#endif
			if pictured {
				Button("Remove the Image") { remove(); dismiss() }.accessibilityIdentifier("remove-icon")
			}
		}
		.fixedSize(horizontal: true, vertical: false)
		.padding(14)
		.presentationCompactAdaptation(.popover)
		.onAppear(perform: offer)
	}

	private func from(_ source: IconSource) {
		browse(source)
		dismiss()
	}

	private func option(_ value: String, _ index: Int) -> some View {
		Button {
			choose(value)
			dismiss()
		} label: {
			EmblemMark(emblem: value, size: 44)
				.overlay { if value == emblem && !pictured { EmblemMark.corner(44).inset(by: -1.5).stroke(Th.blueMark, lineWidth: 2) } }
		}
		.buttonStyle(.borderless)
		.accessibilityLabel("Emblem \(index + 1)")
		.accessibilityAddTraits(value == emblem && !pictured ? .isSelected : [])
		.accessibilityIdentifier("emblem-\(index + 1)")
	}

	private func offer() { offered = [emblem] + Emblem.more(11, besides: [emblem]) }
}

// ---- Choosing a GitHub repository ----

// A list to choose from, as in an Open panel: a click selects, and Choose, Return, or a double click takes it.
private struct RepoPicker: View {
	@Environment(\.dismiss) private var dismiss
	@State var search: RepoSearch
	let pick: (Repo, Bool) -> Void
	@State private var selected: String?
	@FocusState private var typing: Bool

	private var repos: [String: (Repo, Bool)] {
		var found: [String: (Repo, Bool)] = [:]
		for line in search.lines { if case .repo(let repo, let account) = line { found[repo.repo] = (repo, account) } }
		return found
	}

	var body: some View {
		VStack(spacing: 0) {
			TextField("Find a GitHub repository", text: $search.query)
				.textFieldStyle(.roundedBorder)
				.controlSize(.large)
				.typedExactly()
				.focused($typing)
				// The arrow keys walk the list from the field, as they do in Spotlight.
				.onKeyPress(.downArrow) { step(1); return .handled }
				.onKeyPress(.upArrow) { step(-1); return .handled }
				.onSubmit(choose)
				.padding(16)
				.accessibilityIdentifier("repo-search")
			Divider()
			ScrollViewReader { scroller in
				List(selection: $selected) {
					ForEach(search.lines) { line in row(line) }
				}
				.listStyle(.inset)
				.contextMenu(forSelectionType: String.self) { _ in } primaryAction: { _ in choose() }
				.onChange(of: selected) { if let selected { scroller.scrollTo("repo \(selected)") } }
			}
		}
		#if os(macOS)
		.frame(width: 480, height: 440)
		#else
		// A touch has no second click to give, so a tap on a repository takes it.
		.onChange(of: selected) { if selected != nil { choose() } }
		.navigationTitle("Repository")
		.navigationBarTitleDisplayMode(.inline)
		#endif
		.toolbar {
			ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
			ToolbarItem(placement: .confirmationAction) { Button("Choose", action: choose).disabled(selected.flatMap { repos[$0] } == nil) }
		}
		.task { await search.start() }
		.onAppear { typing = true }
		.onChange(of: search.query) { selected = nil }
	}

	@ViewBuilder private func row(_ line: RepoSearch.Line) -> some View {
		switch line {
		case .label(let text):
			Text(text).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary).selectionDisabled()
		case .note(let text):
			Text(text).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true).selectionDisabled()
		case .pending(let text):
			HStack(spacing: 8) {
				ProgressView().controlSize(.small)
				Text(text).foregroundStyle(.secondary)
			}
			.selectionDisabled()
		case .error(let text):
			SheetError(text: text).selectionDisabled()
		case .repo(let repo, _):
			HStack(spacing: 8) {
				Image(systemName: repo.isPrivate ? "lock" : "book.closed").foregroundStyle(.secondary).frame(width: 16)
				Text(repo.repo).lineLimit(1).truncationMode(.middle)
				Spacer(minLength: 12)
				Text(repo.branch).foregroundStyle(.secondary).lineLimit(1)
			}
			.tag(repo.repo)
			.help(repo.repo)
		case .action(let title, let action):
			Button(title) { Task { await search.run(action) } }
				.sheetLink()
				.disabled(search.paging || search.connecting)
				.selectionDisabled()
		}
	}

	private func step(_ by: Int) {
		let names = search.lines.compactMap { line -> String? in
			if case .repo(let repo, _) = line { return repo.repo }
			return nil
		}
		guard !names.isEmpty else { return }
		let at = selected.flatMap { names.firstIndex(of: $0) }
		selected = names[at.map { min(max($0 + by, 0), names.count - 1) } ?? (by > 0 ? 0 : names.count - 1)]
	}

	private func choose() {
		// Return in the field with nothing selected takes the only match, or searches by name.
		let found = repos
		if let selected, let (repo, account) = found[selected] {
			pick(repo, account)
			dismiss()
		} else if found.count == 1, let (repo, account) = found.values.first {
			pick(repo, account)
			dismiss()
		} else if let lookup = search.lines.compactMap({ line -> RepoSearch.Action? in
			if case .action(_, let action) = line, case .search = action { return action }
			return nil
		}).first {
			Task { await search.run(lookup) }
		}
	}
}
