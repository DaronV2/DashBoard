export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 40_000_000;
export const MAX_IMAGE_DIMENSION = 12_000;

export const SUPPORTED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

export interface ImageEdit {
  rotation: 0 | 90 | 180 | 270;
  flipX: boolean;
  flipY: boolean;
  grayscale: boolean;
  brightness: number;
}

export interface EditHistory {
  past: ImageEdit[];
  present: ImageEdit;
  future: ImageEdit[];
}

export type EditAction =
  | { type: "rotate"; degrees: 90 | -90 }
  | { type: "flip-x" }
  | { type: "flip-y" }
  | { type: "grayscale" }
  | { type: "brightness"; value: number }
  | { type: "reset" };

export interface ImageFileInfo {
  name: string;
  type: string;
  size: number;
}

export const DEFAULT_EDIT: ImageEdit = {
  rotation: 0,
  flipX: false,
  flipY: false,
  grayscale: false,
  brightness: 100,
};

export function validateImageFile(file: ImageFileInfo): string | null {
  if (!SUPPORTED_IMAGE_TYPES.includes(file.type as (typeof SUPPORTED_IMAGE_TYPES)[number])) {
    return "Format non pris en charge. Choisis une image PNG, JPEG ou WebP.";
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return "Le fichier est vide ou invalide.";
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return "L’image dépasse la limite de 25 Mo.";
  }
  return null;
}

export function validateImageDimensions(width: number, height: number): string | null {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return "Les dimensions de cette image sont invalides.";
  }
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION || width * height > MAX_IMAGE_PIXELS) {
    return "Image trop grande. La limite est de 40 mégapixels et 12 000 px par côté.";
  }
  return null;
}

export function createHistory(edit: ImageEdit = DEFAULT_EDIT): EditHistory {
  return { past: [], present: edit, future: [] };
}

export function applyEdit(edit: ImageEdit, action: EditAction): ImageEdit {
  switch (action.type) {
    case "rotate":
      return { ...edit, rotation: ((edit.rotation + action.degrees + 360) % 360) as ImageEdit["rotation"] };
    case "flip-x":
      return { ...edit, flipX: !edit.flipX };
    case "flip-y":
      return { ...edit, flipY: !edit.flipY };
    case "grayscale":
      return { ...edit, grayscale: !edit.grayscale };
    case "brightness":
      return { ...edit, brightness: Math.min(150, Math.max(50, Math.round(action.value))) };
    case "reset":
      return DEFAULT_EDIT;
  }
}

export function commitEdit(history: EditHistory, action: EditAction): EditHistory {
  const next = applyEdit(history.present, action);
  if (JSON.stringify(next) === JSON.stringify(history.present)) return history;
  return {
    past: [...history.past, history.present].slice(-50),
    present: next,
    future: [],
  };
}

export function undoEdit(history: EditHistory): EditHistory {
  if (history.past.length === 0) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...history.future],
  };
}

export function redoEdit(history: EditHistory): EditHistory {
  if (history.future.length === 0) return history;
  return {
    past: [...history.past, history.present],
    present: history.future[0],
    future: history.future.slice(1),
  };
}

export function outputDimensions(width: number, height: number, rotation: ImageEdit["rotation"]) {
  return rotation === 90 || rotation === 270
    ? { width: height, height: width }
    : { width, height };
}
