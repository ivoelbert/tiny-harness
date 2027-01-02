// The open session in the window: its name in the toolbar, its transcript, and the composer under it. A session with
// no id yet is the new one being written. In a project it is the project's page (Places/ProjectPage.swift), and
// without one it shows the welcome.
import SwiftUI

struct SessionPlace: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	@Bindable var session: SessionModel
	@State private var typing = false

	private var row: SessionRow? { app.sessions.first { $0.id == session.id } }
	private var project: Project? { app.projects.first { $0.id == session.projectId } }

	var body: some View {
		let parent = app.parent(of: session.id)
		let page = session.id == nil && session.welcoming ? project : nil
		VStack(spacing: 0) {
			if let page { ProjectPage(project: page, session: session, typing: $typing) } else { TranscriptView(session: session) }
			if page != nil {
				EmptyView()
			} else if let archive = app.archive(for: session.id) {
				let restoring = app.filing.contains(archive.id)
				HStack(spacing: 12) {
					VStack(alignment: .leading, spacing: 2) {
						Text("Archived").font(.ui(14, .semibold))
						Text("Deletes \(Times.when(archive.deleteAt))").font(.ui(13)).foregroundStyle(Th.ink2)
					}
					Spacer(minLength: 0)
					Button(archive.restoreTitle) { Task { await app.setArchived(archive.id, false) } }
						.buttonStyle(.paper(.act, height: Th.row, busy: restoring)).fixedSize().disabled(restoring)
				}
				.padding(.vertical, 16).overlay(alignment: .top) { Th.line.frame(height: 1) }
				.frame(maxWidth: Th.column).padding(.horizontal, Th.gutter)
			} else {
				if let root = parent ?? row, root.expires || row?.slackThread != nil {
					OriginContext(root: root, link: row?.slackThread)
				}
				if let error = session.checkoutError { CheckoutError(session: session, text: error).padding(.horizontal, Th.phone ? 10 : 28).padding(.vertical, 8) }
				if session.models.isEmpty && session.host == nil {
					Text(session.id == nil ? "No models are available for this account." : "\(session.modelName) is no longer available. This session is read-only.")
						.font(.ui(13)).foregroundStyle(Th.ink2).padding(16)
				} else { Composer(session: session, focused: $typing) }
			}
		}
		.overlay(alignment: page == nil ? .top : .bottom) { UndoArchive(session: session) }
		// The composer of a project's page is not the one under a conversation, so the keyboard goes along.
		.onChange(of: page == nil) { if typing { shell.writing += 1 } }
		.onPaper()
		.paperBar()
		.navigationTitle(page?.name ?? (session.id == nil ? "New Session" : Words.title(row?.title)))
		// A thread is read under its session, a workflow's run under its workflow, and a session under its project.
		.navigationSubtitle(page.map { $0.archived ? "Archived project" : "Project" } ?? parent.map { Words.title($0.title) } ?? app.workflows.byId(row?.scheduleId).map { $0.name == row?.title ? "Workflow run" : $0.name } ?? project?.name ?? "")
		.previewBeside(session)
		.background { ArchiveKey(app: app, row: row) }
		.toolbar {
			if let preview = session.preview {
				ToolbarItem(placement: .primaryAction) {
					Button("Preview", systemImage: preview.symbol) { session.togglePreview() }
						.help(session.previewBeside == nil ? "Show preview" : "Close preview")
						.accessibilityIdentifier("session-preview")
				}
			}
			if let mac = session.mac {
				ToolbarItem(placement: .primaryAction) {
					Button("Mac", systemImage: "desktopcomputer") { app.sheet = .mac }
						.help(mac == .starting ? "Cloud Mac starting" : "Show Mac desktop")
						.accessibilityIdentifier("session-mac")
				}
			}
			if let row, row.owner != nil || (parent == nil && row.deleteAt == nil && project?.takesShares == true) {
				ToolbarItem(placement: .primaryAction) { ShareButton(row: row, project: project) }
			}
			ToolbarItem(placement: .primaryAction) {
				if let row {
					Menu { SessionActions(app: app, row: row) } label: { Label("Session", systemImage: "ellipsis") }
						.menuIndicator(.hidden)
						.help("Session options")
				} else if !session.sending && page?.archived != true {
					// The iPhone has the system's menu, and the Mac one that the keyboard searches.
					if Th.phone { ProjectMenu(app: app, session: session, page: page) } else { ProjectButton(session: session, page: page) }
				}
			}
		}
	}
}

