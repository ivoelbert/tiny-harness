// This bot receives mentions. The independent Slack MCP app in catalog.ts acts as a person.
export const scopes = ["app_mentions:read", "chat:write", "channels:read", "channels:join", "channels:history", "groups:read", "groups:history", "im:history"];
export const callback = "/api/slack/callback";

export function manifest(origin: string) {
	const request_url = `${origin}/slack/events`;
	return {
		display_information: { name: "Tiny", description: "Ask about a project or start work in tiny-harness from a Slack thread." },
		features: {
			bot_user: { display_name: "Tiny", always_online: false },
			app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
		},
		oauth_config: { redirect_urls: [origin + callback], scopes: { bot: scopes } },
		settings: {
			event_subscriptions: { request_url, bot_events: ["app_mention", "message.im", "member_joined_channel", "member_left_channel", "app_uninstalled"] },
			interactivity: { is_enabled: true, request_url },
			org_deploy_enabled: false, socket_mode_enabled: false, token_rotation_enabled: false,
		},
	};
}
