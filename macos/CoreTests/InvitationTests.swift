import XCTest

@MainActor
final class InvitationTests: XCTestCase {
	func testInvitationsAreIndependentOfSpending() async throws {
		let viewer = await TestApp.make(["guest"])
		XCTAssertNotEqual(viewer.me?.admin, true)
		do {
			let _: Invitations = try await viewer.api.get("/invitations")
			XCTFail("A guest read the invitation list.")
		} catch let error as APIError {
			XCTAssertEqual(error.status, 404)
		}

		let app = await TestApp.make(["no-billing"])
		XCTAssertEqual(app.me?.admin, true)
		let list: Invitations = try await app.api.get("/invitations")
		XCTAssertEqual(list.current.map(\.state), [.owner, .active, .invited, .revoked])
		XCTAssertTrue(list.current.last?.pending == true)
		XCTAssertEqual(list.previous.map(\.email), ["ali@example.com"])
		let email = "new@example.com"
		let invited = try await app.api.changeInvitation("invite", email: email, revision: list.revision)
		XCTAssertEqual(invited.accounts.first { $0.email == email }?.state, .invited)
		let canceled = try await app.api.changeInvitation("revoke", email: email, revision: invited.revision)
		XCTAssertFalse(canceled.accounts.contains { $0.email == email })
	}
}