private extension View {
	// An iPhone shows the preview as a sheet instead.
	@ViewBuilder func previewBeside(_ session: SessionModel) -> some View {
		#if os(macOS)
		PreviewBeside(session: session) { self }
		#else
		self
		#endif
	}
}

private struct ProjectMenu: View {
	let app: AppModel
	let session: SessionModel
	let page: Project?

	var body: some View {
		Menu {
			// Changing the project takes the words written so far along.
			Picker("Project", selection: Binding { session.projectId } set: { app.fresh($0, carry: true) }) {
				ForEach(app.projects.filter { !$0.archived || $0.id == session.projectId }) { Text($0.name).tag(Optional($0.id)) }
				Divider()
				Text("No Project").tag(String?.none)
			}
			.pickerStyle(.inline)
			Divider()
			Button("New Project…") { app.sheet = .projectEditor(nil) }
		} label: {
			// The page has the project's name already.
			let label = Label(page == nil ? "No Project" : "Change Project", systemImage: "folder")
			if page == nil { label.labelStyle(.titleAndIcon) } else { label.labelStyle(.iconOnly) }
		}
		.accessibilityLabel(page == nil ? "No Project" : "Change Project")
		.accessibilityIdentifier("project")
	}
}

// Where the new session in the window starts. ⌘P opens it too, and the keyboard goes back to the words when it closes.
private struct ProjectButton: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	let session: SessionModel
	let page: Project?
	@State private var open = false

	var body: some View {
		Button { open.toggle() } label: {
			// The page has the project's name already.
			Label(page == nil ? "No Project" : "Change Project", systemImage: "folder").labelStyle(.titleAndIcon)
		}
		.help("The project this session starts in (⌘P)")
		.accessibilityIdentifier("project")
		.popover(isPresented: $open, arrowEdge: .bottom) {
			ProjectChoices(all: app.projectChoices, chosen: session.projectId, create: {
				open = false
				app.sheet = .projectEditor(nil)
			}) { id in
				open = false
				// The words written so far go along.
				if id != session.projectId { app.fresh(id, carry: true) }
			} close: { open = false }
				.paperMenu()
		}
		.onChange(of: shell.choosing) { open.toggle() }
		.onChange(of: open) { if !open { shell.writing += 1 } }
	}
}

// Who can open the session. It shows where sharing means something: on the person's own session in a project with
// other people, and on a coworker's, where it names them.
private struct ShareButton: View {
	@Environment(AppModel.self) private var app
	let row: SessionRow
	let project: Project?
	@State private var open = false
	@State private var copied = false

