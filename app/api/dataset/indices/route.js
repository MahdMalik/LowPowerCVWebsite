import { readdir } from "node:fs/promises";
import { imagesDir, parseResolution } from "@/lib/server/paths";

// GET /api/dataset/indices?res=224 -> { indices: [0, 2, 10, ...] }
// Indices (into the labels JSON) of every evaluation image present on disk,
// sorted ascending. This list is the pool the seeded permutation is drawn from.
export async function GET(req) {
  let res;
  try {
    res = parseResolution(new URL(req.url).searchParams.get("res"));
  } catch (err) {
    return Response.json({ error: err.message }, { status: 400 });
  }
  const files = await readdir(imagesDir(res));
  const indices = files
    .filter((f) => /^\d+\.png$/i.test(f))
    .map((f) => parseInt(f, 10))
    .sort((a, b) => a - b);
  return Response.json({ indices });
}
