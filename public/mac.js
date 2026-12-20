import RFB from "./novnc.js";

const base = `/api/sessions/${encodeURIComponent(location.hash.slice(1))}/mac`;
const screen = document.querySelector("#screen");
const connection = document.querySelector("#connection");
const message = connection.querySelector("span");
const retry = connection.querySelector("button");
let desktop, heartbeat;

function disconnect(text) {
	clearInterval(heartbeat);
	const previous = desktop;
	desktop = null;
	previous?.disconnect();
	message.textContent = text;
	connection.hidden = retry.hidden = false;
}

async function connect() {
	retry.hidden = true;
	message.textContent = "Connecting to the Mac…";
	try {
		const response = await fetch(`${base}/desktop`, { method: "POST" });
		if (!response.ok) return disconnect((await response.json()).error);
		const credentials = await response.json();
		const socket = new URL(`${base}/socket`, location.href);
		socket.protocol = location.protocol === "https:" ? "wss" : "ws";
		const client = desktop = new RFB(screen, socket.href, { credentials });
		client.scaleViewport = true;
		client.addEventListener("connect", () => {
			if (client !== desktop) return;
			connection.hidden = true;
			client.focus();
			heartbeat = setInterval(async () => {
				if (document.hidden) return;
				const result = await fetch(`${base}/heartbeat`, { method: "POST" }).catch(() => null);
				if (client === desktop && !result?.ok) disconnect("Lost connection to the Mac.");
			}, 60_000);
		});
		client.addEventListener("disconnect", () => {
			if (client === desktop) disconnect("The Mac disconnected.");
		});
	} catch {
		disconnect("Couldn’t connect to the Mac.");
	}
}

retry.onclick = connect;
connect();
