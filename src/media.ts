import { chartIn } from "./chart.ts";

// A complete line of assistant Markdown can attach a workspace file. Keep the text intact for
// search, older clients and copying. The line number places the saved copy on newer clients.
export type Reference = { line: number; path: string; label: string; embed: boolean };

export function references(text: string): Reference[] {
	const out: Reference[] = [];
	let fence = "";
	for (const [line, value] of text.split(/\r?\n/).entries()) {
		if (fence) {
			const end = value.trim();
			if (end.startsWith(fence) && /^(`+|~+)$/.test(end)) fence = "";
			continue;
		}
		const start = /^ {0,3}(`{3,}|~{3,})/.exec(value);
		if (start) { fence = start[1]; continue; }
		const match = /^ {0,3}(!?)\[([^\]]{0,300})\]\(\s*(?:<([^<>]{1,1024})>|([^\s<>]{1,1024}))\s*\)\s*$/.exec(value);
		if (!match) continue;
		let path: string;
		try { path = decodeURIComponent(match[3] ?? match[4]); } catch { continue; }
		path = path.replace(/^(?:\/workspace\/|\.\/)/, "");
		const parts = path.split("/");
		const name = parts.at(-1)!;
		if (/[\\:?#\x00-\x1f\x7f]/.test(path) || parts.some(p => !p || p.startsWith(".")) || !name.includes(".")) continue;
		out.push({ line, path, label: match[2].trim() || name, embed: !!match[1] });
		if (out.length === 12) break;
	}
	return out;
}

const MiB = 1 << 20;
const chunkSize = MiB / 2;
export const turnBytes = 64 * MiB;
const maxFile = 32 * MiB;

// Read relative to an open workspace directory. Reject symlinks at every level, devices,
// pipes and hidden paths. stdout is a fixed header, an optional JPEG preview and the original.
// Older snapshots may have no FFmpeg yet. Originals work there too.
export const READ_FILE = String.raw`
import os, stat, subprocess, sys, struct, json
parts = sys.argv[1].split('/')
if any(not p or p.startswith('.') for p in parts): sys.exit(1)
base = os.open('/workspace', os.O_DIRECTORY | os.O_NOFOLLOW)
for p in parts[:-1]:
    base = os.open(p, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=base)
fd = os.open(parts[-1], os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=base)
info = os.fstat(fd)
if not stat.S_ISREG(info.st_mode): sys.exit(1)
if info.st_size > int(sys.argv[2]): sys.exit(2)
data = os.fdopen(fd, 'rb').read(info.st_size)
if len(data) != info.st_size: sys.exit(1)
width = height = seconds = 0
poster = b''
fmt = {'png':'png_pipe','jpg':'jpeg_pipe','jpeg':'jpeg_pipe','gif':'gif','webp':'webp_pipe','mp4':'mov','mov':'mov','webm':'matroska'}.get(parts[-1].split('.')[-1].lower())
if fmt and sys.argv[3] == 'embed':
    try:
        # A seekable input also works for recordings with the index at the end.
        import tempfile
        with tempfile.TemporaryFile() as f:
            f.write(data)
            f.seek(0)
            args = ['-v','error','-protocol_whitelist','file','-f',fmt,'-i','/proc/self/fd/'+str(f.fileno())]
            def run(tool, options):
                return subprocess.run([tool]+args+options, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, pass_fds=(f.fileno(),), timeout=6, check=True).stdout
            meta = json.loads(run('ffprobe', ['-select_streams','v:0','-show_entries','stream=width,height:format=duration','-of','json']))
            video = meta['streams'][0]
            width, height = video['width'], video['height']
            seconds = round(float(meta.get('format',{}).get('duration',0)))
            if 0 < width*height <= 48000000 and (fmt in ('mov','matroska') or len(data)>512000):
                poster = run('ffmpeg',['-frames:v','1','-vf',"scale='min(1280,iw)':'min(960,ih)':force_original_aspect_ratio=decrease",'-q:v','4','-f','image2pipe','-vcodec','mjpeg','-'])
                if len(poster)>512000: poster=b''
    except Exception: pass
sys.stdout.buffer.write(struct.pack('>IIIII',len(data),len(poster),width,height,seconds)+poster+data)
`;

function format(bytes: Uint8Array) {
	const head = String.fromCharCode(...bytes.subarray(0, 16));
	if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
	if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
	if (/^GIF8[79]a/.test(head)) return "image/gif";
	if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
	if (head.slice(4, 8) === "ftyp") {
		if (/^(avif|avis|heic|mif1)/.test(head.slice(8))) return;
		return head.slice(8, 12) === "qt  " ? "video/quicktime" : "video/mp4";
	}
	if (head.startsWith("\x1a\x45\xdf\xa3")) return "video/webm";
}

type FileInfo = { id: string; name: string; mime: string; size: number; preview: boolean; width: number; height: number; duration: number; chart?: true };
type Part = { id: string; part: number; data: ArrayBuffer };
type Row = { seq: number; id: string; info: string };
type Saved = { files: FileInfo[]; json: string };

export class Media {
	private sql: SqlStorage;
	constructor(sql: SqlStorage) {
		this.sql = sql;
		sql.exec("CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, seq INTEGER, info TEXT NOT NULL)");
		sql.exec("CREATE TABLE IF NOT EXISTS file_parts (id TEXT, part INTEGER, data BLOB NOT NULL, PRIMARY KEY(id,part))");
		// A restart may have interrupted a capture before its event committed.
		sql.exec("DELETE FROM file_parts WHERE id IN (SELECT id FROM files WHERE seq IS NULL)");
		sql.exec("DELETE FROM files WHERE seq IS NULL");
	}

	private async save(container: Container, ref: Reference, limit: number): Promise<FileInfo | string> {
		const id = crypto.randomUUID(), limited = new AbortController(), timer = setTimeout(() => limited.abort(), 20_000);
		let saved = false;
		try {
			const proc = await container.exec(["/usr/bin/python3", "-I", "-c", READ_FILE, ref.path, String(limit), ref.embed ? "embed" : "file"],
				{ stderr: "ignore", signal: limited.signal });
			this.sql.exec("INSERT INTO files VALUES (?, NULL, '{}')", id);
			// Bound memory independently of video size and the producer's chunk boundaries.
			let buf = new Uint8Array(20), used = 0, part = -2, remaining = 0;
			let file: FileInfo | undefined;
			for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
				for (let at = 0; at < chunk.length;) {
					if (!buf.length) throw Error("Excess data");
					const count = Math.min(chunk.length - at, buf.length - used);
					buf.set(chunk.subarray(at, at + count), used);
					at += count;
					used += count;
					if (used !== buf.length) continue;
					if (part === -2) {
						const view = new DataView(buf.buffer);
						const size = view.getUint32(0), preview = view.getUint32(4);
						if (size > limit || preview > 512000) throw Error("Invalid size");
						file = { id, name: ref.path.split("/").at(-1)!, mime: "application/octet-stream", size,
							preview: !!preview, width: view.getUint32(8), height: view.getUint32(12), duration: view.getUint32(16) };
						remaining = size;
						part = preview ? -1 : 0;
						buf = new Uint8Array(preview || Math.min(chunkSize, remaining));
					} else {
						if (part === -1 && format(buf) !== "image/jpeg") throw Error("Invalid poster");
						if (part === 0 && ref.embed) file!.mime = format(buf) ?? file!.mime;
						if (part === 0 && file!.mime === "image/png" && chartIn(buf)) file!.chart = true;
						this.writePart({ id, part, data: buf.buffer });
						if (part >= 0) remaining -= used;
						part++;
						buf = new Uint8Array(Math.min(chunkSize, remaining));
					}
					used = 0;
				}
			}
			const status = await proc.exitCode;
			if (status === 2) return limit === maxFile ? "File exceeds 32 MiB" : "Attachment storage limit reached";
			if (status || !file || remaining || part < 0) return "File unavailable";
			saved = true;
			return file;
		} catch {
			return "Couldn’t save file";
		} finally {
			clearTimeout(timer);
			if (!saved) this.discard([{ id }]);
		}
	}

	async capture(container: Container, json: string, budget: number): Promise<Saved> {
		const event = JSON.parse(json);
		const files: FileInfo[] = [];
		if (event.type !== "assistant" || !Array.isArray(event.message?.content)) return { files, json };
		let changed = false, attempts = 0;
		for (const block of event.message.content) {
			if (block?.type !== "text" || typeof block.text !== "string") continue;
			if ("attachments" in block) { delete block.attachments; changed = true; }
			const refs = references(block.text);
			if (!refs.length) continue;
			changed = true;
			if (!attempts) {
				const { total } = this.sql.exec<{ total: number }>("SELECT coalesce(sum(json_extract(info,'$.size')),0) AS total FROM files").one();
				budget = Math.min(budget, 512 * MiB - total);
			}
			block.attachments = [];
			for (const ref of refs) {
				if (attempts++ >= 12) break;
				const result = budget > 0 ? await this.save(container, ref, Math.min(budget, maxFile)) : "Attachment storage limit reached";
				const entry = { line: ref.line, label: ref.label };
				if (typeof result === "string") block.attachments.push({ ...entry, error: result });
				else {
					budget -= result.size;
					files.push(result);
					block.attachments.push({ ...entry, ...result });
				}
			}
		}
		const updated = changed ? JSON.stringify(event) : json;
		if (updated.length <= 1_000_000) return { files, json: updated };
		this.discard(files);
		return { files: [], json };
	}

	discard(files: { id: string }[]) {
		for (const { id } of files) {
			this.sql.exec("DELETE FROM file_parts WHERE id = ?", id);
			this.sql.exec("DELETE FROM files WHERE id = ?", id);
		}
	}

	commit(files: FileInfo[], seq: number) {
		for (const file of files) this.sql.exec("UPDATE files SET seq = ?, info = ? WHERE id = ?", seq, JSON.stringify(file), file.id);
	}

	writePart({ id, part, data }: Part) {
		this.sql.exec("INSERT INTO file_parts VALUES (?, ?, ?)", id, part, data);
	}

	importFile({ id, seq, info }: Row) {
		this.sql.exec("INSERT INTO files VALUES (?, ?, ?)", id, seq, info);
	}

	async copy(through: number, target: { importFile(row: Row): Promise<void>; importPart(part: Part): Promise<void> }) {
		for (const row of this.sql.exec<Row>("SELECT * FROM files WHERE seq <= ?", through).toArray()) {
			for (const part of this.sql.exec<Part>("SELECT * FROM file_parts WHERE id = ?", row.id)) await target.importPart(part);
			await target.importFile(row);
		}
	}

	chart(id: string) {
		const [row] = this.sql.exec<Row>("SELECT * FROM files WHERE id = ? AND seq IS NOT NULL", id).toArray();
		return row && (JSON.parse(row.info) as FileInfo).chart ? chartIn(new Uint8Array(this.part(id, 0))) : undefined;
	}

	response(id: string, range: string | null, preview: boolean, download: boolean) {
		const [row] = this.sql.exec<Row>("SELECT * FROM files WHERE id = ? AND seq IS NOT NULL", id).toArray();
		if (!row) return new Response(null, { status: 404 });
		const file: FileInfo = JSON.parse(row.info);
		const headers = new Headers({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin" });
		if (preview && file.preview) {
			headers.set("Content-Type", "image/jpeg");
			return new Response(this.part(id, -1), { headers });
		}
		const { size, mime, name } = file;
		headers.set("Content-Type", mime);
		headers.set("Accept-Ranges", "bytes");
		if (download || mime === "application/octet-stream") headers.set("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16)));
		let start = 0, end = size - 1;
		if (range) {
			const match = /^bytes=(\d*)-(\d*)$/.exec(range);
			if (match?.[1]) {
				start = Number(match[1]);
				if (match[2]) end = Math.min(end, Number(match[2]));
			} else if (match?.[2]) start = Math.max(0, size - Number(match[2]));
			else start = size;
			if (start > end) return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
			headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
		}
		// workerd can pull the first chunk during ReadableStream construction. Keep
		// the range fixed so the response length always includes that first chunk.
		const length = end - start + 1;
		headers.set("Content-Length", String(length));
		let cursor = start;
		const read = (part: number) => this.part(id, part);
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (cursor > end) return controller.close();
				const part = Math.floor(cursor / chunkSize), offset = cursor % chunkSize;
				const data = new Uint8Array(read(part)).subarray(offset, offset + end - cursor + 1);
				controller.enqueue(data);
				cursor += data.length;
			},
		});
		// Workers derives Content-Length from the stream, ignoring a hand-written header.
		const body = typeof FixedLengthStream === "undefined" ? stream : stream.pipeThrough(new FixedLengthStream(length));
		return new Response(body, { status: range ? 206 : 200, headers });
	}

	private part(id: string, part: number) {
		return this.sql.exec<{ data: ArrayBuffer }>("SELECT data FROM file_parts WHERE id = ? AND part = ?", id, part).one().data;
	}
}