	var body: some View {
		let words = row.owner?.name ?? (row.shared ? "Shared" : "Share")
		Button { open.toggle() } label: {
			let label = Label(words, systemImage: row.shared ? "person.2.fill" : "person.2")
			// A phone's bar has no room for the word beside the session's name.
			if Th.phone { label.labelStyle(.iconOnly) } else { label.labelStyle(.titleAndIcon) }
		}
		.help(row.owner.map { "\($0.name)’s session" } ?? (row.shared ? "Shared with \(project?.name ?? "")" : "Only you can see this session"))
		.accessibilityLabel(row.owner.map { "\($0.name)’s session" } ?? words)
		.accessibilityIdentifier("share")
		.popover(isPresented: $open, arrowEdge: .bottom) {
			VStack(alignment: .leading, spacing: 0) {
				if let owner = row.owner {
					MenuNote(text: "Messages here run on \(owner.name)’s plan and connections. Fork a reply to continue in your own session.").padding(.top, 8)
				} else {
					Toggle(isOn: Binding { row.shared } set: { on in Task { await app.setShared(row.id, on) } }) {
						Text("Share with \(project?.name ?? "project")").lineLimit(1).truncationMode(.middle)
					}
					.toggleStyle(.paper(row: true))
					.disabled(app.filing.contains(row.id))
					.accessibilityIdentifier("share-switch")
					MenuNote(text: "Members can read this whole conversation and its files, send messages, stop it and fork it. It runs on your plan and connections.")
				}
				MenuRule()
				Button {
					Clipboard.copy(URL(string: "/s/\(row.id)", relativeTo: app.api.base)!.absoluteString)
					copied = true
				} label: {
					HStack(spacing: 8) {
						Icon(name: copied ? "check" : "copy")
						Text(copied ? "Copied" : "Copy session link")
						Spacer(minLength: 0)
					}
				}
				.buttonStyle(.menuRow)
			}
			.paperMenu()
			.presentationCompactAdaptation(.popover)
			.onDisappear { copied = false }
		}
	}
}

// Where the session came from, and Keep while it would go by itself. A thread can keep the family too. Only the linked
// session can send an update back to Slack.
private struct OriginContext: View {
	@Environment(AppModel.self) private var app
	let root: SessionRow
	let link: URL?

	var body: some View {
		let hint = Text("Messages here aren’t posted to Slack. Ask “report this to Slack” to post an update.")
		VStack(alignment: .leading, spacing: 2) {
			HStack(spacing: 10) {
				if let link {
					Button { Platform.open(link) } label: {
						Text("Slack thread").font(.ui(13, .semibold)).frame(height: Th.chip)
					}
					.buttonStyle(.paperLink).fixedSize()
				}
				if root.expires {
					Text(root.run ? "\(app.workflows.byId(root.scheduleId) == nil ? "Scheduled" : "Workflow") run · Deleted after 20 newer runs" : "Expires after 7 idle days").help(root.help)
					Spacer(minLength: 0)
					if root.owner == nil {
						Button("Keep session") { Task { await app.keep(root.id) } }
							.buttonStyle(.paper(.plain, height: Th.chip)).fixedSize().disabled(app.filing.contains(root.id))
					}
				} else { hint }
			}
			if root.expires && link != nil { hint }
		}
		.font(.ui(13)).foregroundStyle(Th.ink2)
		.frame(maxWidth: Th.column, alignment: .leading)
		.padding(.vertical, 8).overlay(alignment: .top) { Th.line.frame(height: 1) }
		.padding(.horizontal, Th.gutter)
	}
}

// The branch could not be checked out: why, and the two ways on.
struct CheckoutError: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	let text: String

	var body: some View {
		HStack(spacing: 10) {
			Icon(name: "alert").foregroundStyle(Th.danger)
			Text(text).font(.ui(13)).fixedSize(horizontal: false, vertical: true)
			Spacer(minLength: 8)
			Button("Change branch") { app.sheet = .settings }.buttonStyle(.paper(.quiet, height: 30))
			Button("Retry") { Task { await session.send() } }.buttonStyle(.paper(.plain, height: 30))
		}
		.padding(.vertical, 8).padding(.horizontal, 12)
		.background(Th.dangerSoft, in: RoundedRectangle(cornerRadius: Th.card, style: .continuous))
		.frame(maxWidth: Th.column)
		.transition(.opacity)
		.accessibilityIdentifier("checkout-error")
	}
}

// ---- The welcome: a small poster of the three shapes, which composes itself once ----

