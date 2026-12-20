const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

function createAccountApps(dataDir, ownerEmail) {
  const legacyFile = path.join(dataDir, "apps.json");
  const legacyPlantsFile = path.join(dataDir, "plants.json");
  const legacyFaviconsDir = path.join(dataDir, "favicons");

  function getStorage(user) {
    if (!user?.sub) {
      return {
        file: legacyFile,
        plantsFile: legacyPlantsFile,
        faviconsDir: legacyFaviconsDir,
      };
    }

    const accountId = createHash("sha256").update(user.sub).digest("hex");
    const accountsDir = path.join(dataDir, "accounts");
    const accountDir = path.join(accountsDir, accountId);
    const file = path.join(accountDir, "apps.json");
    const plantsFile = path.join(accountDir, "plants.json");
    const faviconsDir = path.join(accountDir, "favicons");

    fs.mkdirSync(accountsDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(accountsDir, 0o700);
    fs.mkdirSync(accountDir, { recursive: true, mode: 0o700 });
    fs.chmodSync(accountDir, 0o700);
    const isOwner = typeof user.email === "string" && user.email.toLowerCase() === ownerEmail;
    if (isOwner && !fs.existsSync(file) && fs.existsSync(legacyFile)) {
      fs.copyFileSync(legacyFile, file, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(file, 0o600);
    }
    if (isOwner && fs.existsSync(legacyFaviconsDir) && !fs.existsSync(faviconsDir)) {
      fs.cpSync(legacyFaviconsDir, faviconsDir, { recursive: true });
    }
    if (isOwner && fs.existsSync(faviconsDir)) fs.chmodSync(faviconsDir, 0o700);

    return { file, plantsFile, faviconsDir };
  }

  function load(user) {
    const storage = getStorage(user);
    if (!fs.existsSync(storage.file)) return { storage, apps: [] };
    const apps = JSON.parse(fs.readFileSync(storage.file, "utf8"));
    if (!Array.isArray(apps)) throw new Error("Le fichier des applications est invalide.");
    return { storage, apps };
  }

  function save(storage, apps) {
    fs.mkdirSync(path.dirname(storage.file), { recursive: true, mode: 0o700 });
    const temporaryFile = `${storage.file}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporaryFile, JSON.stringify(apps, null, 2), { mode: 0o600 });
      fs.renameSync(temporaryFile, storage.file);
    } catch (error) {
      if (fs.existsSync(temporaryFile)) fs.unlinkSync(temporaryFile);
      throw error;
    }
  }

  function loadPlants(user) {
    const storage = getStorage(user);
    if (!fs.existsSync(storage.plantsFile)) return { storage, plants: [] };
    const plants = JSON.parse(fs.readFileSync(storage.plantsFile, "utf8"));
    if (!Array.isArray(plants)) throw new Error("Le fichier des plantes est invalide.");
    return { storage, plants };
  }

  function savePlants(storage, plants) {
    fs.mkdirSync(path.dirname(storage.plantsFile), { recursive: true, mode: 0o700 });
    const temporaryFile = `${storage.plantsFile}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(temporaryFile, JSON.stringify(plants, null, 2), { mode: 0o600 });
      fs.renameSync(temporaryFile, storage.plantsFile);
    } catch (error) {
      if (fs.existsSync(temporaryFile)) fs.unlinkSync(temporaryFile);
      throw error;
    }
  }

  return { getStorage, load, save, loadPlants, savePlants };
}

module.exports = { createAccountApps };
