// Signing in is half poster: the three shapes at large scale, cut by the edge of the window, and the way in beside them.
import SwiftUI

struct SignInView: View {
	@Environment(AppModel.self) private var app
	@State private var shown = false

	var body: some View {
		HStack(spacing: 0) {
			Poster(shown: shown)
				.frame(maxWidth: .infinity, maxHeight: .infinity)
				.background(Th.side)
				.overlay(alignment: .trailing) { Rectangle().fill(Th.ink).frame(width: 2) }
				.clipped()
			card
				.frame(width: 360)
				.frame(maxWidth: .infinity, minHeight: 0)
				.frame(minWidth: 380)
		}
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
				HStack(alignment: .top, spacing: 10) {
					Icon(name: "info").foregroundStyle(Th.danger).padding(.top, 2)
					Text(error).font(.jost(13.5)).fixedSize(horizontal: false, vertical: true)
				}
				.padding(.vertical, 10).padding(.horizontal, 12)
				.frame(maxWidth: .infinity, alignment: .leading)
				.background(Th.dangerSoft)
				.overlay(alignment: .leading) { Rectangle().fill(Th.danger).frame(width: 3) }
				.transition(.opacity)
			}
			VStack(spacing: 10) {
				ForEach(app.providers) { provider in ProviderButton(provider: provider) }
			}
			if app.providers.isEmpty {
				Text("No way of signing in is set up yet. Whoever runs this tiny-harness adds Google or GitHub with npm run sign-in.")
					.font(.jost(13.5)).foregroundStyle(Th.ink2)
			}
			Text(app.api.base.host() ?? "").font(.jost(13)).foregroundStyle(Th.ink3).padding(.top, 8)
		}
		.padding(.vertical, 32).padding(.horizontal, 24)
		.opacity(shown ? 1 : 0).offset(y: shown ? 0 : 6)
		.animation(Th.ease(0.2), value: app.signInError)
	}
}

private struct ProviderButton: View {
	@Environment(AppModel.self) private var app
	let provider: ProviderInfo
	@State private var hover = false
	@FocusState private var focused: Bool

	var body: some View {
		let chosen = app.signingInWith == provider.id
		let leaving = app.signingInWith != nil && !chosen
		Button { Task { await app.signIn(with: provider.id) } } label: {
			ZStack(alignment: .leading) {
				Group {
					if chosen { Spinner(size: 10) } else { Image(provider.id).resizable().frame(width: 18, height: 18) }
				}
				.frame(width: 18).padding(.leading, 14)
				Text("Continue with \(provider.title)").font(.jost(14.5, 600)).frame(maxWidth: .infinity)
			}
			.frame(height: 44)
			.foregroundStyle(hover ? Th.black : Th.ink)
			.background(hover ? Th.yellow : Th.surface)
			.edge()
			.contentShape(Rectangle())
		}
		.buttonStyle(.plain)
		// Focus is the page's whole ink ring, two points out, instead of the system's rounded blue one.
		.focusEffectDisabled()
		.focused($focused)
		.padding(4).overlay(Rectangle().strokeBorder(Th.ink, lineWidth: 2).opacity(focused ? 1 : 0)).padding(-4)
		.onHover { hover = $0 && app.signingInWith == nil }
		.opacity(leaving ? 0.4 : 1)
		.disabled(app.signingInWith != nil)
		.animation(Th.ease(0.2), value: app.signingInWith)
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
				Rectangle().fill(Th.ink).frame(width: box.size.width, height: max(8, 1.6 * m)).offset(y: top + 90 * m)
					.rise(shown, delay: 0.24)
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
