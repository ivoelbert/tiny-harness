// The people in a project. Its owner invites and removes them, and anyone else can leave. Core/Projects.swift asks
// before removing anyone.
import SwiftUI

struct PeopleSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let projectId: String
	@State private var email = ""
	@State private var error: String?
	@State private var adding = false
	@State private var removing = false
	// The invitation whose link was copied last, and the one the note under the field is about.
	@State private var copied: String?
	@State private var sent: ProjectInvite?
	@State private var declaring = false

	private var project: Project? { app.projects.first { $0.id == projectId } }

	var body: some View {
		SheetPage(
			title: project.map { "\($0.name) People" } ?? "People",
			lede: "Everyone here shares this project’s settings, secrets and Slack channels. Sessions and schedules stay private until you share them. Plans and connections are always personal."
		) {
			if let project {
				Section {
					let me = Person(id: app.me?.id ?? "", name: app.me?.profile?.name ?? "Owner")
					row(project.owner ?? me, detail: "Owner", in: project, removable: false)
					ForEach(project.members) { person in
						row(person, detail: person.email ?? "", in: project, removable: project.owner == nil || person.id == me.id)
					}
					ForEach(project.invites) { waiting($0) }
				} footer: {
					if let owner = project.owner { SheetNote(text: "Ask \(owner.name) to invite someone.") }
				}
				.disabled(removing)
				if project.owner == nil && !project.archived {
					Section {
						SheetEmail(email: $email, action: "Invite", busy: adding, add: add)
							.onChange(of: email) { error = nil }
					} footer: {
						SheetNote(text: sent.map { "Link copied. Send it to \($0.email). Only that address can join with it." } ?? "Use the address they sign in with. You get a link to send them.")
					}
					let own = app.mcp.servers(for: projectId).filter { $0.connected && app.canDeclare($0, in: project) }
					if !own.isEmpty {
						Section {
							LabeledContent {
								Button { declare(own, in: project) } label: { BusyLabel(title: "Add to Project", busy: declaring) }
									.disabled(declaring)
									.accessibilityIdentifier("declare")
							} label: {
								Text("Does everyone need \(own.map(\.shownTitle).formatted(.list(type: .and)))?")
								Text("If so, anyone you invite is asked to connect their own account.")
							}
						}
					}
				}
			}
			if let error { Section { SheetError(text: error) } }
		}
		.toolbar {
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
		.task { await app.mcp.ensure(projectId) }
		// Leaving, or being removed, takes the sheet along.
		.onChange(of: project == nil) { _, gone in if gone { dismiss() } }
	}

	private func row(_ person: Person, detail: String, in project: Project, removable: Bool) -> some View {
		HStack(spacing: 12) {
			PersonMark(person: person, size: 28).accessibilityHidden(true)
			VStack(alignment: .leading, spacing: 1) {
				Text(person.id == app.me?.id ? "\(person.name) (you)" : person.name).lineLimit(1)
				Text(verbatim: detail).font(.callout).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
			}
			Spacer(minLength: 8)
			if removable {
				let leaving = project.owner != nil
				Button(leaving ? "Leave…" : "Remove…", role: .destructive) { remove(person, from: project) }
					.fixedSize()
					.accessibilityLabel(leaving ? "Leave \(project.name)" : "Remove \(person.name)")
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
				Text("Invited").font(.callout).foregroundStyle(.secondary)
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

	private func declare(_ servers: [Server], in project: Project) {
		declaring = true
		error = nil
		Task {
			defer { declaring = false }
			do { try await app.declare(servers, in: project) } catch is SignedOut {} catch { self.error = error.localizedDescription }
		}
	}

	private func add() {
		guard !adding else { return }
		adding = true
		error = nil
		Task {
			defer { adding = false }
			do {
				sent = try await app.invite(email, to: projectId)
				if let sent { copy(sent) }
				email = ""
			} catch is SignedOut {} catch { self.error = error.localizedDescription }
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
