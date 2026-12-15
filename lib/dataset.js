// Browser-side access to the evaluation set served by /api/dataset/*.

// Input resolutions available under datasets/evaluation_dataset/<res>x<res>.
export const RESOLUTIONS = [96, 128, 160, 224];

const datasetPromises = new Map();

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

// { indices: number[], labels: number[][][] } for one resolution, fetched once
// per page load. Labels are in that resolution's pixel coordinates.
export function loadDataset(res) {
  if (!datasetPromises.has(res)) {
    const p = Promise.all([
      getJson(`/api/dataset/indices?res=${res}`),
      getJson(`/api/dataset/labels?res=${res}`),
    ])
      .then(([{ indices }, labels]) => ({ indices, labels }))
      .catch((err) => {
        datasetPromises.delete(res); // allow a retry
        throw err;
      });
    datasetPromises.set(res, p);
  }
  return datasetPromises.get(res);
}

// Loads image `index` at resolution `res` and returns its pixels as RGB888
// (dim*dim*3 bytes), which is what the model takes as input.
export async function loadImageRGB(index, res) {
  const r = await fetch(`/api/dataset/images/${index}?res=${res}`);
  if (!r.ok) throw new Error(`image ${index}: HTTP ${r.status}`);
  const bitmap = await createImageBitmap(await r.blob(), {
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

// Palm size in pixels: distance from wrist kp0 to middle-finger MCP kp9 in
// the ground truth. Both metrics below are normalized by it.
function palmSize(gt) {
  const palm = Math.hypot(gt[9][0] - gt[0][0], gt[9][1] - gt[0][1]);
  if (palm <= 1e-8) throw new Error("ground-truth palm size is zero");
  return palm;
}

// PCK thresholds, as fractions of palm size. Stored per image as pck10, pck20.
export const PCK_THRESHOLDS = [0.1, 0.2];

// PCK (percentage of correct keypoints) in percent, one value per threshold:
// a keypoint is correct when its 2D Euclidean distance to the ground truth is
// at most `t` palm sizes. Unlike MNAE (an average), one badly placed finger
// counts fully against the score instead of being averaged away.
// Returns e.g. { pck10: 85.7, pck20: 95.2 }.
export function computePck(pred, gt, thresholds = PCK_THRESHOLDS) {
  const palm = palmSize(gt);
  const dists = gt.map((g, k) => Math.hypot(pred[k][0] - g[0], pred[k][1] - g[1]) / palm);
  const out = {};
  for (const t of thresholds) {
    const correct = dists.filter((d) => d <= t).length;
    out[`pck${Math.round(t * 100)}`] = (correct / gt.length) * 100;
  }
  return out;
}

// 2D MNAE in percent, as in the Python evaluation script:
// mean |pred - gt| over all 21 x/y values, divided by the palm size.
export function computeMnae(pred, gt) {
  const palm = palmSize(gt);
  let sum = 0;
  for (let k = 0; k < gt.length; k++) {
    sum += Math.abs(pred[k][0] - gt[k][0]) + Math.abs(pred[k][1] - gt[k][1]);
  }
  const mae = sum / (gt.length * 2);
  return (mae / palm) * 100;
}
