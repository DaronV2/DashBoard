# Orbit Image Editor

A private, local-first browser image editor embedded in Orbit at `/image-editor/`.
The interface uses React and TypeScript; all image operations use the browser Canvas API.
It is a web app served by Orbit's private Docker Compose network, not a Tauri desktop
application.

## Setup

Requirements: Node.js 20.19+ (or 22.12+) and npm. From this directory:

```bash
npm run setup
npm run dev
```

`npm run setup` installs the project dependencies and Playwright's Chromium browser for
the end-to-end smoke test. The development server is available at
`http://localhost:4173/image-editor/`.

Useful commands:

```bash
npm test
npm run test:e2e
npm run build
npm run preview
```

`npm run preview` serves the production build on port 4173. The root Compose stack builds
this app automatically and Orbit exposes it at `/image-editor/`; no additional host port
or server-side image service is required.

## Permissions and privacy

The app only needs the browser's normal permission to read a file the user explicitly
selects or drops. It does not request camera, microphone, location, or filesystem
permissions. Selected images are decoded in the current browser tab, transformed on a
Canvas, then exported through a browser download. Image bytes are never sent to Orbit or
another server and are not saved to local storage, cookies, or IndexedDB. Closing or
reloading the tab discards the working image.

No analytics, telemetry, ads, accounts, remote image services, or external credentials
are used. `image-editor/.env.example` records that the app has no secret configuration.
Fonts use system fallbacks and do not require external network access.

## Architecture

- `src/model.ts`: edit state, validation limits, transformation actions, undo/redo history,
  and rotated output dimensions.
- `src/App.tsx`: accessible import/drop workflow, Canvas preview, controls, and export.
- `src/style.css`: responsive interface and focus/disabled/status states.
- `serve.mjs`: minimal read-only static server for the production bundle and health check.
- `Dockerfile`: multi-stage build; the runtime image contains only the static bundle and
  the Node standard-library server.
- `e2e/editor.spec.ts`: browser smoke test for import, rotate, undo, and PNG export.

The app accepts PNG, JPEG, and WebP files up to 25 MiB, 40 megapixels, and 12,000 pixels
on either side. It supports quarter-turn rotation, horizontal/vertical flip, grayscale,
brightness, undo/redo, and PNG/JPEG/WebP export.

## Data location and backup

The app creates no image-data directory. Working images and edit history exist only in
the active tab's memory. Exported files are downloaded to the location selected by the
browser; back up those downloads like any other local file. Orbit backups of
`/var/lib/orbit/data` and `pdf-studio/data` do not contain image-editor images.

## Limitations

This is a focused image utility, not a replacement for a professional desktop editor.
It deliberately omits layers, selections, masks, advanced retouching, batch workflows,
template/asset libraries, and advanced color-management behavior. Large images are
rejected at the limits above; browser memory and Canvas support also constrain exports.
JPEG export flattens transparency onto white. Color profiles and metadata are not
preserved. The app does not claim professional color fidelity.

## Tests

`npm test` covers file/dimension validation, transformation state, and undo/redo.
`npm run test:e2e` launches Chromium and verifies the import-edit-undo-export loop.
`npm run build` runs the TypeScript compiler before producing the production bundle.
