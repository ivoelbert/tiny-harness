# Live web previews

The agent runs `tiny web start 'COMMAND'` with whatever starts the project in development. tiny starts the server, finds its port, checks the page and shows it. A card appears in the conversation (`harness.preview`, kind `web`), and where there is room the app opens beside it. It is the real page in the person's browser, not a stream of one, so hot reload, WebSockets and logins work. It needs no Mac. A session shows one app at a time, and only its owner can open it.

`tiny web --help` has the commands. **Fit**, **Phone** and **Desktop** under the app set its width.

## Set up

Previews need a domain that is used for nothing else, such as `example-previews.com`. Any cheap one will do, but not a domain that holds a site or sign-in of yours, and not a subdomain of the harness’s own.

1. In the [Cloudflare dashboard](https://dash.cloudflare.com), in the account that runs the harness, choose **Add a domain** (or buy one under **Domain Registration**) and wait until it is **Active**.
2. In that domain, under **DNS**, **Add record**: type `AAAA`, name `*`, address `100::`, proxy status **Proxied**.
3. Set `PREVIEW_DOMAIN` in `wrangler.jsonc` to `example-previews.com`, merge, and wait until that is live. Before it is, a route would show the harness itself on the domain.
4. Under **Workers & Pages**, open `tiny-harness`, then **Settings**, **Domains & Routes**, **Add**, **Route**. Choose the domain and enter `*.example-previews.com/*`.

The deploy token needs nothing new, because the route is made by hand and a deploy leaves it alone. Don't add `routes` to `wrangler.jsonc`: Wrangler would then manage them, and the token would need **Zone, Workers Routes, Edit** for that domain.

While `PREVIEW_DOMAIN` is empty, there are no web previews and the agent isn't told of them. To switch them off, empty it again.

Then check that `https://test.example-previews.com/` says “Not found.”, ask an agent to show a web app, and open it in the browser and in both apps.

## How it works

```
browser ── <name>.example-previews.com ── the harness's Worker ── Session ── bridge ── dev servers
```

- **A hostname of its own.** The app's code runs on the person's device, so it must never run on the harness's address, where it could act as them. Each session's app has one hostname, which it keeps. It is a single label, because the free certificate covers no deeper ones: the session's ID and 55 random bits.
- **The hostname decides first.** The Worker looks at it before any route or file. A name on the preview domain never reaches the harness's pages or API, and no other name reaches an app. That is why `run_worker_first` is on in `wrangler.jsonc`: files in `public/` would otherwise answer on every hostname.
- **A key opens the app.** The harness gives the owner's browser a link that is good for two minutes and for this app alone. It sets the key as an `HttpOnly` cookie. The key is never in an address, the app's server never receives it, and it stops working five minutes after the view was last open. A tab of its own keeps the app open for up to 12 hours, then asks the harness again who is there.
- **Other sites and other sessions' apps are refused.** The browser could send the cookie with their requests too, so each request and WebSocket is checked for where it comes from. Another site may only lead here by a link, as a sign-in does when it comes back. Another session's app may not do that either. In a frame, whoever comes from another site passes a small page first (`webDoor`), which the browser shows only inside the harness or the app itself. So no app can load another one in a hidden frame, not even by way of a third site.
- **Several servers, one origin.** The page often calls an API on another port. A small script that is added to each page (`src/webPage.ts`) leads its calls to `localhost:PORT` through the app's own origin, where all ports share cookies, as on localhost. Only the ports the agent named answer. A call to another one is refused, and the view and `tiny web status` name the port.
- **The bridge** is a small Node program in the workspace. Most dev servers listen on loopback only, where the harness can't reach them. The app sees a browser at `localhost`, because dev servers refuse other names.
- **Its use keeps the workspace awake** for 15 minutes after the person last clicked or typed in it. An open view alone doesn't, and never starts a workspace. A sleep ends the server, and the next message starts it again.
- **What starts again is what the agent started.** The session keeps the command, its folder and the names of the secrets it had, never their values. It takes them only from a command of the agent's, which holds a key for its turn. Anything else in the workspace, such as a server that a page talked into a request, is refused. On the restart the values come from the project as any command of that turn gets them, so a changed secret has its new value. One that is gone is left out, and the view names it. A message that nobody wrote in the session, such as a thread's report, gets no secrets, so a server that had some waits for one that somebody did.
- **Secrets stay out of the log.** tiny masks their values in what the server prints before it is written to the disk, and refuses a command that holds one.

## Cookies

The harness and the app are two sites, so the app in its frame is a third party. Every cookie the app sets, on the server or in the page, gets `Secure; SameSite=None; Partitioned`, which browsers ask for there. `localStorage` needs nothing, and is separate for each place the app is seen in: the frame, and a tab of its own.

All previews share a domain, and a page may set a cookie for the whole domain, which other sessions' apps then receive. So the browser keeps the app's own cookies under another name: `sid` for `/admin` is `__Host-app:%2Fadmin:sid`. Browsers accept a name that starts with `__Host-` only from the hostname it belongs to. The session's Worker and the added script put the app's names back, for the paths they are for, and drop every other cookie. The app and its page see the names, paths and deletions they would on localhost, and `HttpOnly` cookies stay hidden from the page.

A browser that keeps no such cookies can't show the app in the frame. The view notices and offers **Open in a new tab**. In the Mac and iPhone apps, whose view is a page of its own already, the app takes the view's place, without the width buttons. iOS 26.4 does that.

**What is left between apps:** they share the room that a browser gives one domain. Chromium keeps about 10 KB of cookies for all previews together that are seen in the harness, and drops those unused for longest first. An app can fill that, on purpose or with a few large sign-in cookies, and then others lose theirs: the person signs in to that app again, or presses **Reload** if the preview itself was closed. No app can read or set another's cookies this way.

Adding the domain to the [Public Suffix List](https://publicsuffix.org) gives each app room of its own, and is worth doing if people use several apps with a sign-in. It isn't needed for the separation above. It takes weeks to reach browsers and is slow to undo, so do it once the domain is settled.

## Limits

- `location.hostname` isn't `localhost`, so code that chooses its API by that takes the other branch.
- A sign-in at another site that returns to `localhost` can't finish. One that returns to the preview's address can, if that site allows itself in a frame or the app is open in a tab of its own.
- A sign-in that comes back with a form (`response_mode=form_post`) is refused, as is every form from another site.
- An app that signs out with `Clear-Site-Data` alone keeps its cookies. The header would clear every preview's.
- A server's page in a frame of another server's, and calls to another port from inside a web worker, don't work.
- The app gets no camera, microphone or location.
- The Mac and iPhone apps keep the app's cookies and storage only while the preview is open.

`npm run demo` shows servers on your computer: write “tiny web preview 5173” in a session.
