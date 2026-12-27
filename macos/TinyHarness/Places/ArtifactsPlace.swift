// The artifacts in the window's main column: all of them as pictures, and the one that is open. Core/Artifacts.swift
// holds the list, the open page and who can see it, and Session/PageWeb.swift shows the page itself.
import SwiftUI

struct ArtifactsPlace: View {
	@Environment(AppModel.self) private var app

	private var columns: [GridItem] {
		Th.phone ? Array(repeating: GridItem(.flexible(), spacing: 12, alignment: .top), count: 2) : [GridItem(.adaptive(minimum: 232), spacing: 20, alignment: .top)]
	}

	var body: some View {
		let artifacts = app.artifacts!
		let used = Set((artifacts.all ?? []).map(\.projectId))
		ScrollView {
			VStack(alignment: .leading, spacing: 0) {
				if let shown = artifacts.shown {
					if shown.isEmpty { empty(artifacts) }
					LazyVGrid(columns: columns, spacing: Th.phone ? 20 : 24) {
						ForEach(shown) { ArtifactTile(artifact: $0) }
					}
				} else if let failed = artifacts.failed {
					Problem(text: failed).padding(.bottom, 12)
					Button("Try again") { Task { await artifacts.load() } }.buttonStyle(.paper(.plain))
				} else {
					LoadingTiles(columns: columns)
				}
			}
			.frame(maxWidth: 1280, alignment: .leading)
			.padding(.horizontal, Th.gutter).padding(.top, Th.phone ? 12 : 16).padding(.bottom, 40)
			.frame(maxWidth: .infinity)
		}
		.onPaper()
		.paperBar()
		.navigationTitle("Artifacts")
		.navigationSubtitle(artifacts.filter == .all ? "" : app.name(of: artifacts.filter))
		.toolbar {
			// The filter shows once there is a choice to make.
			if used.count > 1 || artifacts.filter != .all {
				ToolbarItem(placement: .primaryAction) {
					FilterMenu(app: app, filter: Binding { artifacts.filter } set: { artifacts.filter = $0 }, things: "artifacts",
						projects: app.projects.filter { used.contains($0.id) || artifacts.filter == .project($0.id) }, none: used.contains(nil))
				}
			}
		}
		// Agents publish while the place is open.
		.task {
			while !Task.isCancelled {
				if Platform.isActive() || artifacts.all == nil { await artifacts.load() }
				try? await Task.sleep(for: .seconds(15))
			}
		}
	}

	private func empty(_ artifacts: Artifacts) -> some View {
		Text(artifacts.filter == .all
			? "Nothing here yet. Ask in any session, “Make me a page that compares our plans”, and it appears here."
			: "Nothing here from \(artifacts.filter == .none ? "sessions without a project" : app.name(of: artifacts.filter)) yet.")
			.font(.ui(13)).lineSpacing(3).foregroundStyle(Th.ink2)
			.frame(maxWidth: 520, alignment: .leading)
			.fixedSize(horizontal: false, vertical: true)
	}
}

private struct ArtifactTile: View {
	@Environment(AppModel.self) private var app
	let artifact: Artifact

	var body: some View {
		let open = artifact.owner == nil && artifact.audience != .person ? artifact.audience.rawValue : nil
		Button { app.showArtifact(artifact.id) } label: {
			VStack(alignment: .leading, spacing: 8) {
				ArtifactPicture(info: ArtifactInfo(artifact))
				VStack(alignment: .leading, spacing: 1) {
					HStack(spacing: 6) {
						Text(artifact.title).font(.ui(13.5, .medium)).lineLimit(1)
						PersonMark(person: artifact.owner, size: 16)
					}
					Text([app.projectName(artifact.projectId), Times.brief(artifact.updatedAt), open].compactMap { $0 }.joined(separator: " · "))
						.font(.ui(11.5)).foregroundStyle(Th.ink3).lineLimit(1)
				}
				.padding(.horizontal, 2)
			}
		}
		.buttonStyle(ImagePreviewStyle())
		.contextMenu { ArtifactActions(app: app, artifact: artifact) }
		.help(artifact.title)
		.accessibilityIdentifier("artifact-\(artifact.id)")
	}
}

// Only a load long enough to notice shows that something is on its way.
private struct LoadingTiles: View {
	let columns: [GridItem]
	@State private var shown = false

