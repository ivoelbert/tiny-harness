// The directory of projects and a project's page: its emblem, the sessions on show, and what it has set up.
import XCTest

@MainActor
final class ProjectTests: XCTestCase {
	private func project(_ app: AppModel, _ id: String) throws -> Project { try XCTUnwrap(app.projects.first { $0.id == id }) }

	// test/emblem.test.ts has the same pairs, so every device draws the same emblem.
	func testAnIdGivesTheEmblemThePageGives() {
		for (id, emblem) in [("p-harness", "1046"), ("p-site", "6504"), ("p-notes", "5479"), ("p-old", "3734"), ("", "7342"), ("é", "6727"), ("3f2504e0-4f89-11d3-9a0c-0305e82c3301", "2428")] {
			XCTAssertEqual(Emblem.given(id), emblem, id)
		}
	}

	func testEmblemsOnOfferAreDifferent() {
		let more = Emblem.more(11, besides: ["1046"])
		XCTAssertEqual(Set(more).count, 11)
		XCTAssertFalse(more.contains("1046"))
		XCTAssertTrue(more.allSatisfy(Emblem.known))
		for bad in ["", "123", "12345", "12a4", "١٢٣٤"] { XCTAssertFalse(Emblem.known(bad), bad) }
	}

	func testAChosenEmblemStaysThroughOtherChanges() async throws {
		let app = await TestApp.make()
		XCTAssertEqual(try project(app, "p-site").shownEmblem, "6504")
		XCTAssertNil(try project(app, "p-site").fields["emblem"], "One its id gives is not saved.")
		_ = try await app.saveProject(project(app, "p-site"), project(app, "p-site").fields.merging(["emblem": "9048"]) { $1 })
		XCTAssertEqual(try project(app, "p-site").shownEmblem, "9048")
		_ = try await app.saveProject(project(app, "p-site"), project(app, "p-site").fields.merging(["archived": true]) { $1 })
		XCTAssertEqual(try project(app, "p-site").shownEmblem, "9048")
	}

	// test/icon.test.ts places the same pictures.
	func testAPictureFillsTheIconOrStandsOnAGround() throws {
		func place(_ width: Int, _ height: Int, _ gray: UInt8, _ shape: (Int, Int) -> Bool) -> ProjectIcon.Place? {
			let pixels: [UInt8] = (0 ..< width * height).flatMap { at -> [UInt8] in shape(at % width, at / width) ? [gray, gray, gray, 255] : [0, 0, 0, 0] }
			return ProjectIcon.place(pixels, width: width, height: height)
		}
		XCTAssertEqual(place(256, 128, 90) { _, _ in true }, .init(scale: 2, x: 128, y: 64, dark: false))
		let app = try XCTUnwrap(place(100, 100, 90) { x, y in (10 ..< 90).contains(x) && (10 ..< 90).contains(y) && !((x < 14 || x > 85) && (y < 14 || y > 85)) })
		XCTAssertTrue(app.scale > 256 / 80.0 && app.scale < 1.1 * 256 / 80)
		XCTAssertEqual([app.x, app.y], [50, 50])
		func mark(_ gray: UInt8) -> ProjectIcon.Place? { place(200, 100, gray) { x, y in (40 ..< 60).contains(y) && (50 ..< 150).contains(x) && x % 4 < 2 } }
		XCTAssertEqual(mark(0), .init(scale: 176 / 98.0, x: 101, y: 50, dark: false))
		XCTAssertEqual(mark(255)?.dark, true)
		XCTAssertNil(place(10, 10, 0) { _, _ in false })
	}

