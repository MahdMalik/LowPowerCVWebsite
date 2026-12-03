import { readFile } from "node:fs/promises";
import path from "node:path";
import { imagesDir, imageFileName, parseResolution } from "@/lib/server/paths";

// GET /api/dataset/images/123?res=224 -> the PNG for label index 123.
export async function GET(req, ctx) {
  const { index } = await ctx.params;
  if (!/^\d+$/.test(index)) return new Response("bad index", { status: 400 });
  let res;
  try {
    res = parseResolution(new URL(req.url).searchParams.get("res"));
  } catch (err) {
    return new Response(err.message, { status: 400 });
  }
  try {
    const bytes = await readFile(path.join(imagesDir(res), imageFileName(Number(index))));
    return new Response(bytes, { headers: { "Content-Type": "image/png" } });
  } catch {
    return new Response("not found", { status: 404 });
  }
}
