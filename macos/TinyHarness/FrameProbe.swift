// Counts the screen refreshes the main thread missed, so a change to scrolling or streaming can be measured before
// and after instead of judged by eye. It exists only in debug builds and runs only when asked: TH_DEMO_FRAMES=1
// prints one line a second to stderr, such as "frames 1797425000 shown 58 missed 2 worst 34ms busiest 21ms". A
// refresh is missed when the main thread was still busy with the last one as it came due, which is what a person sees
// as a stutter. `worst` is the longest time between two refreshes, and `busiest` the longest the main thread worked
// without a rest: a long `worst` beside a short `busiest` is the system's doing, not the app's.
#if DEBUG
import AppKit

@MainActor
final class FrameProbe: NSObject {
	static let shared = FrameProbe()
	private var link: CADisplayLink?
	private var last: CFTimeInterval = 0
	private var second = 0
	private var shown = 0, missed = 0
	private var worst: CFTimeInterval = 0
	private var woke: CFTimeInterval = 0
	private var busiest: CFTimeInterval = 0

	func start() {
		guard link == nil, let screen = NSScreen.main else { return }
		link = screen.displayLink(target: self, selector: #selector(tick))
		link?.add(to: .main, forMode: .common)
		let rests = CFRunLoopActivity.afterWaiting.rawValue | CFRunLoopActivity.beforeWaiting.rawValue
		let observer = CFRunLoopObserverCreateWithHandler(nil, rests, true, 0) { [weak self] _, activity in
			MainActor.assumeIsolated {
				guard let self else { return }
				let now = CACurrentMediaTime()
				if activity == .afterWaiting { self.woke = now } else if self.woke > 0 {
					self.busiest = max(self.busiest, now - self.woke)
					self.woke = 0
				}
			}
		}
		CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
	}

	@objc private func tick(_ link: CADisplayLink) {
		defer { last = link.timestamp }
		guard last > 0, link.duration > 0 else { return }
		let gap = link.timestamp - last
		shown += 1
		missed += max(0, Int((gap / link.duration).rounded()) - 1)
		worst = max(worst, gap)
		let now = Int(Date().timeIntervalSince1970)
		guard now != second else { return }
		FileHandle.standardError.write(Data("frames \(now) shown \(shown) missed \(missed) worst \(Int((worst * 1000).rounded()))ms busiest \(Int((busiest * 1000).rounded()))ms\n".utf8))
		second = now
		shown = 0
		missed = 0
		worst = 0
		busiest = 0
	}
}
#endif
