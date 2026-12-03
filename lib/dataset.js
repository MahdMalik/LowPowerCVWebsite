// Browser-side access to the evaluation set served by /api/dataset/*.

export const MODEL_INPUT_DIM = 224;

let datasetPromise = null;

// { indices: number[], labels: number[][][] }, fetched once per page load.
export function loadDataset() {
  if (!datasetPromise) {
    datasetPromise = Promise.all([
      fetch("/api/dataset/indices").then((r) => r.json()),
      fetch("/api/dataset/labels").then((r) => r.json()),
    ])
      .then(([{ indices }, labels]) => ({ indices, labels }))
      .catch((err) => {
        datasetPromise = null; // allow a retry
        throw err;
      });
  }
  return datasetPromise;
}

// Loads image `index` and returns its pixels as RGB888 (dim*dim*3 bytes),
// which is what the model takes as input.
export async function loadImageRGB(index) {
  const res = await fetch(`/api/dataset/images/${index}`);
  if (!res.ok) throw new Error(`image ${index}: HTTP ${res.status}`);
  const bitmap = await createImageBitmap(await res.blob(), {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  const dim = bitmap.width;
  if (bitmap.height !== dim) throw new Error(`image ${index} is not square`);

  const canvas = new OffscreenCanvas(dim, dim);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  const rgba = ctx.getImageData(0, 0, dim, dim).data;

  const rgb = new Uint8Array(dim * dim * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    rgb[j] = rgba[i];
    rgb[j + 1] = rgba[i + 1];
    rgb[j + 2] = rgba[i + 2];
  }
  return { dim, bytes: rgb };
}

// mulberry32: tiny deterministic PRNG, same sequence for the same seed in
// every browser.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Shuffles the WHOLE pool with the seed (Fisher-Yates). An experiment with N
// images uses the first N entries, so for the same seed a 100-image run is
// exactly the first 100 images of a 1000-image run, and appending just
// continues further down the same list.
// Note: the result depends on the pool, so adding or removing files in
// dataset/images changes the order.
export function seededPermutation(pool, seed) {
  const out = [...pool];
  const rand = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// 2D MNAE in percent, as in the Python evaluation script:
// mean |pred - gt| over all 21 x/y values, divided by the palm size
// (distance from wrist kp0 to middle-finger MCP kp9 in the ground truth).
export function computeMnae(pred, gt) {
  const palm = Math.hypot(gt[9][0] - gt[0][0], gt[9][1] - gt[0][1]);
  if (palm <= 1e-8) throw new Error("ground-truth palm size is zero");
  let sum = 0;
  for (let k = 0; k < gt.length; k++) {
    sum += Math.abs(pred[k][0] - gt[k][0]) + Math.abs(pred[k][1] - gt[k][1]);
  }
  const mae = sum / (gt.length * 2);
  return (mae / palm) * 100;
}
