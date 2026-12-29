// What runs in the page of a web preview, before any of the page's own code. On the machine it was written for, the page
// can call other servers on localhost. In the person's browser that name is their own computer, so everything that names
// a port of this machine is led through the app's own origin instead: http://localhost:8000/api becomes
// /.tiny/port/8000/api there. The harness answers only for the ports the agent named (webFetch in src/session.ts).
export const PAGE_PATH = "/.tiny/page.js";
// The same address on the app's origin, for a page of any port.
export const portPath = (port: number | string) => `/.tiny/port/${port}`;

export const PAGE_SCRIPT = String.raw`(() => {
	const script = document.currentScript, mine = script.dataset.port, several = "several" in script.dataset;
	// A framework that takes over the whole document must find it as its server sent it.
	script.remove();
	const quoted = location.hostname.replace(/[.\\]/g, "\\$&");
	const address = "(?:(https?|wss?):)?//(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1?\\]|" + quoted + ")(?::(\\d+))?";
	const first = new RegExp("^\\s*" + address + "(?=[/?#]|$)", "i"), every = new RegExp(address + "(?=[/?#\"')\\s,]|$)", "gi");
	const lead = (whole, scheme = "", host, port = "") => {
		const own = (scheme && (/^ws/i.test(scheme) ? location.protocol.replace("http", "ws") : location.protocol)) + "//" + location.host;
		if (host.toLowerCase() === location.hostname) {
			if (port === location.port) return own;
			if (!port) return whole;
		}
		port ||= /s$/i.test(scheme) ? "443" : "80";
		return port === mine ? own : own + "/.tiny/port/" + port;
	};
	// The value itself comes back unless it named this machine.
	const fix = (value, pattern = first) => {
		if (value == null || (typeof value !== "string" && !(value instanceof URL))) return value;
		const text = String(value), next = text.replace(pattern, lead);
		return next === text ? value : next;
	};

	// The browser must send the preview's own cookie, which the app doesn't know of.
	const options = (init) => init && init.credentials === "omit" ? { ...init, credentials: "same-origin" } : init;
	const call = (on, name, change) => {
		if (on && typeof on[name] === "function") on[name] = new Proxy(on[name], { apply: (real, self, args) => Reflect.apply(real, self, change(args, self)) });
	};
	const create = (name, change = ([url, ...rest]) => [fix(url), ...rest]) => {
		if (window[name]) window[name] = new Proxy(window[name], { construct: (real, args, target) => Reflect.construct(real, args.length ? change(args) : args, target) });
	};
	call(window, "fetch", ([input, init, ...rest]) => [fix(input), options(init), ...rest]);
	create("Request", ([input, init, ...rest]) => [fix(input), options(init), ...rest]);
	for (const name of ["WebSocket", "EventSource", "Worker", "SharedWorker"]) create(name);
	call(XMLHttpRequest.prototype, "open", ([method, url, ...rest]) => [method, fix(url), ...rest]);
	call(Navigator.prototype, "sendBeacon", ([url, ...rest]) => [fix(url), ...rest]);
	call(window, "open", ([url, ...rest]) => [fix(url), ...rest]);

	// Pictures, scripts and styles, however they get into the page.
	const attribute = (name, value) => /^(src|href|poster|data|action|formaction)$/i.test(name) ? fix(value) : /^(srcset|style)$/i.test(name) ? fix(value, every) : value;
	call(Element.prototype, "setAttribute", ([name, value, ...rest]) => [name, attribute(String(name), value), ...rest]);
	const property = (type, name, change) => {
		const real = type && Object.getOwnPropertyDescriptor(type.prototype, name);
		if (real && real.set && real.configurable) Object.defineProperty(type.prototype, name, { ...real, set(value) { real.set.call(this, change(value)); } });
	};
	for (const [type, ...names] of [["Image", "src", "srcset"], ["Source", "src", "srcset"], ["Media", "src"], ["Video", "poster"], ["Script", "src"], ["Link", "href"], ["Object", "data"]]) {
		for (const name of names) property(window["HTML" + type + "Element"], name, (value) => attribute(name, value));
	}
	const markup = new RegExp("(\\b(?:src|srcset|poster|data)\\s*=\\s*[\"']?\\s*)(" + address + ")(?=[/?#\"'\\s>])", "gi");
	const page = (value) => typeof value === "string" ? value.replace(markup, (_, before, whole, scheme, host, port) => before + lead(whole, scheme, host, port)) : value;
	property(Element, "innerHTML", page);
	call(Element.prototype, "insertAdjacentHTML", ([where, value]) => [where, page(value)]);
	// Cookies have a name of their own in the browser, which holds their path, as keepCookie and appCookies in
	// webPreview.ts have it. The frame around the app belongs to another site, so the browser only keeps those that ask
	// for exactly that.
	const kept = (name, path) => "__Host-app:" + (path === "/" ? "" : encodeURIComponent(path)) + ":" + name;
	const seen = (cookies) => {
		const at = encodeURIComponent(location.pathname);
		return cookies.flatMap((cookie) => {
			const [, place, name] = /^__Host-app:([^:=]*):([^=]*)$/.exec(cookie.name) || [];
			if (name === undefined || (place && at !== place && !at.startsWith(place.endsWith("%2F") ? place : place + "%2F"))) return [];
			return [{ ...cookie, name, path: decodeURIComponent(place) || "/" }];
		}).sort((a, b) => b.path.length - a.path.length);
	};
	const jar = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
	Object.defineProperty(Document.prototype, "cookie", {
		...jar,
		get() {
			const cookies = jar.get.call(this).split("; ").map((text) => ({ name: text.slice(0, Math.max(text.indexOf("="), 0)), value: text.slice(text.indexOf("=") + 1) }));
			return seen(cookies).map(({ name, value }) => name ? name + "=" + value : value).join("; ");
		},
		set(text) {
			const [pair, ...rules] = String(text).split(";"), cut = pair.indexOf("=");
			let path = "";
			const rest = rules.filter((rule) => {
				const [name, ...value] = rule.split("=");
				if (/^\s*path\s*$/i.test(name)) path = value.join("=").trim();
				return !/^\s*(path|domain|samesite|secure|partitioned)\s*$/i.test(name);
			});
			if (!path.startsWith("/")) path = location.pathname.slice(0, Math.max(1, location.pathname.lastIndexOf("/")));
			jar.set.call(this, [kept(pair.slice(0, Math.max(cut, 0)).trim(), path) + "=" + pair.slice(cut + 1).trim(), ...rest, " Path=/", " Secure", " SameSite=None", " Partitioned"].join(";"));
		},
	});
	if (window.CookieStore) {
		const { getAll, set } = CookieStore.prototype;
		Object.assign(CookieStore.prototype, {
			async getAll(what) {
				const name = what && typeof what === "object" ? what.name : what;
				return seen(await getAll.call(this)).filter((cookie) => name === undefined || cookie.name === String(name));
			},
			async get(what) { return (await this.getAll(what))[0] ?? null; },
			async set(first, value) {
				const { domain, name, path, ...cookie } = first && typeof first === "object" ? first : { name: first, value };
				return set.call(this, { ...cookie, name: kept(name, path || "/"), path: "/", sameSite: "none", partitioned: true });
			},
			async delete(first) { return this.set({ ...(first && typeof first === "object" ? first : { name: first }), value: "", expires: 1 }); },
		});
		cookieStore.addEventListener("change", (event) => {
			if (!event.isTrusted) return;
			event.stopImmediatePropagation();
			const changed = seen(event.changed), deleted = seen(event.deleted);
			if (changed.length || deleted.length) cookieStore.dispatchEvent(new CookieChangeEvent("change", { changed, deleted }));
		});
	}
	const names = ["src", "srcset", "style", "poster", "href"];
	const named = names.flatMap((name) => ["//localhost", "//127.0.0.1", "//0.0.0.0", "//[::1]", "//" + location.hostname + ":"].map((host) => (name === "href" ? "link" : "") + "[" + name + '*="' + host + '"]')).join();
	const visit = (element) => {
		for (const name of names) {
			const value = element.getAttribute(name), next = value && attribute(name, value);
			if (next !== value) element.setAttribute(name, next);
		}
	};
	const styled = (element) => {
		if (element.localName !== "style") return;
		const next = fix(element.textContent, every);
		if (next !== element.textContent) element.textContent = next;
	};
	new MutationObserver((changes) => {
		for (const { type, target, addedNodes } of changes) {
			if (type === "attributes") { if (target.matches(named)) visit(target); continue; }
			styled(target);
			for (const node of addedNodes) {
				if (node.nodeType !== 1) continue;
				styled(node);
				if (node.matches(named)) visit(node);
				if (node.firstElementChild) {
					node.querySelectorAll(named).forEach(visit);
					node.querySelectorAll("style").forEach(styled);
				}
			}
		}
	}).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: names });

	// Links, forms and scripts that go to a page of another port.
	const follow = ({ target }) => {
		const link = target instanceof Element && target.closest("a[href], area[href]");
		if (link && typeof link.href === "string" && fix(link.href) !== link.href) link.href = fix(link.href);
	};
	const send = (form, button) => {
		for (const [element, name] of [[form, "action"], [button, "formaction"]]) {
			const value = element && element.getAttribute(name);
			if (value) element.setAttribute(name, value);
		}
	};
	addEventListener("click", follow, true);
	addEventListener("auxclick", follow, true);
	addEventListener("submit", ({ target, submitter }) => send(target, submitter), true);
	call(HTMLFormElement.prototype, "submit", (args, form) => { send(form); return args; });
	if (window.navigation) navigation.addEventListener("navigate", (event) => {
		const next = fix(event.destination.url);
		if (next === event.destination.url || !event.cancelable || event.formData) return;
		event.preventDefault();
		location.href = next;
	});

	// The origin shows one port's pages at a time. A page that is used again, or gone back to, takes its place back.
	if (!several) return;
	// It only asks for that if another tab has shown another port since. Asked for on every click, it would come between
	// a link and the page the link goes to.
	const shown = (port) => { try { return port ? localStorage.setItem("tiny-port", port) : localStorage.getItem("tiny-port"); } catch {} };
	const again = () => {
		const last = shown();
		if (!last || last === mine) return;
		shown(mine);
		fetch("/.tiny/port/" + mine, { method: "POST" }).catch(() => {});
	};
	shown(mine);
	addEventListener("focus", again);
	addEventListener("pageshow", ({ persisted }) => { if (persisted) again(); });
	try {
		const entry = "tiny-port:" + navigation.currentEntry.key, before = sessionStorage.getItem(entry);
		const [{ type }] = performance.getEntriesByType("navigation");
		if (type === "back_forward" && before && before !== mine) location.replace("/.tiny/port/" + before + location.pathname + location.search + location.hash);
		else sessionStorage.setItem(entry, mine);
	} catch {}
})();
`;
