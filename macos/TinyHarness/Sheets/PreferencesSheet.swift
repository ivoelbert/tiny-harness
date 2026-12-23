// The app's settings: how it looks and which microphone it uses on this device, and the way to what the account
// holds. The Mac shows them in its Settings window (TinyHarnessApp.swift) and the iPhone in a sheet.
import SwiftUI

struct PreferencesSheet: View {
	@Environment(\.dismiss) private var dismiss
	@State private var detail: Sheet?

	var body: some View {
		SheetPage(title: "Settings") {
			DeviceSettings()
			AccountSettings { detail = $0 }
		}
		.toolbar {
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
		.sheet(item: $detail) { SheetView(sheet: $0) }
	}
}

struct DeviceSettings: View {
	@Environment(AppModel.self) private var app
	@Environment(Shell.self) private var shell
	@State private var microphones: [Microphone] = []
	@State private var saved: Microphone?

	var body: some View {
		@Bindable var shell = shell
		let found = Microphone.find(saved, in: microphones)
		Section {
			Picker("Appearance", selection: $shell.appearance) {
				Text("Auto").tag("auto")
				Text("Light").tag("light")
				Text("Dark").tag("dark")
			}
			.pickerStyle(.segmented)
		} header: {
			// The iPhone's segments leave no room for the row's name.
			if Th.phone { Text("Appearance") }
		}
		Section {
			Picker("Microphone", selection: Binding { found ?? saved } set: { saved = $0; app.microphone = $0 }) {
				Text("System Default").tag(Microphone?.none)
				ForEach(microphones) { Text($0.name).tag(Microphone?.some($0)) }
				if let saved, found == nil { Text(saved.name).tag(Microphone?.some(saved)) }
			}
			.accessibilityIdentifier("microphone")
		} footer: {
			Text(saved != nil && found == nil ? "Not connected. Dictation uses the system default until it’s back." : "Used for dictation on this device.")
		}
		.onAppear {
			saved = app.microphone
			microphones = MicrophoneRecorder.inputs
		}
		.onReceive(MicrophoneRecorder.changes) { _ in microphones = MicrophoneRecorder.inputs }
	}
}

struct AccountSettings: View {
	@Environment(AppModel.self) private var app
	let open: (Sheet) -> Void

	private func row(_ title: String, value: String = "", _ sheet: Sheet) -> some View {
		LabeledContent {
			HStack {
				Text(value).lineLimit(1)
				Button("Manage…") { open(sheet) }.accessibilityLabel("Manage \(title)")
			}
		} label: { Text(title).fixedSize() }
	}

	var body: some View {
		Section("Account") {
			if let profile = app.me?.profile { LabeledContent(profile.name, value: profile.email) }
			row("AI Providers", value: app.connectedPlans.map { app.planName($0) }.formatted(.list(type: .and, width: .narrow)), .plans)
			row("Connections", .connections(nil))
			if app.me?.billing == true { row("Spending", .billing) }
			if app.me?.admin == true { row("Invitations", .invitations) }
		}
	}
}
