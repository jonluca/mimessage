import { glob } from "node:fs/promises";
import path from "node:path";
import { notarize } from "./notarize-utils";

if (process.env.APP_ENV === "local" || process.platform !== "darwin") {
  console.log("Skipping notarization for a local or non-macOS build");
  process.exit(0);
}

const appleApiKey = process.env.APPLE_API_KEY;
const appleApiKeyId = process.env.APPLE_API_KEY_ID;
const appleApiIssuer = process.env.APPLE_API_ISSUER;
const appleIdPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD || process.env.APPLE_ID_PASSWORD;
const apiKeyCredentials =
  appleApiKey && appleApiKeyId && appleApiIssuer ? { appleApiIssuer, appleApiKey, appleApiKeyId } : null;
const passwordCredentials =
  process.env.APPLE_ID && appleIdPassword && process.env.APPLE_TEAM_ID
    ? {
        appleId: process.env.APPLE_ID,
        appleIdPassword,
        teamId: process.env.APPLE_TEAM_ID,
      }
    : null;

const notarizationCredentials = apiKeyCredentials || passwordCredentials;
if (!notarizationCredentials) {
  throw new Error(
    "APPLE_API_KEY, APPLE_API_KEY_ID, and APPLE_API_ISSUER are required for notarization (Apple ID credentials remain supported as a fallback)",
  );
}

const dist = path.resolve(import.meta.dirname, "../../dist");
const apps = await Array.fromAsync(glob("*/*.app", { cwd: dist }));
if (!apps.length) {
  throw new Error(`No .app bundles were found under ${dist}`);
}

await Promise.all(
  apps.map((app) => notarize({ tool: "notarytool", appPath: path.join(dist, app), ...notarizationCredentials })),
);