struct WelcomeView: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel
	@State private var composed = false

	var body: some View {
		let invitations = app.me?.invitations ?? []
		// The whole list shows while anything on it waits, so what is done stays in sight.
		let ready = app.waiting(for: session).isEmpty ? [] : app.readySteps(for: session)
		let size = Th.phone ? 0.72 : ready.count > 1 ? 0.8 : 1.0
		VStack(alignment: .leading, spacing: 0) {
			ZStack(alignment: .topLeading) {
				Circle().fill(Th.blue).frame(width: 116, height: 116)
					.compose(composed, from: CGSize(width: -24, height: 0), delay: 0)
				Rectangle().fill(Th.red).frame(width: 76, height: 76)
					.offset(x: 88, y: 40)
					.compose(composed, from: CGSize(width: 0, height: -24), delay: 0.07)
				Triangle().fill(Th.yellow).frame(width: 88, height: 76)
					.offset(x: 172, y: 40)
					.compose(composed, from: CGSize(width: 24, height: 0), delay: 0.14)
				Rectangle().fill(Th.ink).frame(width: composed ? 264 : 0, height: 8).offset(y: 124)
					.opacity(composed ? 1 : 0)
					.animation(Th.easeOut(0.7).delay(0.2), value: composed)
			}
			.frame(width: 264, height: 132, alignment: .topLeading)
			// A phone's poster is smaller, as the page's is when it is narrow, and so is its heading. A list of what to
			// connect takes some of the poster's room too, so it fits in the window.
			.scaleEffect(size, anchor: .topLeading)
			.frame(width: 264 * size, height: 132 * size, alignment: .topLeading)
			.padding(.bottom, ready.count > 1 ? 24 : 36)
			.accessibilityHidden(true)

			Headline(text: "what should we work on?", size: Th.phone ? 34 : 46, tracking: -0.04)
				.padding(.bottom, 12)
			if session.planUnavailable && !session.models.isEmpty {
				PlanGone(session: session).padding(.top, 4)
			} else {
				ForEach(invitations) { InvitationCard(invitation: $0, first: $0 == invitations.first).padding(.top, $0 == invitations.first ? 16 : 8) }
				if !ready.isEmpty { ReadyCard(session: session, steps: ready).padding(.top, 16) }
			}
		}
		.padding(.top, Th.phone ? 12 : ready.count > 1 ? 8 : 72).padding(.bottom, 24)
		.onAppear { composed = true }
	}
}

// The draft's model went away with its plan.
struct PlanGone: View {
	let session: SessionModel
	var body: some View {
		Text("\(session.modelName) is no longer available. Choose another model to send this draft.").font(.ui(13)).foregroundStyle(Th.ink2)
	}
}

private extension View {
	func compose(_ composed: Bool, from: CGSize, delay: Double) -> some View {
		opacity(composed ? 1 : 0).offset(composed ? .zero : from).animation(Th.easeOut(0.7).delay(delay), value: composed)
	}
}

// Archiving the session on show goes on to another one, so that one says for a few seconds what happened and takes it
// back. It floats over the top, where it covers neither the composer nor the newest words, and on a
// project's page, which begins with its name and the composer, over the bottom.
private struct UndoArchive: View {
	@Environment(AppModel.self) private var app
	let session: SessionModel

	var body: some View {
		let was = app.justArchived.flatMap { $0.landed === session ? $0 : nil }
		ZStack {
			if let was {
				HStack(spacing: 10) {
					Text("Archived for 7 days").font(.ui(13)).foregroundStyle(Th.ink)
					Button("Undo") { Task { await app.undoArchive() } }
						.buttonStyle(.paperLink)
						.font(.ui(13, .semibold))
						.disabled(app.filing.contains(was.id))
						.accessibilityIdentifier("undo-archive")
				}
				.padding(.horizontal, 14).frame(height: Th.row)
				.background {
					Capsule().fill(Th.surface)
						.overlay(Capsule().strokeBorder(Th.line, lineWidth: 1))
						.shadow(color: .black.opacity(0.14), radius: 8, y: 3)
				}
				.padding(.vertical, 10)
				.transition(.opacity)
				.onAppear { AccessibilityNotification.Announcement("Archived for 7 days").post() }
			}
		}
		.animation(Th.easeOut(0.25), value: was?.id)
	}
}
