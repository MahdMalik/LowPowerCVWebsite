import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { RESULTS_DIR, resultsFile } from "@/lib/server/paths";

function fileFromQuery(req) {
  const { searchParams } = new URL(req.url);
  return resultsFile(searchParams.get("model") ?? "", searchParams.get("type") ?? "");
}

// GET /api/results?model=<modelType>&type=<accuracy|latency_energy>
// -> the stored results JSON, or 404 if there is none yet.
export async function GET(req) {
  let file;
  try {
    file = fileFromQuery(req);
  } catch (err) {
    return Response.json({ error: err.message }, { status: 400 });
  }
  try {
    const json = await readFile(file, "utf-8");
    return new Response(json, { headers: { "Content-Type": "application/json" } });
  } catch {
    return Response.json({ error: "no stored results" }, { status: 404 });
  }
}

// PUT /api/results  body: the whole results object (must include modelType and
// experimentType). Writes results/<model>__<type>.json.
// With ?backup=1 an existing file is first renamed to <name>.bak.json (used by
// Overwrite so the old run isn't lost).
export async function PUT(req) {
  let body, file;
  try {
    body = await req.json();
    file = resultsFile(body.modelType ?? "", body.experimentType ?? "");
  } catch (err) {
    return Response.json({ error: err.message }, { status: 400 });
  }

  await mkdir(RESULTS_DIR, { recursive: true });
  if (new URL(req.url).searchParams.get("backup") === "1") {
    const bak = file.replace(/\.json$/, ".bak.json");
    await rename(file, bak).catch(() => {}); // fine if there was nothing to back up
  }

  // Write to a temp file then rename, so a crash never leaves half a JSON.
  // Each request gets its own temp name so two saves can't trip over each other.
  const tmp = `${file}.${process.pid}.${++tmpCounter}.tmp`;
  const json = JSON.stringify(body, null, 2);
  await writeFile(tmp, json);
  try {
    await renameWithRetry(tmp, file);
  } catch (err) {
    // Still locked after the retries: write in place so the data isn't lost.
    console.warn(`[results] rename kept failing (${err.code}); writing ${path.basename(file)} directly`);
    await writeFile(file, json);
    await unlink(tmp).catch(() => {});
  }
  return Response.json({ ok: true, file: path.relative(process.cwd(), file) });
}

let tmpCounter = 0;

// On Windows, replacing a file fails with EPERM/EBUSY/EACCES while another
// program briefly has it open (an editor showing it, antivirus or OneDrive
// scanning it, a script reading it). That lock lasts milliseconds, so retry.
const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
async function renameWithRetry(from, to, attempts = 8) {
  for (let i = 0; ; i++) {
    try {
      return await rename(from, to);
    } catch (err) {
      if (!RETRY_CODES.has(err.code) || i >= attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 25 * 2 ** i)); // 25 ms … ~3 s total
    }
  }
}
