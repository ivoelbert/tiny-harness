// The people in a project and what each can do. Admins manage them, and anyone but the owner can leave.
// Core/Projects.swift asks before removing anyone.
import SwiftUI

struct PeopleSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let projectId: String
	@State private var email = ""
	@State private var joining = Role.developer
	@State private var error: String?
	@State private var adding = false
	@State private var removing = false
	// The invitation whose link was copied last, and the one the note under the field is about.
	@State private var copied: String?
	@State private var sent: ProjectInvite?

	private var project: Project? { app.projects.first { $0.id == projectId } }

	var body: some View {
		SheetPage(
			title: project.map { "\($0.name) People" } ?? "People",
			lede: "Admins change this project’s settings, secrets, Slack channels and people. Developers work in it with their own sessions and connections. Sessions and schedules stay private until you share them."
		) {
			if let project {
				Section {
					let me = Person(id: app.me?.id ?? "", name: app.me?.profile?.name ?? "Owner")
					row(project.owner ?? me, detail: "Owner", in: project)
					ForEach(project.members) { row($0, detail: $0.email ?? "", in: project) }
					ForEach(project.invites) { waiting($0) }
				} footer: {
					if !app.manages(project) { SheetNote(text: "An admin can invite people and change roles.") }
				}
				.disabled(removing)
				if app.manages(project) && !project.archived {
					Section {
						Picker("Invite as", selection: $joining) { ForEach(Role.allCases) { Text($0.title).tag($0) } }
							.accessibilityIdentifier("invite-role")
						SheetEmail(email: $email, action: "Invite", busy: adding, add: add)
							.onChange(of: email) { error = nil }
					} footer: {
						SheetNote(text: sent.map { "Link copied. Send it to \($0.email). Only that address can join with it." } ?? "Use the address they sign in with. You get a link to send them.")
					}
				}
			}
			if let error { Section { SheetError(text: error) } }
		}
		.toolbar {
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
		// Leaving, or being removed, takes the sheet along.
		.onChange(of: project == nil) { _, gone in if gone { dismiss() } }
	}

	private func row(_ person: Person, detail: String, in project: Project) -> some View {
		let mine = person.id == app.me?.id
		return HStack(spacing: 12) {
			PersonMark(person: person, size: 28).accessibilityHidden(true)
			VStack(alignment: .leading, spacing: 1) {
				Text(mine ? "\(person.name) (you)" : person.name).lineLimit(1)
				Text(verbatim: detail).font(.callout).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
			}
			Spacer(minLength: 8)
			// The owner's row has no role to change and nobody to remove.
			if let role = person.role {
				if app.manages(project) && !mine {
					Picker("Role of \(person.name)", selection: Binding { role } set: { setRole($0, of: person) }) {
						ForEach(Role.allCases) { Text($0.title).tag($0) }
					}
					.labelsHidden().fixedSize()
					.accessibilityIdentifier("role-\(person.id)")
					Button { remove(person, from: project) } label: { Image(systemName: "xmark") }
						.buttonStyle(.borderless)
						.help("Remove \(person.name)")
						.accessibilityLabel("Remove \(person.name)")
				} else {
					// Nobody changes their own role, so an admin can't lose it by a slip.
					Text(role.title).foregroundStyle(.secondary).fixedSize()
				}
			}
			if mine && project.owner != nil {
				Button("Leave…", role: .destructive) { remove(person, from: project) }
					.fixedSize()
					.accessibilityLabel("Leave \(project.name)")
			}
		}
		.accessibilityElement(children: .contain)
	}

	// Someone who has not answered yet, with the link that lets them.
	private func waiting(_ invite: ProjectInvite) -> some View {
		HStack(spacing: 12) {
			Image(systemName: "envelope").foregroundStyle(.secondary).frame(width: 28).accessibilityHidden(true)
			VStack(alignment: .leading, spacing: 1) {
				Text(verbatim: invite.email).lineLimit(1).truncationMode(.middle)
				Text("Invited as \((invite.role ?? .developer).title.lowercased())").font(.callout).foregroundStyle(.secondary)
			}
			Spacer(minLength: 8)
			Button(copied == invite.id ? "Copied" : "Copy Link") { copy(invite) }
				.fixedSize()
				.accessibilityLabel("Copy the invitation link for \(invite.email)")
			Button { takeBack(invite) } label: { Image(systemName: "xmark") }
				.buttonStyle(.borderless)
				.help("Take back the invitation")
				.accessibilityLabel("Take back the invitation for \(invite.email)")
		}
		.accessibilityElement(children: .contain)
	}

	private func copy(_ invite: ProjectInvite) {
		Clipboard.copy(app.invitationLink(invite))
		copied = invite.id
	}

	private func takeBack(_ invite: ProjectInvite) {
		removing = true
		error = nil
		Task {
			defer { removing = false }
			do {
				try await app.takeBack(invite, from: projectId)
				if sent == invite { sent = nil }
			} catch is SignedOut {} catch { self.error = error.localizedDescription }
		}
	}

	private func add() {
		guard !adding else { return }
		adding = true
		error = nil
		Task {
			defer { adding = false }
			do {
				sent = try await app.invite(email, as: joining, to: projectId)
				if let sent { copy(sent) }
				email = ""
			} catch is SignedOut {} catch { self.error = error.localizedDescription }
		}
	}

	private func setRole(_ role: Role, of person: Person) {
		guard role != person.role else { return }
		removing = true
		error = nil
		Task {
			defer { removing = false }
			do { try await app.setRole(role, of: person, in: projectId) } catch is SignedOut {} catch { self.error = error.localizedDescription }
		}
	}

	private func remove(_ person: Person, from project: Project) {
		removing = true
		error = nil
		Task {
			defer { removing = false }
			do { _ = try await app.removePerson(person, from: project) } catch is SignedOut {} catch { self.error = error.localizedDescription }
		}
	}
}
