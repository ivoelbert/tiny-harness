// The open session's starting point, or its settings once it ran: where it started, its instructions, its model and
// effort, its connections, and before the first turn the branch to start on.
import SwiftUI

struct SessionSettingsSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let session: SessionModel
	@State private var branch = ""
	@State private var error: String?
	@FocusState private var typing: Bool

	// Before the first turn of a session with a repository, its branch can still change.
	private var choosing: Bool { !(session.setup?.repo.isEmpty ?? true) && !session.started && !session.sending }
	private var project: Project? { app.projects.first { $0.id == session.projectId } }
	// The project's own branch, once this session is set to start on another.
	private var usual: String? {
		guard choosing, let project, project.repo == session.setup?.repo, branch != project.branch else { return nil }
		return project.branch
	}

	var body: some View {
		let repo = session.setup?.repo ?? ""
		SheetPage(title: choosing ? "Starting Point" : "Session Settings") {
			Section {
				LabeledContent(choosing ? "Repository" : "Started from", value: repo.isEmpty ? "Empty workspace" : repo + (choosing ? "" : " · \(session.setup?.branch ?? "")"))
				if choosing {
					SheetField("Branch", text: $branch, prompt: project?.branch ?? "main", focus: $typing)
						.typedExactly()
						.onSubmit(apply)
						.onChange(of: branch) { error = nil }
						.accessibilityIdentifier("branch")
					SheetError(text: error)
					// The keyboard is up from the start and covers the bar at the foot of an iPhone's sheet.
					if Th.phone, let usual { Button("Use Project Defaults") { branch = usual } }
				}
			} footer: {
				if choosing { SheetNote(text: "This session starts on this branch. The project keeps its own.") }
			}
			Section {
				LabeledContent("Model and effort", value: "\(session.modelName) · \(effortOption(session.effort).name)")
				let scope = app.projects.first { $0.id == (session.scope ?? session.projectId) }?.name ?? "Account"
				// A shared session uses its owner's connections, which are theirs to see.
				if session.host == nil { LabeledContent("Connections · \(scope)", value: app.mcp.enabledTitles(for: session).joined(separator: ", ").nonEmpty ?? "None") }
			}
			if let instructions = session.instructions, !instructions.isEmpty {
				Section("Instructions") {
					Text(instructions).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
				}
			}
		}
		.toolbar {
			if choosing {
				if !Th.phone, let usual {
					ToolbarItem(placement: .sheetAside) { Button("Use Project Defaults") { branch = usual } }
				}
				ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
				ToolbarItem(placement: .confirmationAction) { Button("Apply", action: apply) }
			} else {
				ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
			}
		}
		.onAppear {
			branch = session.setup?.branch ?? ""
			typing = choosing
		}
	}

	private func apply() {
		let value = branch.trimmingCharacters(in: .whitespaces)
		if value.isEmpty || value.contains(where: \.isWhitespace) || value.hasPrefix("-") || value.hasPrefix("/") || value.contains("..") || value.hasSuffix("/") {
			error = "Enter a valid branch name."
			return
		}
		session.setup?.branch = value
		session.checkoutError = nil
		dismiss()
	}
}