	var body: some View {
		LazyVGrid(columns: columns, spacing: Th.phone ? 20 : 24) {
			ForEach(0 ..< 6, id: \.self) { _ in
				VStack(alignment: .leading, spacing: 10) {
					RoundedRectangle(cornerRadius: Th.card, style: .continuous).fill(Th.fill).aspectRatio(1.6, contentMode: .fit)
					Capsule().fill(Th.fill).frame(width: 120, height: 12)
				}
			}
		}
		.opacity(shown ? 1 : 0)
		.onAppear { withAnimation(Th.ease(0.3).delay(0.35)) { shown = true } }
		.accessibilityElement(children: .ignore)
		.accessibilityLabel("Loading artifacts")
	}
}

// ---- One artifact ----

struct ArtifactPlace: View {
	@Environment(AppModel.self) private var app
	let id: String
	@State private var renaming = false
	@State private var name = ""

	var body: some View {
		let page = app.artifacts.page(id)
		ZStack {
			if let html = page.html, let shown = page.shown {
				// Each version is a page of its own, so none of the last one's script goes on.
				PageWeb(html: html).id(shown).ignoresSafeArea(edges: .bottom)
			} else if let failed = page.failed {
				VStack(alignment: .leading, spacing: 12) {
					Problem(text: failed)
					if page.gone {
						Button("Show all artifacts") { app.show(.artifacts) }.buttonStyle(.paper(.plain))
					} else {
						Button("Try again") { Task { await page.refresh() } }.buttonStyle(.paper(.plain))
					}
				}
				.frame(maxWidth: 520, alignment: .leading)
				.padding(.horizontal, Th.gutter).padding(.top, 16)
				.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
			}
		}
		.onPaper()
		.overlay(alignment: .bottom) {
			ZStack {
				if let newer = page.newer {
					Button("Show version \(newer)") { Task { await page.show(newer) } }
						.buttonStyle(.paper(.plain))
						.shadow(color: .black.opacity(0.14), radius: 8, y: 3)
						.padding(.bottom, 16)
						.transition(.opacity.combined(with: .offset(y: 6)))
						.accessibilityIdentifier("show-newer")
				}
			}
			.animation(Th.easeOut(0.25), value: page.newer)
		}
		.paperBar()
		.navigationTitle(page.artifact?.title ?? "Artifact")
		.navigationSubtitle(app.projectName(page.artifact?.projectId) ?? "")
		.toolbar {
			if let artifact = page.artifact {
				// A phone's bar has no room for it beside the title, so there it is in the menu.
				if !Th.phone, let versions = artifact.versions, versions.count > 1 {
					ToolbarItem(placement: .primaryAction) {
						Menu { VersionPicker(page: page, versions: versions) } label: { Text("Version \(page.shown ?? artifact.version)") }
							.help("Versions")
							.accessibilityIdentifier("versions")
					}
				}
				ToolbarItem(placement: .primaryAction) { ArtifactShare(artifact: artifact) }
				ToolbarItem(placement: .primaryAction) {
					Menu {
						if Th.phone, let versions = artifact.versions, versions.count > 1 {
							Menu("Version \(page.shown ?? artifact.version)") { VersionPicker(page: page, versions: versions) }
							Divider()
						}
						ArtifactActions(app: app, artifact: artifact) {
							name = artifact.title
							renaming = true
						}
					} label: { Label("Artifact", systemImage: "ellipsis") }
						.menuIndicator(.hidden)
						.help("Artifact options")
						.accessibilityIdentifier("artifact-options")
				}
			}
		}
		.alert("Rename Artifact", isPresented: $renaming) {
			TextField("Title", text: $name)
			Button("Cancel", role: .cancel) {}
			Button("Rename") { Task { await app.artifacts.rename(id, to: name) } }
		}
		// A version published while someone reads is offered, and who can see it keeps up.
		.task(id: page.visits) {
			while !Task.isCancelled {
				if Platform.isActive() || page.html == nil { await page.refresh() }
				if page.gone { return }
				try? await Task.sleep(for: .seconds(15))
			}
		}
	}
}

// Menus are drawn outside the window's views, so the models are handed in.
private struct VersionPicker: View {
	let page: ArtifactPage
	let versions: [Artifact.Version]