	// A wide picture, blue above and red below, cut to its middle the right way up.
	func testAnIconIsOneSquarePNG() throws {
		let context = try XCTUnwrap(CGContext(data: nil, width: 600, height: 300, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
		context.setFillColor(CGColor(red: 1, green: 0, blue: 0, alpha: 1))
		context.fill(CGRect(x: 0, y: 0, width: 600, height: 150))
		context.setFillColor(CGColor(red: 0, green: 0, blue: 1, alpha: 1))
		context.fill(CGRect(x: 0, y: 150, width: 600, height: 150))
		let png = try XCTUnwrap(ProjectIcon.make(XCTUnwrap(context.makeImage())))
		XCTAssertEqual([UInt8](png.prefix(24)), [0x89, 0x50, 0x4E, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 1, 0])
		// The Worker looks for the end of the file (validIcon in src/projects.ts).
		XCTAssertEqual([UInt8](png.suffix(8)), [0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82])
		let again = try XCTUnwrap(ProjectIcon.make(from: png).flatMap(ProjectIcon.read))
		var pixels = [UInt8](repeating: 0, count: 256 * 256 * 4)
		pixels.withUnsafeMutableBytes {
			CGContext(data: $0.baseAddress, width: 256, height: 256, bitsPerComponent: 8, bytesPerRow: 1024, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)?
				.draw(again, in: CGRect(x: 0, y: 0, width: 256, height: 256))
		}
		XCTAssertGreaterThan(pixels[(20 * 256 + 128) * 4 + 2], 200)
		XCTAssertGreaterThan(pixels[(236 * 256 + 128) * 4], 200)
		XCTAssertNil(ProjectIcon.make(from: Data("not a picture".utf8)))
	}

	func testAnIconShowsAtOnceAndStaysUntilItIsRemoved() async throws {
		let app = await TestApp.make(["icon"])
		let harness = try project(app, "p-harness")
		XCTAssertNil(app.icons.cached(harness))
		let shown = await app.icons.picture(harness)
		XCTAssertEqual(shown?.width, ProjectIcon.side)
		let png = try await app.api.call("GET", "/projects/p-harness/icon?v=1")
		func save(_ id: String, _ change: [String: Any]) async throws { _ = try await app.saveProject(project(app, id), project(app, id).fields.merging(change) { $1 }) }
		try await save("p-site", ["image": XCTUnwrap(IconChange.new(png).field)])
		XCTAssertNotNil(try app.icons.cached(project(app, "p-site")))
		let icon = try project(app, "p-site").icon
		// Other settings, and archiving, leave it. The app never sends the version back.
		try await save("p-site", ["archived": true])
		XCTAssertEqual(try project(app, "p-site").icon, icon)
		XCTAssertNil(try project(app, "p-site").fields["icon"])
		XCTAssertNil(IconChange.none.field)
		try await save("p-site", ["image": XCTUnwrap(IconChange.remove.field)])
		XCTAssertNil(try project(app, "p-site").icon)
	}

	func testArchivingTheProjectOnShowGoesToTheDirectory() async throws {
		let app = await TestApp.make()
		app.showProject("p-site")
		XCTAssertEqual(app.projectShown?.id, "p-site")
		_ = try await app.saveProject(project(app, "p-site"), project(app, "p-site").fields.merging(["archived": true]) { $1 })
		XCTAssertEqual(app.place, .projects)
		// Its page still opens, and restoring stays on it.
		app.showProject("p-site")
		_ = try await app.saveProject(project(app, "p-site"), project(app, "p-site").fields.merging(["archived": false]) { $1 })
		XCTAssertEqual(app.projectShown?.id, "p-site")
	}

	func testSendingFromAProjectsPageOpensTheSession() async throws {
		let app = await TestApp.make()
		app.show(.projects)
		app.showProject("p-site")
		app.current.draft = "Make the header smaller"
		await app.current.send()
		XCTAssertNil(app.projectShown)
		XCTAssertEqual(app.sessions.first { $0.id == app.current.id }?.projectId, "p-site")
		app.goBack()
		XCTAssertEqual(app.place, .projects)
	}

	func testACardShowsWhatNeedsALookWithoutMovingRows() async throws {
		let app = await TestApp.make(["marks"])
		let group = app.group(of: try project(app, "p-harness"))
		XCTAssertEqual(Set(group.older.map(\.id)), ["s-old", "s-older"])
		let all = (group.families + group.older).map(\.id)
		let shown = group.glance(3).map(\.id)
		XCTAssertEqual(shown.count, 3)
		// The audit is a thread of the flaky tests, which speak for it.
		XCTAssertTrue(shown.contains("s-flaky"))
		XCTAssertEqual(shown, all.filter(shown.contains))
		XCTAssertEqual(group.glance(100).map(\.id), all)
	}

	func testAnArchivedProjectListsItsSessionsOnItsPageOnly() async throws {
		let app = await TestApp.make()
		_ = try await app.saveProject(project(app, "p-site"), project(app, "p-site").fields.merging(["archived": true]) { $1 })
		XCTAssertFalse(app.listing.groups.contains { $0.id == "p-site" })
		XCTAssertEqual(Set(app.group(of: try project(app, "p-site")).families.map(\.id)), ["s-pricing", "s-copy"])
	}

	func testAProjectsPageSaysWhatIsSetUp() async throws {
		let app = await TestApp.make(["team"])
		let harness = try project(app, "p-harness")
		func value(_ kind: ProjectFact.Kind, _ project: Project) -> ProjectFact? { app.facts(of: project).first { $0.kind == kind } }
		XCTAssertEqual(value(.secrets, harness)?.value, "", "Nothing is claimed before the Worker answers.")
		await app.loadSetup(of: "p-harness")
		XCTAssertEqual(value(.people, harness)?.value, "You, Max · 1 invited")
		XCTAssertEqual(value(.secrets, harness)?.value, "2 saved")
		XCTAssertEqual(value(.channels, harness)?.value.hasPrefix("#"), true)
		XCTAssertEqual(value(.connections, harness)?.value, "GitHub, PostHog, Linear")
		let notes = try project(app, "p-notes")
		await app.loadSetup(of: "p-notes")
		XCTAssertEqual(value(.people, notes), ProjectFact(kind: .people, value: "Only you", empty: true))
		XCTAssertEqual(value(.secrets, notes), ProjectFact(kind: .secrets, value: "None saved", empty: true))
		XCTAssertEqual(value(.settings, notes)?.value, "Last used model · 2 vCPU · 8 GiB")
		XCTAssertNil(value(.settings, try project(app, "p-old")), "An archived project has no settings to change.")
	}
}
