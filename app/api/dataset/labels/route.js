import { readFile } from "node:fs/promises";
import { connection } from "next/server";
import { LABELS_FILE } from "@/lib/server/paths";

// GET /api/dataset/labels -> [N][21][2] ground-truth landmarks, in 0..224
// pixel coordinates. Element i belongs to image i (00000i.png).
export async function GET() {
  await connection();
  const json = await readFile(LABELS_FILE, "utf-8");
  return new Response(json, { headers: { "Content-Type": "application/json" } });
}