	var body: some View {
		Picker("Version", selection: Binding { page.shown ?? 0 } set: { version in Task { await page.show(version) } }) {
			ForEach(versions) { version in
				Text("Version \(version.version) · \(version == versions.first ? "Latest · " : "")\(Times.brief(version.at))").tag(version.version)
			}
		}
		.pickerStyle(.inline)
		.labelsHidden()
	}
}

private struct ArtifactActions: View {
	let app: AppModel
	let artifact: Artifact
	var rename: (() -> Void)?

	var body: some View {
		if let session = artifact.session {
			Button("Open Its Session") { Task { await app.openRun(session, gone: "That session is gone.") } }
		}
		if let url = URL(string: artifact.url) { Button("Open in Browser") { Platform.open(url) } }
		Button("Copy Link") { Clipboard.copy(artifact.url) }
		if let link = artifact.publicUrl { Button("Copy Public Link") { Clipboard.copy(link) } }
		// A coworker's artifact is theirs to change.
		if artifact.owner == nil {
			Divider()
			if let rename { Button("Rename…", action: rename) }
			Button("Delete Artifact…", role: .destructive) { Task { await app.artifacts.delete(artifact) } }
		}
	}
}

// Who can open it: its project, where there are other people in it, and anyone with its public link.
private struct ArtifactShare: View {
	@Environment(AppModel.self) private var app
	let artifact: Artifact
	@State private var showing = false
	@State private var copied: String?

	var body: some View {
		let project = app.projects.first { $0.id == artifact.projectId }
		let words = artifact.owner?.name ?? artifact.audience.rawValue
		let open = switch artifact.audience {
		case .everyone: "Anyone with its public link can open it"
		case .project: "Shared with \(project?.name ?? "its project")"
		case .person: "Only you can open it"
		}
		let help = artifact.owner.map { "\($0.name)’s artifact" } ?? open
		Button { showing.toggle() } label: {
			let label = Label(words, systemImage: artifact.audience == .everyone ? "globe" : artifact.audience == .project ? "person.2.fill" : "lock")
			if Th.phone { label.labelStyle(.iconOnly) } else { label.labelStyle(.titleAndIcon) }
		}
		.help(help)
		.accessibilityLabel(help)
		.accessibilityIdentifier("artifact-share")
		.popover(isPresented: $showing, arrowEdge: .bottom) {
			VStack(alignment: .leading, spacing: 0) {
				if let owner = artifact.owner {
					MenuNote(text: "\(owner.name) shared this with \(project?.name ?? "your project"). This link opens for its members.").padding(.top, 8)
				} else {
					Group {
						if let project, project.isTeam {
							if artifact.withSession {
								MenuNote(text: "Shared with \(project.name), because its session is.").padding(.top, 8)
							} else {
								Toggle(isOn: Binding { artifact.shared } set: { on in Task { await app.artifacts.share(artifact.id, on) } }) {
									Text("Share with \(project.name)").lineLimit(1).truncationMode(.middle)
								}
								.accessibilityIdentifier("artifact-share-project")
								MenuNote(text: "Members can open the latest version, and not the session.")
							}
						}
						Toggle("Public link", isOn: Binding { artifact.publicUrl != nil } set: { on in Task { await app.artifacts.publish(artifact.id, on) } })
							.accessibilityIdentifier("artifact-share-public")
						MenuNote(text: "Anyone with this link can open the page without signing in. It always shows the latest version, so what the agent publishes next appears there too.")
					}
					.toggleStyle(.paper(row: true))
					.disabled(app.artifacts.changing.contains(artifact.id))
				}
				MenuRule()
				copy("Copy link", "copy", artifact.url)
				if let link = artifact.publicUrl { copy("Copy public link", "globe", link) }
			}
			.paperMenu()
			.onDisappear { copied = nil }
		}
	}

	private func copy(_ title: String, _ icon: String, _ link: String) -> some View {
		Button {
			Clipboard.copy(link)
			copied = link
		} label: {
			HStack(spacing: 8) {
				Icon(name: copied == link ? "check" : icon)
				Text(copied == link ? "Copied" : title)
				Spacer(minLength: 0)
			}
		}
		.buttonStyle(.menuRow)
	}
}
