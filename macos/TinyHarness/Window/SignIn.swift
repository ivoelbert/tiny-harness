// Signing in is half poster: the three shapes at large scale, cut by the edge of the window, and the way in beside
// them. It fills the whole window, under a title bar that shows nothing.
import SwiftUI

struct SignInView: View {
	@Environment(AppModel.self) private var app
	@State private var shown = false

	var body: some View {
		HStack(spacing: 0) {
			Poster(shown: shown)
				.frame(maxWidth: .infinity, maxHeight: .infinity)
				.background(Th.side)
				.clipped()
			card
				.frame(width: 360)
				.frame(minWidth: 380, maxWidth: .infinity, maxHeight: .infinity)
		}
		.onPaper()
		.ignoresSafeArea()
		.toolbar(removing: .title)
		.toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
		.onAppear { withAnimation(Th.easeOut(0.9)) { shown = true } }
	}

	private var card: some View {
		VStack(alignment: .leading, spacing: 14) {
			Logo(size: 32).padding(.bottom, 10)
			Headline(text: "sign in to tiny-harness", size: 40)
			Text("Claude Code in the cloud, on your own Claude plan.")
				.font(.jost(15)).foregroundStyle(Th.ink2)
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
				Text("No way of signing in is set up yet. Whoever runs this tiny-harness adds Google or GitHub with npm run sign-in.")
					.font(.jost(13.5)).foregroundStyle(Th.ink2)
			}
		}
		.padding(.vertical, 32).padding(.horizontal, 24)
		.opacity(shown ? 1 : 0).offset(y: shown ? 0 : 6)
		.animation(Th.ease(0.2), value: app.signInError)
		.animation(Th.ease(0.2), value: app.signingInWith)
	}
}

// The way in: paper with the black edge, which turns the agent's yellow under the pointer.
private struct ProviderStyle: ButtonStyle {
	func makeBody(configuration: Configuration) -> some View {
		ControlStyle { label, state in
			label
				.font(.jost(14.5, 600))
				.foregroundStyle(state.lit || state.down ? Th.black : Th.ink)
				.frame(height: 44)
				.background(state.down ? Th.yellow.mix(with: Th.black, by: 0.12) : state.lit ? Th.yellow : Th.surface)
				.edge()
				.offset(y: state.down ? 1 : 0)
		}
		.makeBody(configuration: configuration)
	}
}

// The composition, sized by the shorter side of the poster as the page sizes it with cqmin.
private struct Poster: View {
	let shown: Bool

	var body: some View {
		GeometryReader { box in
			let m = min(box.size.width, box.size.height) / 100
			let top = box.size.height * 0.14
			ZStack(alignment: .topLeading) {
				Circle().fill(Th.blue).frame(width: 78 * m, height: 78 * m).offset(x: -14 * m, y: top)
					.rise(shown, delay: 0)
				Rectangle().fill(Th.red).frame(width: 40 * m, height: 40 * m).offset(x: 46 * m, y: top + 46 * m)
					.rise(shown, delay: 0.08)
				Triangle().fill(Th.yellow).frame(width: 46 * m, height: 46 * m * 0.866).offset(x: 52 * m, y: top + 46 * m - 39.8 * m)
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
