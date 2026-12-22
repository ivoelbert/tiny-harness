// Signing in is half poster: the three shapes at large scale, cut by the edge of the window, and the way in beside
// them. It fills the whole window, under a title bar that shows nothing. On a phone the poster is a band across the
// top and the way in is under it, as on the page when it is narrow. The band's paper runs up under the clock and the
// shapes start below it, so the clock never stands on the circle.
import SwiftUI

struct SignInView: View {
	@Environment(AppModel.self) private var app
	@State private var shown = false

	var body: some View {
		Group {
			if Th.phone {
				// The reader stays inside the safe area, which is how it knows the clock's height, and what it holds
				// runs out to the screen's edges.
				GeometryReader { box in
					let bar = box.safeAreaInsets.top
					VStack(spacing: 0) {
						poster(under: bar).frame(height: bar + box.size.height * 0.34)
						card.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
					}
					.ignoresSafeArea()
				}
			} else {
				HStack(spacing: 0) {
					poster(under: 0)
					card
						.frame(width: 360)
						.frame(minWidth: 380, maxWidth: .infinity, maxHeight: .infinity)
				}
				.ignoresSafeArea()
			}
		}
		.onPaper()
		.toolbar(removing: .title)
		.barless()
		.onAppear { withAnimation(Th.easeOut(0.9)) { shown = true } }
	}

	// `bar` is the height of what the system draws over the top of the poster: the iPhone's clock.
	private func poster(under bar: CGFloat) -> some View {
		Poster(shown: shown).padding(.top, bar).frame(maxWidth: .infinity, maxHeight: .infinity).background(Th.side).clipped()
	}

	private var card: some View {
		VStack(alignment: .leading, spacing: 14) {
			Logo(size: 32).padding(.bottom, 10)
			Headline(text: "sign in to tiny-harness", size: Th.phone ? 34 : 40)
			Text("Coding agents in the cloud, on your own plan.")
				.font(.ui(14)).foregroundStyle(Th.ink2)
				.padding(.top, -2).padding(.bottom, 14)
			if let error = app.signInError {
				Problem(text: error).transition(.opacity).accessibilityIdentifier("sign-in-error")
			}
			VStack(spacing: 10) {
				ForEach(app.providers) { provider in
					let chosen = app.signingInWith == provider.id
					Button { Task { await app.signIn(with: provider.id) } } label: {
						ZStack(alignment: .leading) {
							Group {
								if chosen { Spinner(size: 10) } else { Image(provider.id).resizable().frame(width: 18, height: 18) }
							}
							.frame(width: 18).padding(.leading, 14)
							Text("Continue with \(provider.title)").frame(maxWidth: .infinity)
						}
					}
					.buttonStyle(ProviderStyle())
					.opacity(app.signingInWith != nil && !chosen ? 0.4 : 1)
				}
			}
			.disabled(app.signingInWith != nil)
			if app.providers.isEmpty {
				Text("Sign-in is unavailable. Contact the owner for help.")
					.font(.ui(12.5)).foregroundStyle(Th.ink2)
			}
		}
		.padding(.vertical, 32).padding(.horizontal, 24)
		.opacity(shown ? 1 : 0).offset(y: shown ? 0 : 6)
		.animation(Th.ease(0.2), value: app.signInError)
		.animation(Th.ease(0.2), value: app.signingInWith)
	}
}

// The way in, which turns the agent's yellow under the pointer.
private struct ProviderStyle: ButtonStyle {
	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			label
				.font(.ui(13, .semibold))
				.foregroundStyle(state.lit || state.down ? Th.black : Th.ink)
				.frame(height: 44)
				.card(state.down ? Th.yellow.mix(with: Th.black, by: 0.12) : state.lit ? Th.yellow : Th.surface, corner: Th.card, line: state.lit || state.down ? .clear : Th.fillStrong)
				.focusShape(RoundedRectangle(cornerRadius: Th.card, style: .continuous))
		}
		.makeBody(configuration: configuration)
	}
}

// The composition, sized by the shorter side of the poster as the page sizes it with cqmin, and on a phone by the
// band's height, as the page's narrow rules size it with cqh.
private struct Poster: View {
	let shown: Bool

	var body: some View {
		GeometryReader { box in
			let m = (Th.phone ? box.size.height : min(box.size.width, box.size.height)) / 100
			let top = Th.phone ? 4 * m : box.size.height * 0.14
			// Each shape's side and where it sits, in hundredths: x from the left edge, y below the circle's top.
			let circle: (side: CGFloat, x: CGFloat) = Th.phone ? (74, -6) : (78, -14)
			let square: (side: CGFloat, x: CGFloat, y: CGFloat) = Th.phone ? (44, 50, 30) : (40, 46, 46)
			let triangle: (side: CGFloat, x: CGFloat, y: CGFloat) = Th.phone ? (50, 98, 30.7) : (46, 52, 6.2)
			ZStack(alignment: .topLeading) {
				Circle().fill(Th.blue).frame(width: circle.side * m, height: circle.side * m).offset(x: circle.x * m, y: top)
					.rise(shown, delay: 0)
				Rectangle().fill(Th.red).frame(width: square.side * m, height: square.side * m).offset(x: square.x * m, y: top + square.y * m)
					.rise(shown, delay: 0.08)
				Triangle().fill(Th.yellow).frame(width: triangle.side * m, height: triangle.side * m * 0.866).offset(x: triangle.x * m, y: top + triangle.y * m)
					.rise(shown, delay: 0.16)
			}
			.frame(width: box.size.width, height: box.size.height, alignment: .topLeading)
		}
		.accessibilityHidden(true)
	}
}

private extension View {
	func rise(_ shown: Bool, delay: Double) -> some View {
		opacity(shown ? 1 : 0).offset(y: shown ? 0 : 6).animation(Th.easeOut(0.9).delay(delay), value: shown)
	}
}
