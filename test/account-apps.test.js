const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { createAccountApps } = require("../account-apps");

test("Google accounts get separate apps and only the owner receives legacy data", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-account-apps-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const legacyApps = [{ id: "legacy-app", name: "Legacy app" }];
  fs.writeFileSync(path.join(dataDir, "apps.json"), JSON.stringify(legacyApps));
  fs.mkdirSync(path.join(dataDir, "favicons"));
  fs.writeFileSync(path.join(dataDir, "favicons", "legacy-app.png"), "legacy favicon");

  const storage = createAccountApps(dataDir, "owner@example.test");
  const owner = { sub: "google-owner-id", email: "OWNER@example.test" };
  const other = { sub: "google-other-id", email: "other@example.test" };

  assert.deepEqual(storage.load(other).apps, []);
  const ownerData = storage.load(owner);
  assert.deepEqual(ownerData.apps, legacyApps);
  assert.equal(fs.readFileSync(path.join(ownerData.storage.faviconsDir, "legacy-app.png"), "utf8"), "legacy favicon");
  assert.equal(fs.existsSync(path.join(dataDir, "apps.json")), true);

  ownerData.apps.push({ id: "owner-app", name: "Owner app" });
  storage.save(ownerData.storage, ownerData.apps);
  const otherData = storage.load(other);
  otherData.apps.push({ id: "other-app", name: "Other app" });
  storage.save(otherData.storage, otherData.apps);

  assert.deepEqual(storage.load(owner).apps.map((app) => app.id), ["legacy-app", "owner-app"]);
  assert.deepEqual(storage.load(other).apps.map((app) => app.id), ["other-app"]);
  assert.notEqual(ownerData.storage.faviconsDir, otherData.storage.faviconsDir);
  assert.equal(fs.existsSync(path.join(otherData.storage.faviconsDir, "legacy-app.png")), false);
});
