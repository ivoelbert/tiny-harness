// A request stays in the conversation after the person answers. The secure field never lives in the transcript.
import SwiftUI

struct SecretCard: View {
	@Environment(AppModel.self) private var app
	let info: SecretRequest
	let session: SessionModel
	@State private var editing = false
	@State private var busy = false

	private var heading: String { info.remove ? "Secret deletion requested" : info.ephemeral ? "Temporary secret requested" : "Secret requested" }

	var body: some View {
		VStack(alignment: .leading, spacing: 12) {
			VStack(alignment: .leading, spacing: 4) {
				HStack(spacing: 6) {
					Icon(name: "padlock", size: 15)
					Text(verbatim: "\(heading) · \(info.projectName)").font(.ui(12.5, .semibold))
				}
				.foregroundStyle(Th.ink2)
				Text(verbatim: info.secret.name).font(.mono(Th.text, .semibold))
				if !info.reason.isEmpty {
					Text(verbatim: info.reason).font(.text(Th.text)).lineSpacing(4).foregroundStyle(Th.ink2)
						.padding(.leading, 12).padding(.vertical, 2)
						.overlay(alignment: .leading) { Th.line.frame(width: 2) }.padding(.top, 6)
				}
			}
			.fixedSize(horizontal: false, vertical: true)
			.frame(maxWidth: .infinity, alignment: .leading)
			HStack(spacing: 8) {
				if let answer = info.answer {
					if answer == .dismiss {
						Text("Dismissed").font(.ui(12.5)).foregroundStyle(Th.ink3)
					} else {
						Circle().fill(Th.blueMark).frame(width: 7, height: 7)
						Text(answer == .delete ? "Deleted" : answer == .ephemeral ? "Shared until sleep" : "Saved").font(.ui(12.5, .medium)).foregroundStyle(Th.blueMark)
					}
				} else if let host = session.host {
					Text("\(host.name) can answer this").font(.ui(12.5)).foregroundStyle(Th.ink3)
				} else {
					if info.remove {
						Button("Delete secret…") { respond(.delete) }.buttonStyle(.paper(.danger, height: Th.row))
					} else {
						Button(info.ephemeral ? "Share secret…" : info.secret.version == nil ? "Add secret…" : "Replace secret…") { editing = true }
							.buttonStyle(.paper(.act, height: Th.row))
					}
					Button("Dismiss") { respond(.dismiss) }.buttonStyle(.paper(.quiet, height: Th.row))
				}
			}
			.frame(minHeight: Th.row).disabled(busy)
		}
		.padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 12)
		.card()
		.accessibilityElement(children: .contain)
		.accessibilityIdentifier("secret-request-\(info.request)")
		.sheet(isPresented: $editing) {
			SheetStack {
				SecretEditorSheet(project: info.projectName, secret: info.secret, request: info) { _, value, action in
					try await session.answer(info, action: action, value: value)
				}
			}
		}
		.onChange(of: info.answer) { editing = false }
	}

	private func respond(_ action: SecretAction) {
		busy = true
		Task {
			defer { busy = false }
			do { try await session.answer(info, action: action) } catch { app.report(error) }
		}
	}
}
