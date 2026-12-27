import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

export const recordingViewport = Object.freeze({ width: 1280, height: 820 });

const execMedia = promisify(execFile);
const mediaOptions = { encoding: "utf8", windowsHide: true };

export async function checkRecordingTools() {
  await Promise.all(
    ["ffmpeg", "ffprobe"].map((command) =>
      execMedia(command, ["-version"], { ...mediaOptions, timeout: 30_000 }),
    ),
  );
}

async function exportVideo(rawVideo, videoPath) {
  // Reserve the intermediate on the destination volume until publication.
  const pending = `${videoPath}.partial.mp4`;
  closeSync(openSync(pending, "wx"));
  try {
    assert(!existsSync(videoPath), "The recording destination already exists");
    await execMedia(
      "ffmpeg",
      [
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-i",
        rawVideo,
        "-vf",
        "pad=ceil(iw/2)*2:ceil(ih/2)*2",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-y",
        pending,
      ],
      mediaOptions,
    );
    const { stdout } = await execMedia(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_name,width,height",
        "-of",
        "json",
        pending,
      ],
      { ...mediaOptions, timeout: 30_000 },
    );
    const probe = JSON.parse(stdout);
    const durationSeconds = Number(probe.format?.duration);
    const { codec_name: codec, width, height } = probe.streams?.[0] ?? {};
    assert(
      codec === "h264" && width > 0 && height > 0 && durationSeconds > 0,
      "Expected a playable H.264 recording",
    );
    await execMedia(
      "ffmpeg",
      [
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-i",
        pending,
        "-map",
        "0",
        "-f",
        "null",
        "-",
      ],
      mediaOptions,
    );
    renameSync(pending, videoPath);
    return { path: videoPath, durationSeconds, width, height, codec };
  } finally {
    rmSync(pending, { force: true });
  }
}

export async function recordPage(page, destination, run) {
  const videoPath = resolve(destination);
  assert(!existsSync(videoPath), "The recording destination already exists");
  const scratch = mkdtempSync(join(tmpdir(), "noquitlingo-desktop-capture-"));
  const rawVideo = join(scratch, "capture.webm");
  try {
    await page.screencast.start({ path: rawVideo, size: recordingViewport });
    try {
      await page.screencast.showActions({
        cursor: "pointer",
        duration: 650,
        fontSize: 16,
        position: "bottom-right",
      });
      await run();
    } finally {
      await page.screencast.stop();
    }
    return await exportVideo(rawVideo, videoPath);
  } finally {
    rmSync(scratch, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 250,
    });
  }
}
