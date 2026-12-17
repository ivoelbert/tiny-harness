import SwiftUI

struct BillingSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var bill: Bill?
	@State private var error: String?
	@State private var slow = false

	// Cloudflare reports calendar days. Keep them the same on either side of UTC.
	private func day(_ value: String) -> String {
		guard let date = try? Date(value, strategy: .iso8601.year().month().day()) else { return value }
		return date.formatted(Date.FormatStyle(date: .abbreviated, time: .omitted, timeZone: .gmt))
	}

	var body: some View {
		SheetPage(title: "Cloudflare Spend", lede: bill.map { "\(day($0.start)) – \(day($0.end))" }) {
			if let bill {
				Section {
					ForEach(bill.items, id: \.name) { item in
						LabeledContent(item.name, value: item.cost, format: .currency(code: bill.currency))
					}
					LabeledContent("Total", value: bill.total?.formatted(.currency(code: bill.currency)) ?? "Pending")
						.fontWeight(.semibold)
				} footer: {
					SheetNote(text: bill.latest.map { "Account-wide usage through \(day($0))." } ?? "Cloudflare hasn’t reported usage for this cycle yet.")
				}
			} else if let error {
				Section {
					SheetError(text: error)
					Button("Try Again") { self.error = nil }
				}
			} else {
				ProgressView("Loading Cloudflare charges…")
					.frame(maxWidth: .infinity)
					.opacity(slow ? 1 : 0)
					.listRowBackground(Color.clear)
					.task {
						try? await Task.sleep(for: .milliseconds(250))
						if !Task.isCancelled { slow = true }
					}
					.task {
						do { bill = try await app.api.get("/billing") } catch {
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
