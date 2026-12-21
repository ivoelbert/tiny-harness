import SwiftUI

struct InvitationsSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var list: Invitations?
	@State private var email = ""
	@State private var error: String?
	@State private var busy = false
	@State private var slow = false

	private func request(_ action: String? = nil, address: String = "") {
		guard !busy else { return }
		busy = true
		error = nil
		Task {
			defer { busy = false }
			do {
				if let action, let list {
					self.list = try await app.api.changeInvitation(action, email: address, revision: list.revision)
					if action == "invite" && address == email { email = "" }
				} else {
					list = try await app.api.get("/invitations")
				}
			} catch { self.error = error.localizedDescription }
		}
	}

	@ViewBuilder
	private func control(_ account: Invitations.Account) -> some View {
		if account.pending {
			Button("Retry") { request("retry", address: account.email) }
		} else if account.state == .revoked {
			Button("Reinvite") { request("invite", address: account.email) }
		} else if account.state != .owner {
			let active = account.state == .active
			let label = active ? "Revoke" : "Cancel"
			Button(label, role: .destructive) {
				Task {
					let question = Question(title: active ? "Revoke access?" : "Cancel invitation?",
						message: account.email + (active ? " will be signed out on all devices. Work will stop and schedules will turn off. Saved work stays." : " will lose access."),
						confirm: active ? "Revoke" : "Cancel Invitation")
					if await Platform.confirm(question) { request("revoke", address: account.email) }
				}
			}
		}
	}

	var body: some View {
		SheetPage(title: "Invitations") {
			if let error {
				Section {
					SheetError(text: error)
					Button("Refresh") { request() }
				}
			}
			if let list {
				if list.managed {
					Section {
						SheetField("Email", text: $email, prompt: "name@example.com").typedExactly()
						Button("Invite") { request("invite", address: email) }.disabled(email.isEmpty)
					} footer: {
						SheetNote(text: "No email is sent. Share the app link and ask them to sign in with this verified address.")
					}
				} else {
					Section {
						SheetNote(text: "Import existing invitations once. Future changes to ALLOWED_EMAILS will have no effect.")
						Button("Import Invitations") { request("migrate") }
					}
				}
				Section {
					ForEach(list.accounts, id: \.email) { account in
						HStack {
							VStack(alignment: .leading) {
								Text(verbatim: account.email).fixedSize(horizontal: false, vertical: true)
								Text(account.pending ? "Revoked · Cleanup pending" : account.state.rawValue.capitalized).foregroundStyle(.secondary)
							}
							Spacer()
							if list.managed { control(account).fixedSize() }
						}
					}
				}
			} else if error == nil {
				ProgressView("Loading invitations…")
					.frame(maxWidth: .infinity)
					.opacity(slow ? 1 : 0)
					.listRowBackground(Color.clear)
					.task {
						try? await Task.sleep(for: .milliseconds(250))
						if !Task.isCancelled { slow = true }
					}
			}
		}
		.disabled(busy)
		.onAppear { request() }
		.toolbar {
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
	}
}
