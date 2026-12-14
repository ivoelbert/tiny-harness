// The open session's starting point, or its settings once it ran, as the page's setup dialog (public/projects.js,
// showSetup): where it started, its instructions, its model and effort, its connections, and before the first turn
// the branch to start on.
import SwiftUI

struct SettingsSheet: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	@State private var branch = ""
	@State private var error: String?
	@FocusState private var focused: Bool

	// Before the first turn of a session with a repository, its branch can still change.
	private var choosing: Bool { !(session.setup?.repo.isEmpty ?? true) && !session.started && !session.sending }
	private var project: Project? { app.projects.first { $0.id == session.projectId } }

	var body: some View {
		DialogCard(small: true) {
			VStack(alignment: .leading, spacing: 0) {
				HStack(alignment: .top) {
					DialogTitle(title: choosing ? "Starting point" : "Session settings")
					CloseButton { app.dialog = nil }.offset(x: 2, y: -4)
				}
				VStack(alignment: .leading, spacing: 14) {
					let repo = session.setup?.repo ?? ""
					line(choosing ? "Repository" : "Started from", repo.isEmpty ? "Empty workspace" : repo + (choosing ? "" : " · \(session.setup?.branch ?? "")"))
					if let instructions = session.instructions, !instructions.isEmpty { line("Instructions", instructions) }
					line("Model and effort", "\(MODELS.first { $0.value == session.model }?.label ?? session.model) · \(EFFORTS.first { $0.value == session.effort }?.name ?? session.effort)")
					let scope = app.projects.first { $0.id == (session.scope ?? session.projectId) }?.name ?? "Account"
					line("Connections · \(scope)", app.mcp.enabledTitles(for: session).joined(separator: ", ").nonEmpty ?? "None")
					if choosing {
						VStack(alignment: .leading, spacing: 6) {
							FieldLabel(text: "Branch for this session")
							Field(placeholder: "", text: $branch, mono: true, invalid: error != nil)
								.focused($focused)
								.onSubmit { apply() }
								.onChange(of: branch) { error = nil }
							FieldError(text: error)
						}
					}
				}
				.padding(.top, 14)
				HStack(spacing: 8) {
					if choosing, let project, project.repo == session.setup?.repo {
						PlainButton(title: "Use project defaults", kind: .ghost) { branch = project.branch }
					}
					Spacer()
					if choosing { PlainButton(title: "Cancel", kind: .ghost) { app.dialog = nil } }
					PrimaryButton(title: choosing ? "Apply" : "Done") { apply() }
						.keyboardShortcut(.defaultAction)
				}
				.padding(.top, 22)
			}
			.padding(.horizontal, 22).padding(.top, 20).padding(.bottom, 18)
		}
		.onAppear {
			branch = session.setup?.branch ?? ""
			if choosing { focused = true }
		}
	}

	private func line(_ name: String, _ value: String) -> some View {
		VStack(alignment: .leading, spacing: 4) {
			Text(name).font(.jost(13.5, 600))
			Text(value).font(.jost(14)).lineSpacing(3).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
				.textSelection(.enabled)
		}
	}

	private func apply() {
		if choosing {
			let value = branch.trimmingCharacters(in: .whitespaces)
			if value.isEmpty || value.contains(where: \.isWhitespace) || value.hasPrefix("-") || value.hasPrefix("/") || value.contains("..") || value.hasSuffix("/") {
				error = "Enter a valid branch name."
				return
			}
			session.setup?.branch = value
			session.checkoutError = nil
		}
		app.dialog = nil
	}
}

extension String {
	var nonEmpty: String? { isEmpty ? nil : self }
}
