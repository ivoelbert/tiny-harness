# Files in a reply

Ask the agent to show its work in the conversation. All three providers can put a picture, clip or download between paragraphs. A folded run of commands stays folded. Only the files the agent links in its reply are attached.

```markdown
Here’s the change at phone width.

![Before](shots/before.png)
![After](shots/after.png)

The keyboard stays below Send through the whole transition.

![Opening the keyboard](demo.mp4)
[Download the timing data](results.csv)
```

Use a separate line for each attachment. Consecutive images appear in pairs. Open a picture to see the original, play a clip in place, or choose Save. Square brackets alone offer a download. An exclamation mark asks for an inline preview. PNG, JPEG, GIF, WebP, MP4, QuickTime and WebM are recognized from their bytes. Playback depends on the device’s codecs. Other formats download as files.

## Charts

`tiny chart signups.json signups.png` draws a chart from JSON and checks it first, so a mistake comes back as a sentence that says what to change. `tiny chart --help` has the format: lines, areas, bars, dots, rankings, stacks and notes.

The result is an ordinary PNG with the data in a text chunk right after its header. It can be saved, copied and forked like any other picture. In a reply it also has **Explore**, which opens the same chart as a page. Hover or use the arrow keys to read values, drag to zoom, and choose a series in the legend to hide it.

`src/chart.ts` checks the data and makes the page, and `public/chart.js` draws both the page and the picture. The page is self-contained and runs in a sandbox without an origin, a network or storage. In [Slack](slack.md#charts) the chart is part of Tiny’s answer.

## Pages

An HTML file linked in a reply is a download. For a page people open, the agent publishes an [artifact](artifacts.md), which has a link of its own.

## Preparing files

Paths start in `/workspace`. Use `%20` for spaces or wrap a path in angle brackets. Choose a regular file with a filename extension. Hidden files and directories, symlinks, parent paths and external URLs are excluded. Put examples inside fenced code blocks. A picture returned for inspection by a command stays with the command.

A reply can attach up to 12 files per message, 32 MiB per file, 64 MiB per turn and 512 MiB of originals per session. Choose only the files intended for the person reading the conversation. Attachments contain the original bytes, including metadata. Check them for private information before linking them.

New workspace images include FFmpeg and ffprobe. For older restored disks the agent can install the Debian `ffmpeg` package. To convert a Playwright recording for broad playback support, run

```sh
ffmpeg -i recording.webm -vf 'pad=ceil(iw/2)*2:ceil(ih/2)*2' \
  -c:v libx264 -pix_fmt yuv420p -c:a aac -movflags +faststart demo.mp4
```

## Storage and replay

The session captures files when it receives a complete assistant message. Streaming drafts, tool output and user messages cannot trigger capture. Each text block keeps its original Markdown plus attachment metadata indexed by line. A missing or oversized file leaves a message in that position.

The session stores originals and optional JPEG previews as bounded SQLite blobs separate from the event log. Its authenticated file endpoint serves immutable copies by ID and supports single byte ranges for video. Reading an attachment never starts a workspace. Changing a file or losing a workspace snapshot leaves the saved copy intact.

A fork copies attachments up to the selected reply. Each copy disappears when its own session is permanently erased. Archiving keeps them through the normal recovery period. Replies sent to Slack show [charts](slack.md#charts) and leave other files in the session.
