"use client";

import { useEffect, useRef, useState } from "react";
import { decodeFrame, drawFrame } from "@/lib/image";

// Canvas resolution. Drawn at 2x the on-screen size so skeleton lines stay sharp.
const CANVAS_SIZE = 608;

// Last picture received from the ESP32, drawn on a canvas.
// image.kind is "raw" (camera capture only), "annotated" (capture + keypoints)
// or "experiment" (evaluation image sent for an accuracy run, with the model's
// keypoints and the ground truth).
// Nothing is written to disk; each new image replaces the previous one.
// Keypoints are always in pixels of the image they came with (0..dim): the
// ESP sends live captures at the model's input size, cropped exactly like the
// model input. `modelRes` (the header setting) is only used to warn when the
// two disagree.
export default function LastImage({ image, modelRes }) {
  const canvasRef = useRef(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!image) return;
    let cancelled = false;

    decodeFrame(image.bytes, image.dim)
      .then((frame) => {
        if (cancelled) return;
        drawFrame(
          canvasRef.current,
          frame,
          image.dim,
          image.kind === "raw" ? null : image.keypoints,
          image.kind === "experiment" ? image.groundTruth : null,
        );
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) setError(`could not decode image: ${err.message}`);
      });

    return () => {
      cancelled = true;
    };
  }, [image]);

  const label =
    image?.kind === "raw"
      ? `Camera capture (${image.dim}x${image.dim})`
      : image?.kind === "annotated"
        ? `Camera capture + keypoints (${image.dim}x${image.dim})`
        : image?.kind === "experiment"
          ? `Eval image #${image.imageIndex} · green = truth, red = model`
          : "None received";

  return (
    <section className="flex flex-col border border-zinc-400 dark:border-zinc-600">
      <div className="flex items-center justify-between gap-4 border-b border-zinc-400 px-2 py-1 text-sm font-semibold dark:border-zinc-600">
        <span>Last received image</span>
        <span className="text-xs font-normal">{label}</span>
      </div>
      <div className="flex items-center justify-center p-2">
        <div className="relative flex aspect-square h-76 items-center justify-center border border-dashed border-zinc-400 text-sm text-zinc-500">
          <canvas
            ref={canvasRef}
            width={CANVAS_SIZE}
            height={CANVAS_SIZE}
            className={image && !error ? "h-full w-full" : "hidden"}
          />
          {!image && "no image"}
          {error && <span className="p-2 text-center text-red-600">{error}</span>}
          {image?.kind === "annotated" && modelRes && image.dim !== modelRes && (
            <span className="absolute bottom-1 left-1 right-1 bg-yellow-100 px-1 text-xs text-yellow-800">
              ESP sent {image.dim}x{image.dim}, but the model resolution setting is {modelRes}x
              {modelRes}. Is the flashed model the one you think?
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
