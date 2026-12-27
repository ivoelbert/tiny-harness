# Artifacts

An artifact is a page an agent made that has a link of its own: a report, a prototype, a small tool. Ask for one in any session.

> Make me a page that compares our three plans, and publish it.

A card with a picture of the page appears in the conversation. It opens the page in tiny-harness on the web, the Mac and the iPhone. **Artifacts** in the sidebar shows all of yours and those shared with you, the latest first.

## One link, always the latest

Ask for a change and the agent publishes a new version under the same link. The last 30 versions stay, and you can look at any of them. Other members of a project see the latest, and earlier ones only when the session that made them is shared. A page that is open does not change while you read it: tiny-harness offers the new version instead.

An artifact outlives the session that made it. Later sessions in the same project can read it and add versions. Deleting an artifact deletes every version and ends its links.

## Who can open it

| | Who |
| --- | --- |
| **Private** | Only you. Every artifact starts this way, unless its session is shared. |
| **Shared** | The members of its project. Share the artifact alone, or share its session and its artifacts come along. |
| **Public** | Anyone with the public link, without signing in. |

Only a person can share an artifact or make it public. The agent can't. A public link holds a signature that can't be guessed, and search engines are told not to index it. Turning it off ends the link, and turning it on again makes a new one.

**A public link shows new versions too.** What the agent publishes next is public at once. The switch says so, and so does the answer the agent gets.

An artifact's `/a/` link opens in the browser when you follow it from another app. Inside tiny-harness for Mac and iPhone it opens in the app.

## What a page can do

A page is one HTML file of up to 8 MiB with its scripts, styles, pictures and data in it. It can be fully interactive.

It has **no network and no storage**. It can't load a library from a CDN, call an API, read your sign-in or remember anything after it closes. Links to other sites open in a new tab. This is what makes it safe to open a page that an agent wrote, perhaps after reading something hostile. `tiny artifacts publish` opens the page under the same rules first. It refuses one that needs the network and names what to put in the file. Errors in the page's scripts are reported to the agent.

## For the agent

```sh
tiny artifacts publish report.html --title 'Launch report'
tiny artifacts publish report.html --id ID        # a new version, same link
tiny artifacts publish report.html --shot shot.png
tiny artifacts list
tiny artifacts get ID report.html
```

`--shot` also saves the picture, so the agent can look at what it made. An account holds up to 500 artifacts.

## How it works

- `src/artifacts.ts` holds one Durable Object for each artifact, with the pages and pictures of its versions. The owner's Registry holds the index and decides who can open what (`src/sharing.ts`). Publishing reserves the version in the index, stores the bytes and then makes it the latest, so stored bytes can always be found and deleted.
- `src/page.ts` writes the rules a page runs under. They are sent as headers with a sandbox that takes away the page's origin, and are written in the page too, because the apps load it from memory.
- The page is served by the same site as tiny-harness. The sandbox is what separates the two. A separate domain for public pages would add a second wall.
- `ArtifactsEgress` in `src/egress.ts` is what `tiny artifacts` talks to. A session reaches its own project's artifacts, by the rules it reads other sessions by.
