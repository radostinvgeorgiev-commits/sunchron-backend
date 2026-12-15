import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "express";
import request from "supertest";

import { createVideoJoinRouter } from "../src/routes/videoJoinRouter.js";
import {
  createVideoJoinService,
  splitClips,
  streamShape,
  VideoJoinError,
} from "../src/services/videoJoinService.js";

// RADKO 14.12.2026: „автоматично снаждане на генерирани видеоклипове (FFmpeg
// конкатенация в Cloud Run) … един цял готов видеоклип директно в чата“.

const mp4 = (size, fill = 1) => {
  const bytes = Buffer.alloc(size, fill);
  bytes.write("ftyp", 4, "latin1");
  return bytes;
};

test("the body is split into the clips its lengths name, MP4 only, 2 to 10", () => {
  const a = mp4(20, 1);
  const b = mp4(30, 2);
  const clips = splitClips(Buffer.concat([a, b]), "20, 30");
  assert.deepEqual(clips.map((clip) => clip.length), [20, 30]);
  assert.equal(clips[1][10], 2);
  const refused = [
    [Buffer.concat([a]), "20"],
    [Buffer.concat([a, b]), "20,31"],
    [Buffer.concat([a, b]), "20,abc"],
    [Buffer.concat([a, Buffer.alloc(30)]), "20,30"],
    [Buffer.alloc(0), ""],
    [Buffer.concat([a, b]), ["20", "30"]],
    [Buffer.concat(Array.from({ length: 11 }, () => a)), Array.from({ length: 11 }, () => "20").join(",")],
  ];
  for (const [body, lengths] of refused) {
    assert.throws(() => splitClips(body, lengths), VideoJoinError, String(lengths));
  }
});

test("clips that match are copied without re-encoding; clips that differ are made alike", async () => {
  const shape = (pix) => ({
    streams: [
      { codec_type: "video", codec_name: "h264", width: 720, height: 1280, pix_fmt: pix, r_frame_rate: "24/1" },
      { codec_type: "audio", codec_name: "aac", sample_rate: "48000", channels: 2 },
    ],
    format: { duration: "8.0" },
  });
  assert.equal(streamShape(shape("yuv420p")), streamShape(shape("yuv420p")));
  assert.notEqual(streamShape(shape("yuv420p")), streamShape(shape("yuv444p")));
  // Same codec, size and fps but another time base: concat needs the same one.
  const timed = (base) => ({ streams: [{ codec_type: "video", codec_name: "h264", width: 720, height: 1280, pix_fmt: "yuv420p", r_frame_rate: "24/1", time_base: base }] });
  assert.equal(streamShape(timed("1/12288")), streamShape(timed("1/12288")));
  assert.notEqual(streamShape(timed("1/12288")), streamShape(timed("1/90000")));

  for (const [pixes, copied] of [[["yuv420p", "yuv420p"], true], [["yuv420p", "yuv444p"], false]]) {
    const calls = [];
    const service = createVideoJoinService({
      exec: async (command, args) => {
        calls.push([command, args]);
        if (command === "ffprobe") {
          const file = args.at(-1);
          const index = /clip-(\d+)/u.exec(file)?.[1];
          return { stdout: JSON.stringify(index === undefined ? { format: { duration: "16" } } : shape(pixes[Number(index)])) };
        }
        const { writeFile } = await import("node:fs/promises");
        await writeFile(args.at(-1), Buffer.from("joined"));
        return { stdout: "" };
      },
    });
    const result = await service.join([mp4(20), mp4(20)]);
    assert.equal(result.video.toString(), "joined");
    assert.equal(result.reencoded, !copied);
    assert.equal(result.durationSeconds, 16);
    const ffmpeg = calls.find(([command]) => command === "ffmpeg")[1];
    assert.equal(ffmpeg.includes("copy") && ffmpeg.includes("concat"), copied);
    assert.equal(ffmpeg.includes("libx264"), !copied);
  }
});

test("POST /api/videos/join answers with the one MP4, and refuses a broken body", async () => {
  const seen = [];
  const app = express();
  app.use(
    "/api/videos/join",
    createVideoJoinRouter({
      service: {
        join: async (clips) => {
          seen.push(clips.map((clip) => clip.length));
          return { video: Buffer.from("joined-mp4"), mimeType: "video/mp4", clips: clips.length, durationSeconds: 16.04, reencoded: false };
        },
      },
    }),
  );
  const ok = await request(app)
    .post("/api/videos/join")
    .set("Content-Type", "application/octet-stream")
    .set("X-Video-Lengths", "20,30")
    .send(Buffer.concat([mp4(20), mp4(30)]));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["content-type"], "video/mp4");
  assert.equal(ok.headers["x-video-clips"], "2");
  assert.equal(ok.headers["x-video-duration-seconds"], "16");
  assert.deepEqual(seen, [[20, 30]]);
  const bad = await request(app)
    .post("/api/videos/join")
    .set("Content-Type", "application/octet-stream")
    .set("X-Video-Lengths", "20")
    .send(mp4(20));
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "VIDEO_JOIN_INVALID");
});

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("with ffmpeg: two matching clips become one of both lengths, without re-encoding", { skip: !hasFfmpeg }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "novarium-join-test-"));
  try {
    const make = (name, frequency) => {
      const file = join(dir, name);
      execFileSync("ffmpeg", [
        "-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x568:rate=24:duration=1",
        "-f", "lavfi", "-i", `sine=frequency=${frequency}:duration=1`,
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file,
      ]);
      return readFileSync(file);
    };
    const result = await createVideoJoinService().join([make("a.mp4", 300), make("b.mp4", 600)]);
    assert.equal(result.reencoded, false);
    assert.ok(result.durationSeconds > 1.8 && result.durationSeconds < 2.4, String(result.durationSeconds));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
