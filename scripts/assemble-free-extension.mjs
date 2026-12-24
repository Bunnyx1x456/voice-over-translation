import { copyFile, readFile } from "node:fs/promises";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const bundle = path.join(root, "dist", "vot.user.js");
const extensionDir = path.join(root, "dist-ext", "vot-extension-chrome");

const source = await readFile(bundle, "utf8");
if (!source.includes("__VOT_EXT_BG_BRIDGE__")) {
  throw new Error(`${bundle} does not look like a build of this fork`);
}
await copyFile(bundle, path.join(extensionDir, "content.js"));
console.log(`Extension is ready: ${extensionDir}`);
