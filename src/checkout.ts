import { WorkerEntrypoint } from "cloudflare:workers";
import { appsOf, catalogEntry } from "./catalog.ts";

export const GIT_HOST = "git.internal";

// The token of a registry's built-in GitHub connection, when it is signed in and not limited to some tools.
// The repository picker and checkout use the account's; they do not grant the agent GitHub or use the
// person's sign-in to the page. GitHubEgress uses the session's, only when the session may use GitHub.
export async function githubToken(env: Env, registryName: string) {
	const registry = env.REGISTRY.getByName(registryName);
	const server = await registry.mcpOpen("github");
	if (server?.signedIn && server.url === catalogEntry("github")?.url && server.tools === null) {
		return registry.oauthToken("github", appsOf(env));
	}
}

type Repository = { full_name: string; default_branch: string; private: boolean };

export async function repositories(env: Env, user: string, page: number, search: string) {
	const headers = new Headers({ "user-agent": "tiny-harness", accept: "application/vnd.github+json" });
	const url = new URL(search ? "https://api.github.com/search/repositories" : "https://api.github.com/user/repos");
	url.searchParams.set("per_page", "100");
	url.searchParams.set("page", String(page));
	if (search) {
		url.searchParams.set("q", `${search} in:name is:public`);
	} else {
		const token = await githubToken(env, user);
		if (!token) return { error: "Connect GitHub to browse your repositories." };
		headers.set("authorization", `Bearer ${token}`);
		url.searchParams.set("sort", "pushed");
	}
	try {
		const response = await fetch(url, { headers, redirect: "manual", cache: "no-store" });
		if (response.status === 401) return { error: "Reconnect GitHub in account connections." };
		if (!response.ok) return { error: "GitHub couldn’t list repositories. Try again shortly." };
		const rows = search ? (await response.json<{ items: Repository[] }>()).items : await response.json<Repository[]>();
		return {
			repos: rows.map((row) => ({ repo: row.full_name, branch: row.default_branch, private: row.private })),
			more: response.headers.get("link")?.includes('rel="next"') ?? false,
		};
	} catch {
		return { error: "Couldn’t reach GitHub. Try again." };
	}
}

// Only the initial Git commands use the gateway. The saved origin is the ordinary GitHub URL.
const GIT = `
set -eu
origin="https://github.com/$1.git"
export GIT_TERMINAL_PROMPT=0
github() { git -c url.http://${GIT_HOST}/.insteadOf=https://github.com/ "$@"; }
`;

// The builder has no session. Leave the clone outside /workspace until a session has successfully
// fetched with its own grant, even if it restarts halfway through that first fetch.
export const PREBUILD = `${GIT}
github clone -q -- "$origin" ../.project
cd ../.project
# Keep the populated tree without leaving a stale local branch in sessions that pick another one.
branch=$(git branch --show-current)
git checkout -q --detach
git branch -q -D -- "$branch"
`;

// Run in /workspace with $1 owner/repo and $2 branch. Publish the finished tree in one rename, never
// over a nonempty workspace. If the reply was lost after the rename, a retry keeps that checkout.
export const CHECKOUT = `${GIT}
workspace=$PWD
if [ -d .git ]; then
	[ "$(git config --local remote.origin.url)" = "$origin" ]
	[ "$(git symbolic-ref -q HEAD)" = "refs/heads/$2" ]
	exec git rev-parse --verify -q HEAD >/dev/null
fi
cd ..
if [ -d .project ]; then
	stage=.project
	[ "$(git -C "$stage" config --local remote.origin.url)" = "$origin" ]
	github -C "$stage" fetch -q --force --prune --prune-tags origin
	git -C "$stage" checkout -q -B "$2" --track "refs/remotes/origin/$2" --
else
	stage=$(mktemp -d .checkout.XXXXXXXX)
	trap 'rm -rf -- "$stage"' EXIT
	github clone -q --branch "$2" -- "$origin" "$stage"
fi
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
			if (setup.github === true) {
				const token = await githubToken(this.env, setup.user);
				if (token) headers.set("authorization", `Basic ${btoa(`x-access-token:${token}`)}`);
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
