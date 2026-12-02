"use client";

// Placeholder for the last picture received from the ESP32.
// image.kind is "raw" (camera capture only) or "annotated" (capture + keypoints).
// Pixels are not drawn yet.
export default function LastImage({ image }) {
  const label =
    image?.kind === "raw"
      ? `Camera capture (${image.dim}x${image.dim})`
      : image?.kind === "annotated"
        ? `Camera capture + keypoints (${image.dim}x${image.dim})`
        : "None received";

  return (
    <section className="flex flex-col border border-zinc-400 dark:border-zinc-600">
      <div className="flex items-center justify-between gap-4 border-b border-zinc-400 px-2 py-1 text-sm font-semibold dark:border-zinc-600">
        <span>Last received image</span>
        <span className="text-xs font-normal">{label}</span>
      </div>
      <div className="flex items-center justify-center p-2">
        <div className="flex aspect-square h-76 items-center justify-center border border-dashed border-zinc-400 text-sm text-zinc-500">
          {image ? "image received (not rendered yet)" : "no image"}
        </div>
      </div>
    </section>
  );
}
