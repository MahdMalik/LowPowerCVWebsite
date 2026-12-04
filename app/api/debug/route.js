import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

// Debug captures from the ESP (live capture + inference), saved for inspection.
const DEBUG_DIR = path.join(process.cwd(), "debug");

// POST /api/debug  body: { raw: <base64 PNG>, annotated: <base64 PNG>, info: {...} }
// Writes debug/<stamp>_raw.png, _annotated.png and .json, and copies them to
// debug/latest_* so the newest one is always at the same path.
export async function POST(req) {
  let body;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "body must be JSON" }, { status: 400 });
  }
  const { raw, annotated, info } = body ?? {};
  if (typeof raw !== "string" || typeof annotated !== "string") {
    return Response.json({ error: "raw and annotated (base64 PNG) are required" }, { status: 400 });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const files = {
    raw: Buffer.from(raw, "base64"),
    annotated: Buffer.from(annotated, "base64"),
    json: Buffer.from(JSON.stringify(info ?? {}, null, 2)),
  };
  await mkdir(DEBUG_DIR, { recursive: true });
  const written = [];
  for (const prefix of [stamp, "latest"]) {
    for (const [kind, bytes] of Object.entries(files)) {
      const name = kind === "json" ? `${prefix}.json` : `${prefix}_${kind}.png`;
      await writeFile(path.join(DEBUG_DIR, name), bytes);
      if (prefix === stamp) written.push(path.join("debug", name));
    }
  }
  return Response.json({ files: written });
}
