import XCTest

final class PictureScaleTests: XCTestCase {
	private let room = CGSize(width: 1000, height: 600)

	func testALargePictureFitsWholeAndZoomsToItsOwnSize() {
		let wide = PictureScale(CGSize(width: 4000, height: 1200), in: room)
		XCTAssertEqual(wide.fit, 0.25)
		XCTAssertEqual(wide.close, 1)
		XCTAssertEqual(PictureScale(CGSize(width: 1000, height: 6000), in: room).fit, 0.1)
	}

	func testASmallPictureOpensLargerWithoutLeavingTheRoom() {
		let small = PictureScale(CGSize(width: 200, height: 100), in: room)
		XCTAssertEqual(small.fit, 2.4)
		XCTAssertEqual(small.close, 4.8)
		XCTAssertEqual(PictureScale(CGSize(width: 200, height: 200), in: CGSize(width: 900, height: 300)).fit, 1.5)
	}

	func testAPictureThatAlreadyFitsKeepsItsSize() {
		let scale = PictureScale(CGSize(width: 640, height: 360), in: room)
		XCTAssertEqual(scale.fit, 1)
		XCTAssertEqual(scale.close, 2)
	}
}
