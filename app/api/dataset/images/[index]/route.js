import { readFile } from "node:fs/promises";
import path from "node:path";
import { IMAGES_DIR, imageFileName } from "@/lib/server/paths";

// GET /api/dataset/images/123 -> the PNG for label index 123.
export async function GET(_req, ctx) {
  const { index } = await ctx.params;
  if (!/^\d+$/.test(index)) return new Response("bad index", { status: 400 });
  try {
    const bytes = await readFile(path.join(IMAGES_DIR, imageFileName(Number(index))));
    return new Response(bytes, { headers: { "Content-Type": "image/png" } });
  } catch {
    return new Response("not found", { status: 404 });
  }
}
