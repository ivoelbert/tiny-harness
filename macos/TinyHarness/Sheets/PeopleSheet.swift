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
		SheetPage(title: project.map { "\($0.name) People" } ?? "People", lede: "Sessions and schedules stay private until you share them.") {
			if let project {
				let managed = app.manages(project)
				if managed && !project.archived {
					Section {
						SheetEmail(email: $email, action: "Invite", busy: adding, add: add)
							// The line under a row starts at its last text, which here is the button's.
							.alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
							.onChange(of: email) { error = nil }
						LabeledContent("Invite as") { RoleMenu(role: joining, about: "Invite as") { joining = $0 } }
					} footer: {
						// One line holds what inviting does, what just happened, or what went wrong, so the list stays put.
						if let error { SheetError(text: error).font(.callout) }
						else { SheetNote(text: sent.map { "Link copied. Send it to \($0.email)." } ?? "You get a link to send. Only that address can use it.") }
					}
				}
				Section {
					let me = Person(id: app.me?.id ?? "", name: app.me?.profile?.name ?? "Owner", email: app.me?.profile?.email)
					row(project.owner ?? me, managed: managed)
					ForEach(project.members) { row($0, managed: managed) }
					ForEach(project.invites) { waiting($0) }
				}
				.disabled(removing)
				if project.owner != nil, let mine = project.members.first(where: { $0.id == app.me?.id }) {
					Section {
						Button("Leave Project…", role: .destructive) { remove(mine, from: project) }
							.disabled(removing)
							.accessibilityIdentifier("leave-project")
					} footer: {
						if !managed { SheetNote(text: "Admins invite people and set up the project.") }
					}
				}
				if let error, !managed || project.archived { Section { SheetError(text: error) } }
			}
		}
		.toolbar {
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
		// Leaving, or being removed, takes the sheet along.
		.onChange(of: project == nil) { _, gone in if gone { dismiss() } }
	}

	private func row(_ person: Person, managed: Bool) -> some View {
		let mine = person.id == app.me?.id
		return HStack(spacing: 12) {
			PersonMark(person: person, size: 28, mine: mine).accessibilityHidden(true)
			VStack(alignment: .leading, spacing: 1) {
				Text("\(person.name)\(Text(mine ? "  you" : "").font(.callout).foregroundStyle(.secondary))").lineLimit(1)
				if let email = person.email { Text(verbatim: email).font(.callout).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle) }
			}
			Spacer(minLength: 8)
			// Nobody changes their own role, so an admin can't lose it by a slip.
			if let role = person.role, managed, !mine {
				RoleMenu(role: role, about: "Role of \(person.name)", out: "Remove from Project…", remove: { project.map { remove(person, from: $0) } }) { setRole($0, of: person) }
					.accessibilityIdentifier("role-\(person.id)")
			} else {
				Text(person.role?.title ?? "Owner").foregroundStyle(.secondary).fixedSize()
			}
		}
		.alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
		.accessibilityElement(children: .contain)
	}

	// Someone who has not answered yet, with the link that lets them.
	private func waiting(_ invite: ProjectInvite) -> some View {
		HStack(spacing: 12) {
			Image(systemName: "envelope").foregroundStyle(.secondary).frame(width: 28).accessibilityHidden(true)
			VStack(alignment: .leading, spacing: 1) {
				Text(verbatim: invite.email).lineLimit(1).truncationMode(.middle)
				HStack(spacing: 4) {
					Text("Invited ·").foregroundStyle(.secondary)
					Button(copied == invite.id ? "Copied" : "Copy Link") { copy(invite) }
						.sheetLink()
						.accessibilityLabel("Copy the invitation link for \(invite.email)")
				}
				.font(.callout)
			}
			Spacer(minLength: 8)
			RoleMenu(role: invite.role ?? .developer, about: "Role of \(invite.email)", out: "Take Back Invitation", remove: { takeBack(invite) }) { change(invite, to: $0) }
		}
		.alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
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
		error = nil
		Task {
			do { try await app.setRole(role, of: person, in: projectId) } catch is SignedOut {} catch { self.error = error.localizedDescription }
		}
	}

	// Inviting the same address again keeps its link and changes what they join as.
	private func change(_ invite: ProjectInvite, to role: Role) {
		error = nil
		Task {
			do { _ = try await app.invite(invite.email, as: role, to: projectId) } catch is SignedOut {} catch { self.error = error.localizedDescription }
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

// Someone's role, as a menu that says what each role can do and holds the way to take the person out.
private struct RoleMenu: View {
	let role: Role
	let about: String
	var out: String?
	var remove: () -> Void = {}
	let choose: (Role) -> Void

	var body: some View {
		Menu {
			ForEach(Role.allCases) { option in
				Toggle(isOn: Binding { option == role } set: { _ in if option != role { choose(option) } }) {
					Text(option.title)
					Text(option.can)
				}
			}
			if let out {
				Divider()
				Button(out, role: .destructive, action: remove)
			}
		} label: {
			HStack(spacing: 4) {
				Text(role.title)
				Image(systemName: "chevron.down").imageScale(.small).fontWeight(.medium)
			}
			.foregroundStyle(.secondary)
			.contentShape(Rectangle())
		}
		// The plain style keeps the label's own layout and grey. The others move the chevron on the Mac and tint it on the iPhone.
		.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
		.fixedSize()
		.accessibilityLabel(about)
		.accessibilityValue(role.title)
	}
}
