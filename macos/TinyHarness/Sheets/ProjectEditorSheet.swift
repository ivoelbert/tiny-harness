// Creating a project, changing its settings, and archiving it. Choosing a repository
// opens a second sheet over this one, as an Open panel would. Core/Projects.swift saves the project and searches
// GitHub.
#if os(macOS)
import AppKit
#else
import UIKit
#endif
import SwiftUI

struct ProjectEditorSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let projectId: String?
	@State private var name = ""
	@State private var repo = ""
	@State private var branch = "main"
	@State private var accountCheckout = false
	@State private var defaultModel: String?
	@State private var machine = Project.defaultMachine
	@State private var setup = ""
	@State private var error: String?
	@State private var saving = false
	@State private var picking = false
	@FocusState private var naming: Bool

	private var project: Project? { app.projects.first { $0.id == projectId } }
	private var tooLong: Bool { setup.utf16.count > Project.setupLimit }

	var body: some View {
		SheetPage(title: projectId == nil ? "New Project" : "Project Settings", lede: projectId == nil ? "Group related sessions and give them their own repository and connections." : nil) {
			Section {
				SheetField("Name", text: $name, focus: $naming)
					.onSubmit(submit)
					.onChange(of: name) { if name.count > 64 { name = String(name.prefix(64)) } }
					.accessibilityIdentifier("project-name")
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
			Section {
				let models = app.newSessionModels
				Picker("Default model", selection: $defaultModel) {
					Text("Last used").tag(String?.none)
					if let defaultModel, !models.contains(where: { $0.value == defaultModel }) {
						Text("\(SessionModel.meta(defaultModel, nil)) (unavailable)").tag(Optional(defaultModel)).disabled(true)
					}
					ForEach(models, id: \.value) { Text($0.label).tag(Optional($0.value)) }
				}
				.accessibilityIdentifier("project-model")
			} footer: {
				SheetNote(text: "For new sessions and Slack. With Last used, Slack uses Opus.")
			}
			Section {
				DisclosureGroup("Machine and Setup") {
					Picker("Machine size", selection: $machine) {
						ForEach(Project.machines, id: \.value) { Text($0.label).tag($0.value) }
					}
					.accessibilityIdentifier("project-machine")
					.padding(.top, 6)
					SheetNote(text: "Larger machines cost more. Applies to new sessions and their threads.")
					VStack(alignment: .leading, spacing: 6) {
						Text("Setup script (Bash)")
						ScriptEditor(text: $setup).frame(height: 96)
						SheetNote(text: "Optional. Runs in /workspace on fresh machines. We can reuse the result for the same revision. Don’t include secrets or change anything outside the machine.")
					}
					.padding(.top, 10)
				}
				if tooLong { SheetError(text: "Keep the setup script to 8,000 characters or fewer.") }
			}
			if let error { Section { SheetError(text: error) } }
		}
		.toolbar {
			if projectId != nil {
				ToolbarItem(placement: .sheetAside) { Button("Archive", role: .destructive, action: archive).disabled(saving) }
			}
			ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
			ToolbarItem(placement: .confirmationAction) {
				Button(projectId == nil ? "Create" : "Save", action: submit).disabled(saving || tooLong)
			}
		}
		.sheet(isPresented: $picking) { SheetStack { RepoPicker(search: RepoSearch(app: app), pick: choose) } }
		.onAppear {
			if let project {
				name = project.name
				repo = project.repo
				branch = project.branch
				accountCheckout = project.accountCheckout
				defaultModel = project.defaultModel
				machine = project.machine
				setup = project.setup
			}
			naming = true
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
		guard !saving, !tooLong else { return }
		save([
			"name": name, "repo": repo, "accountCheckout": accountCheckout, "branch": branch.trimmingCharacters(in: .whitespacesAndNewlines),
			"defaultModel": defaultModel.map { $0 as Any } ?? NSNull(), "machine": machine, "setup": setup,
		])
	}

	// Archiving keeps the project as it was saved, not what is in the form.
	private func archive() {
		guard let project, !saving else { return }
		save(project.fields.merging(["archived": true]) { $1 })
	}

	private func save(_ data: [String: Any]) {
		saving = true
		let creating = projectId == nil
		Task {
			do {
				let saved = try await app.saveProject(project, data)
				dismiss()
				// A new project is there to work in: a new session starts in it, with the words already written.
				if creating { app.fresh(saved.id, carry: true) }
			} catch is SignedOut {
			} catch {
				self.error = error.localizedDescription
			}
			saving = false
		}
	}
}

// Bash needs literal quotes and double hyphens. TextEditor has no switch for the system's smart substitutions.
#if os(macOS)
private struct ScriptEditor: NSViewRepresentable {
	@Binding var text: String

	func makeCoordinator() -> Coordinator { Coordinator($text) }

	func makeNSView(context: Context) -> NSScrollView {
		let scroll = NSTextView.scrollableTextView()
		scroll.autohidesScrollers = true
		let field = scroll.documentView as! NSTextView
		field.textContainerInset = NSSize(width: 3, height: 6)
		field.delegate = context.coordinator
		field.isRichText = false
		field.isAutomaticQuoteSubstitutionEnabled = false
		field.isAutomaticDashSubstitutionEnabled = false
		field.isAutomaticTextReplacementEnabled = false
		field.isAutomaticSpellingCorrectionEnabled = false
		field.allowsUndo = true
		field.font = .monospacedSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
		field.setAccessibilityLabel("Setup script")
		field.setAccessibilityIdentifier("project-setup")
		return scroll
	}

	func updateNSView(_ scroll: NSScrollView, context: Context) {
		if let field = scroll.documentView as? NSTextView, field.string != text { field.string = text }
	}

	final class Coordinator: NSObject, NSTextViewDelegate {
		let text: Binding<String>
		init(_ text: Binding<String>) { self.text = text }

		func textDidChange(_ notification: Notification) {
			if let field = notification.object as? NSTextView { text.wrappedValue = field.string }
		}
	}
}

#else
private struct ScriptEditor: UIViewRepresentable {
	@Binding var text: String

	func makeCoordinator() -> Coordinator { Coordinator($text) }

	func makeUIView(context: Context) -> UITextView {
		let field = UITextView()
		field.delegate = context.coordinator
		field.backgroundColor = .clear
		field.smartQuotesType = .no
		field.smartDashesType = .no
		field.autocorrectionType = .no
		field.autocapitalizationType = .none
		field.spellCheckingType = .no
		field.font = .monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .footnote).pointSize, weight: .regular)
		field.textContainerInset = UIEdgeInsets(top: 6, left: 0, bottom: 6, right: 0)
		field.textContainer.lineFragmentPadding = 0
		field.text = text
		field.accessibilityLabel = "Setup script"
		field.accessibilityIdentifier = "project-setup"
		return field
	}

	func updateUIView(_ field: UITextView, context: Context) {
		if field.text != text { field.text = text }
	}

	final class Coordinator: NSObject, UITextViewDelegate {
		let text: Binding<String>
		init(_ text: Binding<String>) { self.text = text }

		func textViewDidChange(_ field: UITextView) { text.wrappedValue = field.text }
	}
}
#endif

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
