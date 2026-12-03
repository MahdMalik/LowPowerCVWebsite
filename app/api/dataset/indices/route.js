import { readdir } from "node:fs/promises";
import { connection } from "next/server";
import { IMAGES_DIR } from "@/lib/server/paths";

// GET /api/dataset/indices -> { indices: [0, 2, 10, ...] }
// Indices (into the labels JSON) of every evaluation image present on disk,
// sorted ascending. This list is the pool the seeded permutation is drawn from.
export async function GET() {
  await connection();
  const files = await readdir(IMAGES_DIR);
  const indices = files
    .filter((f) => /^\d+\.png$/i.test(f))
    .map((f) => parseInt(f, 10))
    .sort((a, b) => a - b);
  return Response.json({ indices });
}
