import SwiftUI

struct BillingSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var bill: Bill?
	@State private var error: String?
	@State private var slow = false

	@State private var amount = ""
	@State private var saving = false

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
					LabeledContent("Estimated total", value: spend.committed, format: .currency(code: bill.currency))
						.fontWeight(.semibold)
					if let limit = spend.limitCents {
						LabeledContent("Remaining", value: max(0, Double(limit) / 100 - spend.committed), format: .currency(code: bill.currency))
					}
					LabeledContent("Resets", value: stamp(spend.resetAt))
					if let pause = spend.pause { SheetNote(text: pause) }
				}
				if bill.currency == "USD" {
					Section {
						SheetField("Shared limit (USD)", text: $amount, prompt: "No limit").typedExactly()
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
						SheetNote(text: "One limit for everyone. Set it to zero to pause paid work.")
					}
					.disabled(saving)
				}
				Section {
					LabeledContent("Cloudflare charges", value: bill.total ?? bill.items.first?.cost ?? 0, format: .currency(code: bill.currency))
					LabeledContent("Recent usage (est.)", value: spend.cloud, format: .currency(code: bill.currency))
					LabeledContent("Cloud Macs (est.)", value: spend.mac, format: .currency(code: bill.currency))
				} footer: {
					SheetNote(text: "We estimate recent usage until Cloudflare reports it. Each Mac reserves an hour plus startup time. Late charges, storage and shutdown costs can exceed the limit.")
				}
				Section {
					DisclosureGroup("Cloudflare details") {
						ForEach(bill.items, id: \.name) { item in
							LabeledContent(item.name, value: item.cost, format: .currency(code: bill.currency))
						}
						LabeledContent("Last checked", value: stamp(spend.checkedAt))
					}
				} footer: {
					SheetNote(text: bill.latest.map { "Account-wide usage through \(day($0))." } ?? "Only the plan fee is available so far.")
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
						do { load(try await app.api.get("/billing")) } catch {
							if !Task.isCancelled { self.error = error.localizedDescription }
							slow = false
						}
					}
			}
		}
		.toolbar {
			ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
		}
	}
}
