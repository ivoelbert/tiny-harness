import XCTest

@MainActor
final class InvitationTests: XCTestCase {
	func testInvitationsAreIndependentOfSpending() async throws {
		let viewer = await TestApp.make(["billing-viewer"])
		XCTAssertNotEqual(viewer.me?.admin, true)
		do {
			let _: Invitations = try await viewer.api.get("/invitations")
			XCTFail("A billing viewer read the invitation list.")
		} catch let error as APIError {
			XCTAssertEqual(error.status, 404)
		}

		let app = await TestApp.make(["admin", "legacy", "no-billing"])
		XCTAssertEqual(app.me?.admin, true)
		let preview: Invitations = try await app.api.get("/invitations")
		XCTAssertFalse(preview.managed)
		let list = try await app.api.changeInvitation("migrate", email: "", revision: preview.revision)
		XCTAssertTrue(list.managed)
		let email = "new@example.com"
		let invited = try await app.api.changeInvitation("invite", email: email, revision: list.revision)
		XCTAssertEqual(invited.accounts.first { $0.email == email }?.state, .invited)
		let canceled = try await app.api.changeInvitation("revoke", email: email, revision: invited.revision)
		XCTAssertEqual(canceled.accounts.first { $0.email == email }?.state, .revoked)
	}
}
