import { WorkerEntrypoint } from "cloudflare:workers";
import { appsOf, catalogEntry } from "./catalog.ts";

export const GIT_HOST = "git.internal";

// Run in /workspace with $1 owner/repo and $2 branch. Publish the finished tree in one rename, never
// over a nonempty workspace. If the reply was lost after the rename, a retry keeps that checkout.
// Only this clone uses the gateway; origin, including in the reflog, is the ordinary GitHub URL.
export const CHECKOUT = `
set -eu
origin="https://github.com/$1.git"
workspace=$PWD
if [ -d .git ]; then
	[ "$(git config --local remote.origin.url)" = "$origin" ]
	[ "$(git symbolic-ref -q HEAD)" = "refs/heads/$2" ]
	exec git rev-parse --verify -q HEAD >/dev/null
fi
cd ..
stage=$(mktemp -d .checkout.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
GIT_TERMINAL_PROMPT=0 git -c url.http://${GIT_HOST}/.insteadOf=https://github.com/ clone -q --branch "$2" -- "$origin" "$stage"
# --branch also accepts a tag. Require a real branch with a commit, not a detached or unborn HEAD.
[ "$(git -C "$stage" symbolic-ref -q HEAD)" = "refs/heads/$2" ]
git -C "$stage" rev-parse --verify -q HEAD >/dev/null
mv -T -- "$stage" "$workspace"
`;

// A session grants this handler one repository, not a general GitHub connection. Only Git's two
// smart HTTP reads are available. In particular, git-receive-pack (push) has no route here.
export class GitEgress extends WorkerEntrypoint<Env, { user: string; repo: string; github: boolean }> {
	async fetch(request: Request): Promise<Response> {
		const setup = this.ctx.props;
		if (!setup?.user || !setup.repo) return new Response(null, { status: 403 });
		const requestType = "application/x-git-upload-pack-request";
		const post = request.method === "POST" && request.headers.get("content-type") === requestType;
		const path = `/${setup.repo}.git/` + (post ? "git-upload-pack" : "info/refs?service=git-upload-pack");
		if ((!post && request.method !== "GET") || request.url !== `http://${GIT_HOST}${path}`) {
			return new Response(null, { status: 403 });
		}

		try {
			const headers = new Headers({ "user-agent": "git/tiny-harness" });
			if (post) {
				headers.set("content-type", requestType);
				// Git compresses large lists of wanted objects.
				if (request.headers.get("content-encoding") === "gzip") headers.set("content-encoding", "gzip");
			}
			if (request.headers.get("git-protocol") === "version=2") headers.set("git-protocol", "version=2");
			// A public clone also works with GitHub switched off, or without a connection. Never use a
			// custom server's headers, a different OAuth provider, or the person's sign-in to the page.
			if (setup.github === true) {
				const registry = this.env.REGISTRY.getByName(setup.user);
				const server = await registry.mcpOpen("github");
				if (server?.signedIn && server.url === catalogEntry("github")?.url && server.tools === null) {
					const token = await registry.oauthToken("github", appsOf(this.env));
					if (token) headers.set("authorization", `Basic ${btoa(`x-access-token:${token}`)}`);
				}
			}

			const response = await fetch(`https://github.com${path}`, { method: request.method, headers, body: post ? request.body : null, redirect: "manual", cache: "no-store" });
			// Stream the pack, but never pass through upstream headers, redirects or error text.
			const type = post ? "application/x-git-upload-pack-result" : "application/x-git-upload-pack-advertisement";
			if (response.status !== 200 || response.headers.get("content-type") !== type) {
				await response.body?.cancel();
				return new Response(null, { status: [401, 403, 404].includes(response.status) ? 403 : 502 });
			}
			return new Response(response.body, { headers: { "content-type": type, "cache-control": "no-store" } });
		} catch {
			return new Response(null, { status: 502 });
		}
	}
}
