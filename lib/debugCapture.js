// Saves a live capture + inference to debug/ (via /api/debug) so it can be
// looked at later: the image at its native size, an enlarged copy with the
// skeleton and keypoint numbers drawn on, and the raw numbers as JSON.
import { decodeFrame, drawFrame } from "./image";

const ANNOTATED_SIZE = 608;

async function toBase64Png(canvas) {
  const blob = await canvas.convertToBlob({ type: "image/png" });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

// Simple geometry checks that show at a glance whether the skeleton is sane.
function describe(keypoints, dim) {
  if (!keypoints?.length) return { count: 0 };
  const xs = keypoints.map((p) => p[0]);
  const ys = keypoints.map((p) => p[1]);
  const dist = (a, b) => Math.hypot(keypoints[a][0] - keypoints[b][0], keypoints[a][1] - keypoints[b][1]);
  const r = (v) => Math.round(v * 10) / 10;
  return {
    count: keypoints.length,
    bbox: { xMin: r(Math.min(...xs)), xMax: r(Math.max(...xs)), yMin: r(Math.min(...ys)), yMax: r(Math.max(...ys)) },
    outOfImage: keypoints.filter(([x, y]) => x < 0 || y < 0 || x > dim || y > dim).length,
    palmSize: keypoints.length > 9 ? r(dist(0, 9)) : null, // wrist -> middle MCP
    // angle of wrist -> middle MCP; -90 = pointing straight up like the eval set
    palmAngleDeg: keypoints.length > 9
      ? r((Math.atan2(keypoints[9][1] - keypoints[0][1], keypoints[9][0] - keypoints[0][0]) * 180) / Math.PI)
      : null,
  };
}

export async function saveDebugCapture({ dim, bytes, keypoints, modelRes }) {
  const frame = await decodeFrame(bytes, dim);

  const raw = new OffscreenCanvas(dim, dim);
  if (frame instanceof ImageData) raw.getContext("2d").putImageData(frame, 0, 0);
  else raw.getContext("2d").drawImage(frame, 0, 0);

  const big = new OffscreenCanvas(ANNOTATED_SIZE, ANNOTATED_SIZE);
  drawFrame(big, frame, dim, keypoints, null);
  // Keypoint numbers, so you can tell which finger is which.
  const ctx = big.getContext("2d");
  const s = ANNOTATED_SIZE / dim;
  ctx.font = "bold 14px monospace";
  ctx.lineWidth = 3;
  (keypoints ?? []).forEach(([x, y], i) => {
    ctx.strokeStyle = "black";
    ctx.strokeText(String(i), x * s + 6, y * s - 6);
    ctx.fillStyle = "yellow";
    ctx.fillText(String(i), x * s + 6, y * s - 6);
  });

  const info = {
    savedAt: new Date().toISOString(),
    imageDim: dim,
    modelResolutionSetting: modelRes,
    keypoints: (keypoints ?? []).map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]),
    checks: describe(keypoints, dim),
  };

  const res = await fetch("/api/debug", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ raw: await toBase64Png(raw), annotated: await toBase64Png(big), info }),
  });
  const out = await res.json();
  if (!res.ok) throw new Error(out.error ?? `HTTP ${res.status}`);
  return { files: out.files, checks: info.checks };
}
