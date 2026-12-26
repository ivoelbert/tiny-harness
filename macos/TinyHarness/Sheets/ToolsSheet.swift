// The tools a project's new sessions start with, how each one went, and its script. The agent proposes them in a
// conversation (Session/ToolCard.swift), so here they are only read and removed.
import SwiftUI

struct ToolsSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	let projectId: String
	@State private var tools: [ProjectTool]?
	@State private var open: Set<String> = []
	@State private var removing: String?
	@State private var attempt = 0
	@State private var error: String?

	private var project: Project? { app.projects.first { $0.id == projectId } }
	private var editable: Bool { project.map { !$0.archived && app.manages($0) } == true }
	private var how: String {
		if project?.archived == true { return "Restore this project to change its tools." }
		return editable ? "To add one, ask the agent in a session, such as “This project needs Bun”. You approve it there." : "An admin can add and remove tools."
	}

	var body: some View {
		SheetPage(title: "\(project?.name ?? "Project") Tools", lede: "New sessions start with these installed.", width: 520) {
			if let error {
				Section {
					SheetError(text: error)
					if tools == nil { Button("Try Again") { attempt += 1 } }
				}
			}
			if let tools {
				Section {
					if tools.isEmpty { Text("No tools yet.").foregroundStyle(.secondary) }
					ForEach(tools) { row($0) }
				} footer: {
					SheetNote(text: how)
				}
			} else if error == nil { SheetProgress(title: "Loading tools…") }
		}
		.toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
		// A removal ends the reading under way, and its end starts another.
		.task(id: "\(attempt) \(removing ?? "")") { if removing == nil { await follow() } }
	}

	private func row(_ tool: ProjectTool) -> some View {
		DisclosureGroup(isExpanded: Binding { open.contains(tool.id) } set: { if $0 { open.insert(tool.id) } else { open.remove(tool.id) } }) {
			VStack(alignment: .leading, spacing: 8) {
				if tool.status == .failed {
					Text("New sessions start without it. Ask the agent to fix it.").foregroundStyle(.secondary)
					if let error = tool.error { Text(verbatim: error).font(.callout).foregroundStyle(.secondary).textSelection(.enabled) }
				}
				Text(verbatim: tool.script).font(.callout.monospaced()).textSelection(.enabled)
				Text("Checked with \(Text(verbatim: tool.check).monospaced())").font(.callout).foregroundStyle(.secondary)
				if editable {
					Button("Remove Tool…", role: .destructive) { remove(tool) }
						.disabled(removing != nil).padding(.top, 4)
						.accessibilityLabel("Remove \(tool.label)").accessibilityIdentifier("remove-\(tool.id)")
				}
			}
			.fixedSize(horizontal: false, vertical: true)
			.frame(maxWidth: .infinity, alignment: .leading)
			.padding(.vertical, 4)
		} label: {
			HStack(spacing: 12) {
				Text(verbatim: tool.label).fixedSize(horizontal: false, vertical: true)
				Spacer(minLength: 0)
				switch tool.status {
				case .ready: Text("Ready").foregroundStyle(.secondary)
				case .preparing: Text("Preparing").foregroundStyle(.secondary)
				case .failed: Text("Couldn’t install").foregroundStyle(.red)
				case nil: EmptyView()
				}
			}
		}
	}

	// Reads the list, and again every few seconds while a tool is being installed.
	private func follow() async {
		repeat {
			do {
				tools = try await app.tools(in: projectId)
				error = nil
			} catch is SignedOut { return } catch {
				if Task.isCancelled { return }
				// A check that fails while the list is up tries again without taking the list away.
				guard tools != nil else { self.error = error.localizedDescription; return }
			}
			guard tools?.contains(where: { $0.status == .preparing }) == true else { return }
			try? await Task.sleep(for: .seconds(5))
		} while !Task.isCancelled
	}

	private func remove(_ tool: ProjectTool) {
		guard let project, removing == nil else { return }
		removing = tool.id
		error = nil
		Task {
			defer { removing = nil }
			do {
				if let left = try await app.removeTool(tool, from: project) { tools = left }
			} catch is SignedOut {} catch { self.error = error.localizedDescription }
		}
	}
}
