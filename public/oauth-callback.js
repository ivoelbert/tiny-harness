// The page an OAuth provider sends the browser back to after a sign-in to an MCP server.
// It passes what the provider put in the address to the Worker, with the browser's sign-in cookie, so the Worker
// has no route that accepts a sign-in from a browser that is not signed in to the harness. A sign-in the Mac app
// started goes on to the app, which passes it to the Worker with its own sign-in.

const query = location.search.slice(1);
// The code must not stay in the address bar or the history.
history.replaceState(null, "", location.pathname);

// Shows why the sign-in did not finish, and the way back.
const say = (text) => {
	document.getElementById("message").textContent = text;
	document.getElementById("spinner").hidden = true;
	document.getElementById("back").hidden = false;
	document.querySelector("h1").textContent = "the connection did not finish";
};

// A sign-in the Mac app started, as its state says (APP_STATE in src/oauth.ts). This browser sheet is not signed in to
// tiny-harness, so the app takes the provider's answer and finishes the sign-in with its own.
const fromApp = /^[a-z][a-z0-9-]{0,31}\.app\.[A-Za-z0-9_-]{43}$/.test(new URLSearchParams(query).get("state") ?? "");

if (!query) {
	say("There is no sign-in to finish here.");
} else if (fromApp) {
	document.getElementById("message").textContent = "Handing the sign-in to the tiny-harness app…";
	location.replace(`tinyharness://oauth?${query}`);
} else {
	try {
		const scope = sessionStorage.getItem("mcpScope");
		const response = await fetch("/api/oauth/finish" + (scope ? `?project=${encodeURIComponent(scope)}` : ""), {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ query }),
		});
		const result = await response.json().catch(() => ({}));
		if (response.status === 401) {
			say("This browser is not signed in to tiny-harness. Sign in, then start it again from Connections.");
		} else if (response.ok && result.server) {
			const card = JSON.parse(sessionStorage.getItem("mcpCard") ?? "null");
			sessionStorage.removeItem("mcpCard");
			if (card?.name === result.server) {
				const answer = await fetch(`/api/sessions/${encodeURIComponent(card.id)}/connection`, {
					method: "POST", headers: { "content-type": "application/json" },
					body: JSON.stringify({ request: card.request, action: "use" }),
				});
				sessionStorage.removeItem("mcpScope");
				if (!answer.ok) sessionStorage.setItem("connectionError", "Connected. Return to the card to check session access.");
			} else sessionStorage.setItem("mcpNotice", `${result.title ?? result.server} is connected.`);
			const path = sessionStorage.getItem("mcpReturn") ?? "";
			sessionStorage.removeItem("mcpReturn");
			location.replace(/^\/([sp]\/[\w-]+|a\/[\w-]+|projects(\/[\w-]+)?|schedules|artifacts)$/.test(path) ? path : "/");
		} else {
			say(result.error ?? "The sign-in could not be finished.");
		}
	} catch {
		say("The sign-in could not be finished, because tiny-harness did not answer. Start it again from Connections.");
	}
}
