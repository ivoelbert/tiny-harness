import XCTest

@MainActor
final class ChannelTests: XCTestCase {
	func testOneAuthorizationServesTwoProjectsWithSeparateChoices() async throws {
		let app = await TestApp.make(["slack-empty"])
		let harness = ProjectChannels(app: app, project: "p-harness")
		let site = ProjectChannels(app: app, project: "p-site")
		try await harness.load()
		XCTAssertEqual(harness.ready, true)
		XCTAssertTrue(harness.workspaces.isEmpty)

		let team = try await harness.install()
		try await harness.load()
		XCTAssertEqual(harness.workspaces.first?.id, team)
		let page = try await harness.page(team: team, cursor: "")
		let channel = try XCTUnwrap(page.channels.first(where: \.isPrivate))
		try await harness.set(channel, team: team, on: true)
		try await site.load()
		XCTAssertEqual(site.workspaces.first?.id, team)
		XCTAssertFalse(site.connected(channel, team: team))
		try await site.set(channel, team: team, on: true)
		try await harness.set(channel, team: team, on: false)
		try await harness.load()
		try await site.load()
		XCTAssertFalse(harness.connected(channel, team: team))
		XCTAssertTrue(site.connected(channel, team: team))

		let workspace = try XCTUnwrap(harness.workspaces.first)
		let confirm = Platform.confirm
		defer { Platform.confirm = confirm }
		Platform.confirm = { question in
			XCTAssertTrue(question.message.contains("projects only you are in"))
			return false
		}
		let cancelled = try await harness.forget(workspace)
		XCTAssertFalse(cancelled)
		try await site.load()
		XCTAssertTrue(site.connected(channel, team: team))
		Platform.confirm = { _ in true }
		let forgotten = try await harness.forget(workspace)
		XCTAssertTrue(forgotten)
		try await site.load()
		XCTAssertTrue(harness.workspaces.isEmpty)
		XCTAssertTrue(site.workspaces.isEmpty)
	}

	func testPickerKeepsConnectedRowsFirstAndFiltersAcrossPages() async throws {
		let app = await TestApp.make()
		let model = ProjectChannels(app: app, project: "p-harness")
		try await model.load()
		let workspace = try XCTUnwrap(model.workspaces.first)
		var list = ChannelDirectory(channels: workspace.channels)
		let first = try await model.page(team: workspace.id, cursor: "")
		list.append(first)
		XCTAssertEqual(list.channels.prefix(2).map(\.name), ["engineering", "incidents"])
		XCTAssertFalse(list.cursor.isEmpty)
		XCTAssertTrue(list.matching("#support").isEmpty)
		let next = try await model.page(team: workspace.id, cursor: list.cursor)
		list.append(next)
		XCTAssertTrue(list.cursor.isEmpty)
		XCTAssertEqual(list.channels.count, Set(list.channels.map(\.id)).count)
		XCTAssertEqual(list.matching(" #SUP ").map(\.name), ["support"])
	}

	func testRefusedChangeLeavesTheOtherChannelsAlone() async throws {
		let app = await TestApp.make()
		let model = ProjectChannels(app: app, project: "p-harness")
		try await model.load()
		let workspace = try XCTUnwrap(model.workspaces.first)
		let missing = SlackChannel(id: "C999", name: "gone", isPrivate: false)
		do {
			try await model.set(missing, team: workspace.id, on: true)
			XCTFail("An unknown channel should not connect.")
		} catch let error as APIError { XCTAssertEqual(error.message, "No such Slack connection.") }
		XCTAssertTrue(model.saving.isEmpty)
		XCTAssertEqual(model.workspaces.first?.channels.map(\.id), workspace.channels.map(\.id))
	}

	func testSlackRefusalIsFinishedByTheWorker() async throws {
		let app = AppModel(transport: Demo(directory: TestApp.fixtures, state: ["slack-empty"]), web: { _ in
			URL(string: "tinyharness://slack?error=access_denied&state=app.demo")!
		}, defaults: UserDefaults(suiteName: UUID().uuidString)!, token: .some("demo"))
		let model = ProjectChannels(app: app, project: "p-site")
		do {
			_ = try await model.install()
			XCTFail("A denied authorization should not install a workspace.")
		} catch let error as APIError { XCTAssertEqual(error.message, "Slack connection cancelled.") }
		try await model.load()
		XCTAssertTrue(model.workspaces.isEmpty)
	}
}
