import SwiftUI

struct BillingSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var bill: Bill?
	@State private var error: String?
	@State private var slow = false

	@State private var amount = ""
	@State private var saving = false
	@State private var usage: NamespaceUsage?
	@State private var usageFailed = false

	private func stamp(_ ms: Double) -> String {
		Date(timeIntervalSince1970: ms / 1000).formatted(date: .abbreviated, time: .shortened)
	}

	private func load(_ value: Bill) {
		bill = value
		amount = value.spending.limitCents.map { String(format: "%.2f", Double($0) / 100) } ?? ""
	}

	private func save(_ cents: Int?) {
		saving = true
		error = nil
		Task {
			defer { saving = false }
			do { load(try await app.api.setSpendingLimit(cents)) }
			catch { self.error = error.localizedDescription }
		}
	}

	// Cloudflare reports calendar days. Keep them the same on either side of UTC.
	private func day(_ value: String) -> String {
		guard let date = try? Date(value, strategy: .iso8601.year().month().day()) else { return value }
		return date.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, timeZone: .gmt))
	}

	var body: some View {
		SheetPage(title: "Spending", lede: bill.map { "\(day($0.start)) – \(day($0.end))" }) {
			if let bill {
				let spend = bill.spending
				Section {
					if let total = bill.total {
						LabeledContent("Cloudflare charges", value: total, format: .currency(code: bill.currency))
							.fontWeight(.semibold)
						if let limit = spend.limitCents {
							LabeledContent("Remaining", value: max(0, Double(limit) / 100 - total), format: .currency(code: bill.currency))
						}
					} else {
						LabeledContent("Cloudflare usage", value: "Pending")
					}
					if let latest = bill.latest {
						LabeledContent("Usage through", value: day(latest))
					}
					LabeledContent("Resets", value: stamp(spend.resetAt))
					DisclosureGroup("Cloudflare details") {
						ForEach(bill.items, id: \.name) { item in
							LabeledContent(item.name, value: item.cost, format: .currency(code: bill.currency))
						}
						LabeledContent("Last checked", value: stamp(spend.checkedAt))
					}
					if let pause = spend.pause { SheetNote(text: pause) }
				} footer: {
					SheetNote(text: "The limit covers the entire Cloudflare account and excludes cloud Macs. Delayed reports can put charges over the limit.")
				}
				if bill.currency == "USD" {
					Section {
						SheetField("Limit (USD)", text: $amount, prompt: "No limit").typedExactly()
						HStack {
							Button("Save Limit") { if let cents = Bill.cents(amount) { save(cents) } }
								.disabled(Bill.cents(amount) == nil || Bill.cents(amount) == spend.limitCents)
							if spend.limitCents != nil {
								Spacer()
								Button("Remove Limit", role: .destructive) { save(nil) }
							}
						}
						.buttonStyle(.borderless)
						if let error { SheetError(text: error) }
					} footer: {
						SheetNote(text: "Set the limit to zero to pause paid work for everyone.")
					}
					.disabled(saving)
				}
				if bill.namespaceUsage == true {
					Section {
						if let usage {
							LabeledContent("Mac runtime", value: usage.runtime)
							LabeledContent("Compute unit minutes", value: usage.unitMinutes.formatted())
							LabeledContent("Last checked", value: stamp(usage.checkedAt))
						} else if usageFailed {
							SheetError(text: "Couldn’t load Mac usage from Namespace.")
							Button("Try Again") { usageFailed = false }
						} else {
							ProgressView("Loading Mac usage…")
								.task {
									do { usage = try await app.api.get("/billing/namespace") }
									catch { if !Task.isCancelled { usageFailed = true } }
								}
						}
						Link("Open Namespace Billing", destination: URL(string: "https://cloud.namespace.so/workspace/settings/billing")!)
					} header: {
						if let usage {
							Text("Namespace · \(day(usage.start)) – \(day(usage.end)) UTC")
						} else {
							Text("Namespace")
						}
					} footer: {
						SheetNote(text: "Includes all Macs in the Namespace workspace.")
					}
				}
			} else if let error {
				Section {
					SheetError(text: error)
					Button("Try Again") { self.error = nil }
				}
			} else {
				ProgressView("Loading spending…")
					.frame(maxWidth: .infinity)
					.opacity(slow ? 1 : 0)
					.listRowBackground(Color.clear)
					.task {
						try? await Task.sleep(for: .milliseconds(250))
						if !Task.isCancelled { slow = true }
					}
					.task {
						do { load(try await app.api.get("/billing/cloudflare")) } catch {
							if !Task.isCancelled { self.error = error.localizedDescription }
							slow = false
						}
					}
			}
		}
		.sheetBar {
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
	}
}
