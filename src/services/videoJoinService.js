// Joins the person's generated clips into one MP4 (RADKO 14.12.2026: „FFmpeg
// конкатенация в Cloud Run … един цял готов видеоклип директно в чата“).
// The clips come from the page, which holds them: the server does not keep
// generated videos yet. ffmpeg's concat demuxer copies the streams without
// re-encoding; clips that differ (one with sound, one without, another
// size) cannot be copied, so only then they are made alike (H.264 + AAC) and
// the answer says so.
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

export const MIN_JOIN_CLIPS = 2;
export const MAX_JOIN_CLIPS = 10;
export const MAX_JOIN_CLIP_BYTES = 40 * 1024 * 1024;
export const MAX_JOIN_TOTAL_BYTES = 120 * 1024 * 1024;

export class VideoJoinError extends Error {
  constructor(message, status = 400, code = "VIDEO_JOIN_INVALID") {
    super(message);
    this.name = "VideoJoinError";
    this.status = status;
    this.code = code;
  }
}

// An MP4 file starts with a box whose type, at bytes 4–8, is „ftyp“.
const isMp4 = (bytes) => bytes.length > 12 && bytes.subarray(4, 8).toString("latin1") === "ftyp";

// The clips of one request body: X-Video-Lengths names each clip's length in
// bytes, in order, and the body is the clips one after another.
export function splitClips(body, lengthsHeader) {
  // Array.isArray first: a body read as an array (a tampered request) never
  // reaches the length check below (CodeQL: type confusion).
  if (Array.isArray(body) || !Buffer.isBuffer(body)) {
    throw new VideoJoinError("Видеата не пристигнаха цели. Опитай пак.");
  }
  const buffer = body;
  // Express gives a repeated header as an array: only one plain text value is read.
  if (typeof lengthsHeader !== "string") {
    throw new VideoJoinError(`Слепват се от ${MIN_JOIN_CLIPS} до ${MAX_JOIN_CLIPS} видеа.`);
  }
  const header = lengthsHeader;
  const parts = header.split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length < MIN_JOIN_CLIPS || parts.length > MAX_JOIN_CLIPS) {
    throw new VideoJoinError(`Слепват се от ${MIN_JOIN_CLIPS} до ${MAX_JOIN_CLIPS} видеа.`);
  }
  const lengths = parts.map(Number);
  if (!lengths.every((length) => Number.isSafeInteger(length) && length > 0 && length <= MAX_JOIN_CLIP_BYTES)) {
    throw new VideoJoinError("Едно от видеата е празно или твърде голямо.");
  }
  if (lengths.reduce((sum, length) => sum + length, 0) !== buffer.length) {
    throw new VideoJoinError("Видеата не пристигнаха цели. Опитай пак.");
  }
  const clips = [];
  let at = 0;
  for (const length of lengths) {
    const clip = buffer.subarray(at, at + length);
    if (!isMp4(clip)) throw new VideoJoinError("Слепват се само MP4 видеа.");
    clips.push(clip);
    at += length;
  }
  return clips;
}

const run = promisify(execFile);

export function createVideoJoinService({ exec = run, makeDir = () => mkdtemp(join(tmpdir(), "novarium-join-")) } = {}) {
  async function probe(file) {
    const { stdout } = await exec(
      "ffprobe",
      ["-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,time_base,sample_rate,channels", "-of", "json", file],
      { timeout: 20000 },
    );
    return JSON.parse(stdout || "{}");
  }

  async function joinClips(clips) {
    if (!Array.isArray(clips) || clips.length < MIN_JOIN_CLIPS || clips.length > MAX_JOIN_CLIPS) {
      throw new VideoJoinError(`Слепват се от ${MIN_JOIN_CLIPS} до ${MAX_JOIN_CLIPS} видеа.`);
    }
    const dir = await makeDir();
    try {
      const files = clips.map((_, index) => joinPath(dir, `clip-${index}.mp4`));
      await Promise.all(clips.map((clip, index) => writeFile(files[index], clip)));
      const list = joinPath(dir, "list.txt");
      // Our own file names only, so nothing in the list needs quoting.
      await writeFile(list, files.map((file) => `file '${file}'`).join("\n"));
      const out = joinPath(dir, "joined.mp4");
      // ffmpeg copies clips that differ without an error but makes a broken
      // file, so the clips are compared first.
      const infos = await Promise.all(files.map((file) => probe(file)));
      const reencoded = new Set(infos.map(streamShape)).size !== 1;
      if (reencoded) {
        await reencode(files, out, infos);
      } else {
        await exec(
          "ffmpeg",
          ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", out],
          { timeout: 60000 },
        );
      }
      const video = await readFile(out);
      if (!video.length) throw new VideoJoinError("Видеата не се слепиха. Опитай пак.", 503, "VIDEO_JOIN_FAILED");
      const info = await probe(out).catch(() => ({}));
      const durationSeconds = Number(info?.format?.duration) || 0;
      return { video, mimeType: "video/mp4", clips: clips.length, durationSeconds, reencoded };
    } catch (error) {
      if (error instanceof VideoJoinError) throw error;
      throw new VideoJoinError("Видеата не се слепиха. Опитай пак.", 503, "VIDEO_JOIN_FAILED");
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // Clips that cannot be copied: the size of the first, sound from each clip
  // or silence where a clip has none, then H.264 + AAC.
  async function reencode(files, out, infos) {
    const hasAudio = infos.map((info) => (info?.streams || []).some((stream) => stream.codec_type === "audio"));
    const args = ["-y", "-v", "error"];
    for (const file of files) args.push("-i", file);
    const first = (infos[0]?.streams || []).find((stream) => stream.codec_type === "video") || {};
    const width = even(first.width, 720);
    const height = even(first.height, 1280);
    const filters = [];
    const pairs = [];
    files.forEach((_, index) => {
      const duration = Number(infos[index]?.format?.duration) || 8;
      filters.push(
        `[${index}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
          `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p[v${index}]`,
      );
      filters.push(
        hasAudio[index]
          ? `[${index}:a]aresample=48000,aformat=channel_layouts=stereo[a${index}]`
          : `anullsrc=r=48000:cl=stereo,atrim=duration=${duration.toFixed(3)}[a${index}]`,
      );
      pairs.push(`[v${index}][a${index}]`);
    });
    filters.push(`${pairs.join("")}concat=n=${files.length}:v=1:a=1[vout][aout]`);
    args.push(
      "-filter_complex", filters.join(";"),
      "-map", "[vout]", "-map", "[aout]",
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
      "-c:a", "aac", "-b:a", "160k",
      "-movflags", "+faststart", out,
    );
    await exec("ffmpeg", args, { timeout: 180000 });
  }

  return { join: joinClips };
}

// What has to be the same in every clip for a copy without re-encoding.
export function streamShape(info) {
  const streams = Array.isArray(info?.streams) ? info.streams : [];
  return JSON.stringify(
    streams
      .filter((stream) => stream.codec_type === "video" || stream.codec_type === "audio")
      .map((stream) =>
        stream.codec_type === "video"
          ? ["v", stream.codec_name, stream.width, stream.height, stream.pix_fmt, stream.r_frame_rate, stream.time_base]
          : ["a", stream.codec_name, stream.sample_rate, stream.channels, stream.time_base],
      ),
  );
}

const even = (value, fallback) => {
  const number = Number(value);
  return Number.isInteger(number) && number >= 16 && number <= 4096 ? number - (number % 2) : fallback;
};

function joinPath(dir, name) {
  return join(dir, name);
}

let defaultService;
export function getVideoJoinService() {
  return (defaultService ||= createVideoJoinService());
}
