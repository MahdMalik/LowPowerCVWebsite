// Turns the raw `img` bytes from the ESP32 into something a <canvas> can draw.
//
// The pixel format is inferred from the byte count for a dim x dim image:
//   dim*dim*3  -> RGB888 (what the hand model takes as input)
//   dim*dim*2  -> RGB565, big-endian (esp32-camera's default byte order)
//   dim*dim    -> grayscale
//   anything else -> treated as an encoded file (JPEG / PNG / BMP)
//
// Returns a Promise<ImageBitmap | ImageData>.
export async function decodeFrame(bytes, dim) {
  const n = dim * dim;
  if (!bytes || !dim) throw new Error("missing image bytes or dimension");

  if (bytes.length === n * 3 || bytes.length === n * 2 || bytes.length === n) {
    const rgba = new Uint8ClampedArray(n * 4);
    if (bytes.length === n * 3) {
      for (let i = 0; i < n; i++) {
        rgba[i * 4] = bytes[i * 3];
        rgba[i * 4 + 1] = bytes[i * 3 + 1];
        rgba[i * 4 + 2] = bytes[i * 3 + 2];
        rgba[i * 4 + 3] = 255;
      }
    } else if (bytes.length === n * 2) {
      for (let i = 0; i < n; i++) {
        const px = (bytes[i * 2] << 8) | bytes[i * 2 + 1];
        const r = (px >> 11) & 0x1f;
        const g = (px >> 5) & 0x3f;
        const b = px & 0x1f;
        rgba[i * 4] = (r << 3) | (r >> 2);
        rgba[i * 4 + 1] = (g << 2) | (g >> 4);
        rgba[i * 4 + 2] = (b << 3) | (b >> 2);
        rgba[i * 4 + 3] = 255;
      }
    } else {
      for (let i = 0; i < n; i++) {
        rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = bytes[i];
        rgba[i * 4 + 3] = 255;
      }
    }
    return new ImageData(rgba, dim, dim);
  }

  // Encoded image (e.g. JPEG straight from the camera).
  return createImageBitmap(new Blob([bytes]));
}

// MediaPipe hand landmark connections (21 keypoints).
export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

// Draws the frame scaled to fill the canvas, then (optionally) skeletons:
// ground truth in green underneath, the model's prediction in red on top.
// Keypoints are in image pixel coordinates (0..dim), same as the model output.
// `keypointDim` is the coordinate range of `keypoints` (the model's input
// resolution); it defaults to the image's own `dim`. Ground truth is always
// in image pixels.
export function drawFrame(canvas, frame, dim, keypoints, groundTruth, keypointDim = dim) {
  const ctx = canvas.getContext("2d");
  const size = canvas.width;
  const scale = size / dim;
  const kpScale = size / keypointDim;

  ctx.clearRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = false;

  if (frame instanceof ImageData) {
    // putImageData can't scale, so go through an offscreen canvas.
    const tmp = new OffscreenCanvas(dim, dim);
    tmp.getContext("2d").putImageData(frame, 0, 0);
    ctx.drawImage(tmp, 0, 0, size, size);
  } else {
    ctx.drawImage(frame, 0, 0, size, size);
  }

  if (groundTruth?.length) drawSkeleton(ctx, groundTruth, scale, "lime", []);
  if (keypoints?.length) drawSkeleton(ctx, keypoints, kpScale, "red", groundTruth ? [8, 6] : []);
}

function drawSkeleton(ctx, points, scale, color, dash) {
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.setLineDash(dash);
  for (const [a, b] of HAND_CONNECTIONS) {
    if (!points[a] || !points[b]) continue;
    ctx.beginPath();
    ctx.moveTo(points[a][0] * scale, points[a][1] * scale);
    ctx.lineTo(points[b][0] * scale, points[b][1] * scale);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  for (const [x, y] of points) {
    ctx.beginPath();
    ctx.arc(x * scale, y * scale, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}
