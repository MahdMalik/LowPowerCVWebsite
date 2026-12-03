import { readFile } from "node:fs/promises";
import { labelsFile, parseResolution } from "@/lib/server/paths";

// GET /api/dataset/labels?res=224 -> [N][21][2] ground-truth landmarks in that
// resolution's pixel coordinates. Element i belongs to image i (0000000i.png).
export async function GET(req) {
  let res;
  try {
    res = parseResolution(new URL(req.url).searchParams.get("res"));
  } catch (err) {
    return Response.json({ error: err.message }, { status: 400 });
  }
  const json = await readFile(labelsFile(res), "utf-8");
  return new Response(json, { headers: { "Content-Type": "application/json" } });
}
