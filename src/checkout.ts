import { WorkerEntrypoint } from "cloudflare:workers";
import { canWork } from "./signin.ts";
import { appsOf, catalogEntry } from "./catalog.ts";
import { connectionRegistry } from "./projects.ts";

export const GIT_HOST = "git.internal";
// gh takes a repository from a remote's fetch address if it reads as host/owner/repo, even on a host it doesn't know.
// The extra segment keeps it from matching, so gh uses the push address, which is on GitHub.
const GIT_ROOT = `http://${GIT_HOST}/github.com`;
// Sessions and project snapshots from before that segment still read from here.
const OLD_GIT_ROOT = `http://${GIT_HOST}`;

// The token of the person's GitHub connection, when it is signed in and not limited to some tools. The repository
// picker and checkout name no project; they do not grant the agent GitHub or use the person's sign-in to the page.
// GitHubEgress names the session's, and gets a token only while that project may use GitHub.
export async function githubToken(env: Env, user: string, project?: string) {
	const source = project ? await env.REGISTRY.getByName(user).githubSource(user, project) : "account";
	if (!source) return;
	const registry = env.REGISTRY.getByName(source === "project" ? connectionRegistry(user, project) : user);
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
		if (response.status === 401) return { error: "Reconnect GitHub in Settings, under Connections." };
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

// Only the project builder clones. Keep a populated tree and all remote branches, no local branch.
export const PREBUILD = `
set -eu
git clone -q -- "${GIT_ROOT}/$1.git" ../.project
cd ../.project
branch=$(git branch --show-current)
git checkout -q --detach
git branch -q -D -- "$branch"
`;

// A protocol v2 advertisement checks current access without fetching refs or objects. If the
// snapshot is unavailable, the same git pull --ff-only will populate an unborn branch later.
export const CHECKOUT = `
set -eu
origin="${GIT_ROOT}/$1.git"
old="${OLD_GIT_ROOT}/$1.git"
if [ "\${3:-}" = account ]; then origin="https://github.com/$1.git"; old=$origin; fi
reads_origin() {
	url=$(git -C "$1" config --local remote.origin.url) && { [ "$url" = "$origin" ] || [ "$url" = "$old" ]; }
}
workspace=$PWD
if [ -d .git ]; then
	reads_origin .
	[ "$(git symbolic-ref -q HEAD)" = "refs/heads/$2" ]
	exit 0
fi
cd ..
if [ -d .project ] && reads_origin .project &&
	git -C .project show-ref --verify --quiet "refs/remotes/origin/$2" &&
	curl -fsS --max-time 3 -H 'Git-Protocol: version=2' -o /dev/null "$origin/info/refs?service=git-upload-pack"; then
	stage=.project
	git -C "$stage" remote set-url origin "$origin"
	git -C "$stage" checkout -q -b "$2" --track "refs/remotes/origin/$2" --
else
	# Never expose an inaccessible cached repository, even outside /workspace.
	rm -rf -- .project
	stage=$(mktemp -d .checkout.XXXXXXXX)
	trap 'rm -rf -- "$stage"' EXIT
	git init -q -b "$2" "$stage"
	git -C "$stage" remote add origin "$origin"
	git -C "$stage" config "branch.$2.remote" origin
	git -C "$stage" config "branch.$2.merge" "refs/heads/$2"
fi
# Push still requires the session's separate GitHub connection.
git -C "$stage" remote set-url --push origin "https://github.com/$1.git"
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
		const known = [GIT_ROOT, OLD_GIT_ROOT].some((root) => request.url === root + path);
		if ((!post && request.method !== "GET") || !known || !await canWork(this.env, setup.user)) {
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
