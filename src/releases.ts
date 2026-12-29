// What GitHub Actions says about a release, posted to Slack as Tiny (.github/slack.mjs). GitHub signs who is asking, so
// there is no secret to store: only the Slack workflow on main of `repository` gets through.
const repository = "ivoelbert/tiny-harness";
const topicTiny = { team: "TCTM9SQDA", channel: "C0D0XMP7WG1" };
const issuer = "https://token.actions.githubusercontent.com";
export type Release = { id: string; text: string; silence?: string };

const decode = (part: string) => Uint8Array.from(atob(part.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
const parse = (part: string) => JSON.parse(new TextDecoder().decode(decode(part)));

async function fromWorkflow(token: string, audience: string) {
	const [head, body, signature] = token.split(".");
	try {
		const { alg, kid } = parse(head), claims = parse(body);
		if (alg !== "RS256" || claims.iss !== issuer || claims.aud !== audience || !(claims.exp > Date.now() / 1000)
			|| claims.workflow_ref !== `${repository}/.github/workflows/slack.yml@refs/heads/main`) return false;
		const response = await fetch(`${issuer}/.well-known/jwks`, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
		const jwk = (await response.json<{ keys: (JsonWebKey & { kid: string })[] }>()).keys.find(key => key.kid === kid);
		if (!jwk) return false;
		const rsa = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
		const key = await crypto.subtle.importKey("jwk", jwk, rsa, false, ["verify"]);
		return await crypto.subtle.verify(rsa, key, decode(signature), new TextEncoder().encode(`${head}.${body}`));
	} catch {
		return false;
	}
}

export async function releaseNews(request: Request, env: Env, origin: string) {
	const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
	if (!await fromWorkflow(token, origin)) return new Response("Not found\n", { status: 404 });
	const { id, text, silence } = await request.json<Release>();
	await env.SLACK.getByName(topicTiny.team).release(topicTiny.channel, { id, text, silence });
	return new Response(null, { status: 204 });
}
