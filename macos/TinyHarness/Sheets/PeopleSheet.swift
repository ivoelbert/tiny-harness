// The people in a project. Its owner adds and removes them, and anyone else can leave. Core/Projects.swift asks first.
import SwiftUI

struct PeopleSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let projectId: String
	@State private var email = ""
	@State private var error: String?
	@State private var adding = false
	@State private var removing = false

	private var project: Project? { app.projects.first { $0.id == projectId } }
	private var ready: Bool { !adding && !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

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
				} footer: {
					if let owner = project.owner { SheetNote(text: "Ask \(owner.name) to add someone.") }
				}
				.disabled(removing)
				if project.owner == nil && !project.archived {
					Section {
						HStack {
							TextField("Email address", text: $email, prompt: Text("Email address"))
								.labelsHidden()
								.typedExactly()
								.textContentType(.emailAddress)
								.onSubmit(add)
								.onChange(of: email) { error = nil }
								.accessibilityIdentifier("person-email")
							Button(action: add) { BusyLabel(title: "Add", busy: adding) }
								.disabled(!ready)
								.accessibilityIdentifier("add-person")
						}
					} footer: {
						SheetNote(text: "The address they sign in to tiny-harness with.")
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

	private func add() {
		guard ready else { return }
		adding = true
		error = nil
		Task {
			defer { adding = false }
			do {
				try await app.addPerson(email, to: projectId)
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
