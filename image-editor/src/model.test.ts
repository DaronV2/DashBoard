import { describe, expect, it } from "vitest";
import {
  MAX_IMAGE_BYTES,
  applyEdit,
  commitEdit,
  createHistory,
  outputDimensions,
  redoEdit,
  undoEdit,
  validateImageDimensions,
  validateImageFile,
} from "./model";

describe("image edit model", () => {
  it("accepts supported small images and rejects unsupported or oversized files", () => {
    expect(validateImageFile({ name: "photo.png", type: "image/png", size: 1024 })).toBeNull();
    expect(validateImageFile({ name: "photo.svg", type: "image/svg+xml", size: 1024 })).toContain("PNG, JPEG ou WebP");
    expect(validateImageFile({ name: "large.png", type: "image/png", size: MAX_IMAGE_BYTES + 1 })).toContain("25 Mo");
    expect(validateImageDimensions(7000, 6000)).toContain("40 mégapixels");
  });

  it("records transformations and supports undo and redo", () => {
    let history = createHistory();
    history = commitEdit(history, { type: "rotate", degrees: 90 });
    history = commitEdit(history, { type: "flip-x" });
    expect(history.present).toMatchObject({ rotation: 90, flipX: true });

    history = undoEdit(history);
    expect(history.present).toMatchObject({ rotation: 90, flipX: false });
    history = redoEdit(history);
    expect(history.present).toMatchObject({ rotation: 90, flipX: true });
    expect(undoEdit(createHistory())).toEqual(createHistory());
  });

  it("rotates the output dimensions and clamps brightness", () => {
    expect(outputDimensions(800, 600, 90)).toEqual({ width: 600, height: 800 });
    expect(applyEdit(createHistory().present, { type: "brightness", value: 200 }).brightness).toBe(150);
  });
});
