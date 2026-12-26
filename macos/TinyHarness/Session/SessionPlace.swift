// The open session in the window: its name in the toolbar, its transcript, and the composer under it. A session with
// no id yet is the new one being written, which shows the welcome.
import SwiftUI

struct SessionPlace: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	@Bindable var session: SessionModel

	private var row: SessionRow? { app.sessions.first { $0.id == session.id } }
	private var project: Project? { app.projects.first { $0.id == session.projectId } }

	var body: some View {
		let parent = app.parent(of: session.id)
		VStack(spacing: 0) {
			TranscriptView(session: session)
			if let archive = app.archive(for: session.id) {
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
				if let error = session.checkoutError { CheckoutError(session: session, text: error) }
				if session.ready && !session.queued.isEmpty { QueuedMessages(session: session) }
				if session.models.isEmpty && session.host == nil {
					Text(session.id == nil ? "No models are available for this account." : "\(session.modelName) is no longer available. This session is read-only.")
						.font(.ui(13)).foregroundStyle(Th.ink2).padding(16)
				} else if !(session.id == nil && project?.archived == true) { Composer(session: session) }
			}
		}
		.onPaper()
		.paperBar()
		.navigationTitle(session.id == nil ? "New Session" : Words.title(row?.title))
		// A thread is read under its session, and a session under its project.
		.navigationSubtitle(parent.map { Words.title($0.title) } ?? project?.name ?? "")
		.toolbar {
			if let mac = session.mac {
				ToolbarItem(placement: .primaryAction) {
					Button("Mac", systemImage: "desktopcomputer") { app.sheet = .mac }
						.help(mac == .starting ? "Cloud Mac starting" : "Show Mac desktop")
						.accessibilityIdentifier("session-mac")
				}
			}
			if let row, row.owner != nil || (parent == nil && row.deleteAt == nil && project?.isTeam == true) {
				ToolbarItem(placement: .primaryAction) { ShareButton(row: row, project: project) }
			}
			ToolbarItem(placement: .primaryAction) {
				if let row {
					Menu { SessionActions(app: app, row: row) } label: { Label("Session", systemImage: "ellipsis") }
						.menuIndicator(.hidden)
						.help("Session options")
				} else if !session.sending {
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
						Label(project?.name ?? "No Project", systemImage: "folder").labelStyle(.titleAndIcon)
					}
					.help("The project this session starts in")
					.accessibilityIdentifier("project")
				}
			}
		}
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
					hint("Messages here run on \(owner.name)’s plan and connections. Fork a reply to continue in your own session.").padding(.top, 8)
				} else {
					Toggle(isOn: Binding { row.shared } set: { on in Task { await app.setShared(row.id, on) } }) {
						Text("Share with \(project?.name ?? "project")").lineLimit(1).truncationMode(.middle)
					}
					.toggleStyle(.paper(row: true))
					.disabled(app.filing.contains(row.id))
					.accessibilityIdentifier("share-switch")
					hint("Members can read this whole conversation and its files, send messages, stop it and fork it. It runs on your plan and connections.")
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

	private func hint(_ text: String) -> some View {
		Text(text).font(.ui(11.5)).foregroundStyle(Th.ink3).fixedSize(horizontal: false, vertical: true)
			.padding(.horizontal, 10).padding(.top, 2).padding(.bottom, 8)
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
					Text(root.run ? "Scheduled run · Deleted after 20 newer runs" : "Expires after 7 idle days").help(root.help)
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
private struct CheckoutError: View {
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
		.padding(.horizontal, Th.phone ? 10 : 28).padding(.vertical, 8)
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
		let project = app.projects.first { $0.id == session.projectId }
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
			// A phone's poster is smaller, as the page's is when it is narrow, and so is its heading.
			.scaleEffect(Th.phone ? 0.72 : 1, anchor: .topLeading)
			.frame(width: 264 * (Th.phone ? 0.72 : 1), height: 132 * (Th.phone ? 0.72 : 1), alignment: .topLeading)
			.padding(.bottom, 36)
			.accessibilityHidden(true)

			Headline(text: project?.name ?? "what should we work on?", size: Th.phone ? 34 : 46, tracking: -0.04)
				.padding(.bottom, 12)
			let repo = session.setup.map { !$0.repo.isEmpty } ?? false
			if let setup = session.setup, repo {
				// Where the session starts, which opens the starting point to change the branch.
				Button { app.sheet = .settings } label: {
					HStack(spacing: 6) {
						Image("github").renderingMode(.template).resizable().frame(width: 14, height: 14)
						Text(setup.repo).truncationMode(.middle)
						if !setup.branch.isEmpty {
							Icon(name: "branch", size: 14).foregroundStyle(Th.ink3).padding(.leading, 4)
							Text(setup.branch).font(.ui(12.5, .semibold)).truncationMode(.middle)
						}
						Icon(name: "chevron-down", size: 13).foregroundStyle(Th.ink3)
					}
				}
				.buttonStyle(.chip(tone: Th.ink2))
				.help("Starting point: \(setup.repo) · \(setup.branch)")
				.accessibilityIdentifier("starting-point")
				.padding(.leading, -8).padding(.bottom, 18)
			}
			if project?.archived == true {
				Text("This project is archived. Restore it to start sessions here.").font(.ui(13)).foregroundStyle(Th.ink2).padding(.top, 4)
			} else if session.planUnavailable && !session.models.isEmpty {
				Text("\(session.modelName) is no longer available. Choose another model to send this draft.").font(.ui(13)).foregroundStyle(Th.ink2).padding(.top, 4)
			} else if let plan = session.plan, !session.connected {
				// Offer the whole list on first use, but take a deliberate model choice straight to its own plan.
				let choosing = session.id == nil && app.plans.count > 1 && app.connectedPlans.isEmpty && !session.hasDraft && !session.choseModel && project?.defaultModel != session.model
				ConnectCard(plan: choosing ? nil : plan).padding(.top, repo ? 0 : 16)
			}
		}
		.padding(.top, Th.phone ? 12 : 72).padding(.bottom, 24)
		.onAppear { composed = true }
	}
}

private extension View {
	func compose(_ composed: Bool, from: CGSize, delay: Double) -> some View {
		opacity(composed ? 1 : 0).offset(composed ? .zero : from).animation(Th.easeOut(0.7).delay(delay), value: composed)
	}
}

// A new session can connect the selected model's plan without losing the draft.
private struct ConnectCard: View {
	@Environment(AppModel.self) private var app
	let plan: Plan?

	var body: some View {
		let name = plan.map { app.planName($0) } ?? "a plan"
		let ended = plan.flatMap { app.me?[$0]?.state } == "ended"
		let action = ended ? "Reconnect" : "Connect"
		HStack(spacing: 14) {
			Icon(name: "spark").foregroundStyle(Th.white).frame(width: 36, height: 36).background(Th.red, in: RoundedRectangle(cornerRadius: Th.control, style: .continuous))
			VStack(alignment: .leading, spacing: 2) {
				Text("\(action) \(name)").font(.ui(14, .semibold))
				Text(ended ? "Your connection ended. Sign in again to keep working." : "Use your own plan to run sessions on all your devices.")
					.font(.ui(12.5)).foregroundStyle(Th.ink2).fixedSize(horizontal: false, vertical: true)
			}
			Spacer(minLength: 0)
			Button(action) { if let plan { app.sheet = .plan(plan) } else { app.showSettings(.plans) } }.buttonStyle(.paper(.act))
		}
		.padding(16).card()
		.accessibilityIdentifier("connect-card")
	}
}
