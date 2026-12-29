// The project page and a request in a conversation open the same secure editor. Neither can read a saved value.
import SwiftUI

private let secretNotice = "Any code in this project’s interactive sessions and scheduled runs can read these environment variables. Changes apply next turn. Running processes may keep old values."

struct SecretsSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let projectId: String
	let adding: Bool
	@State private var secrets: [ProjectSecret]?
	@State private var editing: ProjectSecret?
	@State private var busy = false
	@State private var error: String?

	private var project: Project? { app.projects.first { $0.id == projectId } }
	private var active: Bool { project?.archived == false }
	private var editable: Bool { active && project.map(app.manages) == true }

	var body: some View {
		SheetPage(title: "\(project?.name ?? "Project") Secrets", lede: secretNotice, width: 520) {
			if let error {
				Section {
					SheetError(text: error)
					Button("Reload") { Task { await load() } }
				}
			}
			if let secrets {
				Section {
					if secrets.isEmpty { Text("No secrets yet.").foregroundStyle(.secondary) }
					ForEach(secrets) { secret in
						if editable {
							ViewThatFits(in: .horizontal) {
								HStack(spacing: 12) { name(secret); Spacer(minLength: 0); actions(secret) }
								VStack(alignment: .leading, spacing: 8) { name(secret); actions(secret) }
							}
						} else { name(secret) }
					}
					if editable { Button("Add Secret…", action: add).accessibilityIdentifier("add-secret") }
				} footer: {
					SheetNote(text: !active ? "Restore the project to change secrets." : editable ? "You can replace a value, but you can’t view it here after saving." : "An admin can add and change secrets.")
				}
				.disabled(busy)
			} else if error == nil { SheetProgress(title: "Loading secrets…") }
		}
		.toolbar {
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.disabled(busy && secrets != nil) }
		}
		.interactiveDismissDisabled(busy && secrets != nil)
		.sheet(item: $editing, onDismiss: { Task { await load() } }) { secret in
			SheetStack {
				SecretEditorSheet(project: project?.name ?? "Project", secret: secret) { entry, value, _ in
					_ = try await app.changeSecret(entry, in: projectId, action: .save, value: value)
				}
			}
		}
		.task {
			guard secrets == nil else { return }
			await load()
			if adding, editable, secrets != nil { add() }
		}
	}

	private func name(_ secret: ProjectSecret) -> some View {
		Text(verbatim: secret.name).monospaced().fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
	}

	private func actions(_ secret: ProjectSecret) -> some View {
		HStack(spacing: 16) {
			Button("Replace…") { editing = secret }.accessibilityLabel("Replace \(secret.name)")
			Button(role: .destructive) { remove(secret) } label: { Image(systemName: "trash") }
				.buttonStyle(.borderless).accessibilityLabel("Delete \(secret.name)").help("Delete \(secret.name)")
		}
		.fixedSize()
	}

	private func add() { editing = ProjectSecret(name: "", version: nil) }

	private func load() async {
		error = nil
		busy = true
		defer { busy = false }
		do { secrets = try await app.secrets(in: projectId) } catch is SignedOut {} catch {
			if !Task.isCancelled { secrets = nil; self.error = error.localizedDescription }
		}
	}

	private func remove(_ secret: ProjectSecret) {
		busy = true
		error = nil
		Task {
			defer { busy = false }
			do {
				if try await app.changeSecret(secret, in: projectId, action: .delete) { secrets?.removeAll { $0.id == secret.id } }
			} catch is SignedOut {} catch { self.error = error.localizedDescription }
		}
	}
}

struct SecretEditorSheet: View {
	@Environment(\.dismiss) private var dismiss
	@Environment(\.scenePhase) private var phase
	let project: String
	let secret: ProjectSecret
	var request: SecretRequest? = nil
	@State private var untilSleep = false
	private var temporary: Bool { request?.ephemeral == true || untilSleep }
	private var title: String {
		if temporary { return "Share Temporary Secret" }
		return secret.version == nil ? "Add Secret to \(project)" : "Replace Secret in \(project)"
	}
	private var notice: String {
		if !temporary { return secretNotice }
		return "From your next turn, commands in this chat can read the value until the machine sleeps. Project secrets stay unchanged."
	}

	let save: (ProjectSecret, String, SecretAction) async throws -> Void
	@State private var name = ""
	// Only the field owns this draft. Clear it before the request leaves, even if the Worker refuses the change.
	@State private var value = ""
	@State private var saving = false
	@State private var error: String?
	@FocusState private var naming: Bool
	@FocusState private var entering: Bool

	var body: some View {
		SheetPage(title: title, lede: notice) {
			Section {
				if secret.name.isEmpty {
					SheetField("Name", text: $name, prompt: "SERVICE_TOKEN", focus: $naming)
						.typedExactly().onSubmit { entering = true }.accessibilityIdentifier("secret-name")
				} else {
					LabeledContent("Name") { Text(verbatim: secret.name).monospaced().fixedSize(horizontal: false, vertical: true) }
				}
				if request?.ephemeral == false {
					Toggle("Only until this machine sleeps", isOn: $untilSleep)
				}
				LabeledContent("Value") {
					SecureField("Value", text: $value, prompt: Text(temporary || secret.version == nil ? "Secret value" : "New value"))
						.labelsHidden().privacySensitive().typedExactly().focused($entering)
						.multilineTextAlignment(.trailing).onSubmit(submit).accessibilityIdentifier("secret-value")
				}
				SheetError(text: error)
			} footer: {
				SheetNote(text: temporary ? "Code can keep copies of the value." : "The value goes directly to the project, not into chat. You can’t view it here after saving.")
			}
			.disabled(saving)
		}
		.toolbar {
			ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
			ToolbarItem(placement: .confirmationAction) {
				Button(action: submit) { BusyLabel(title: (temporary ? "Share" : secret.version == nil ? "Save" : "Replace") + (request == nil ? "" : " and Continue"), busy: saving) }
					.disabled(saving || value.isEmpty).accessibilityIdentifier("save-secret")
			}
		}
		.interactiveDismissDisabled(saving)
		.onAppear { if secret.name.isEmpty { naming = true } else { entering = true } }
		.onChange(of: phase) { if phase == .background { value = "" } }
		.onDisappear { value = "" }
	}

	private func submit() {
		guard !saving, !value.isEmpty else { return }
		let entry = secret.name.isEmpty ? ProjectSecret(name: name, version: nil) : secret
		guard ProjectSecret.validName(entry.name) else {
			error = ProjectSecret.nameHint
			naming = true
			return
		}
		let input = value
		value = ""
		saving = true
		error = nil
		Task {
			defer { saving = false }
			do {
				try await save(entry, input, temporary ? .ephemeral : .save)
				dismiss()
			} catch is SignedOut {} catch {
				self.error = error.localizedDescription
				entering = true
			}
		}
	}
}
