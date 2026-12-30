import { execFileSync, spawnSync } from "node:child_process";
import { constants } from "node:os";
import path from "node:path";

const developerIdName = "Developer ID Application: JonLuca De Caro (F35YQQ5672)";
const identityOutput = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], {
  encoding: "utf8",
});
const matches = identityOutput.matchAll(/^\s*\d+\)\s+([A-F0-9]{40})\s+"(.+)"\s*$/gm);
const identity = matches.find((match) => match[2] === developerIdName)?.[1];
if (!identity) {
  throw new Error(`A valid ${developerIdName} signing identity is required for a stable Contacts permission grant.`);
}

const electronBuilder = path.resolve(import.meta.dirname, "../node_modules/.bin/electron-builder");
const args = [
  "build",
  "--dir",
  `-c.mac.identity=${identity}`,
  "-c.mac.sign=./scripts/sign-macos.mjs",
  "-c.mac.notarize=false",
  "-c.mac.entitlements=electron-src/entitlements.dev.plist",
  "-c.mac.entitlementsInherit=electron-src/entitlements.dev.plist",
  ...process.argv.slice(2),
];
const { status, signal, error } = spawnSync(electronBuilder, args, {
  env: { ...process.env, MIMESSAGE_CODESIGN_IDENTITY: identity },
  stdio: "inherit",
});
if (error) {
  throw error;
}
process.exitCode = status ?? (signal ? 128 + constants.signals[signal] : 1);
