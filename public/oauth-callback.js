// The page an OAuth provider sends the browser back to after a sign-in to an MCP server.
// It passes what the provider put in the address to the Worker, with the owner's key, so the Worker
// has no route that accepts a sign-in from a browser that is not signed in to the harness.

const query = location.search.slice(1);
// The code must not stay in the address bar or the history.
history.replaceState(null, "", location.pathname);

// Shows why the sign-in did not finish, and the way back.
const say = (text) => {
	document.getElementById("message").textContent = text;
	document.getElementById("spinner").hidden = true;
	document.getElementById("back").hidden = false;
	document.querySelector("h1").textContent = "The connection did not finish";
};

const key = localStorage.getItem("key");
if (!query) {
	say("There is no sign-in to finish here.");
} else if (!key) {
	say("This browser is not signed in to tiny-harness. Sign in, then start it again from Connections.");
} else {
	try {
		const response = await fetch("/api/oauth/finish", {
			method: "POST",
			headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
			body: JSON.stringify({ query }),
		});
		const result = await response.json().catch(() => ({}));
		if (response.ok && result.server) {
			sessionStorage.setItem("mcpNotice", `${result.title ?? result.server} is connected.`);
			location.replace("/");
		} else {
			say(result.error ?? "The sign-in could not be finished.");
		}
	} catch {
		say("The sign-in could not be finished, because tiny-harness did not answer. Start it again from Connections.");
	}
}
