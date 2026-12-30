import { readFile, writeFile } from "node:fs/promises";

const metadataPath = process.argv[2] || "dist/latest-mac.yml";
// electron-updater compares the Darwin kernel release. Darwin 22 corresponds to macOS 13.
const minimumSystemVersion = "22.0.0";
const existingMetadata = await readFile(metadataPath, "utf8");
const withoutExistingMinimum = existingMetadata.replace(/^minimumSystemVersion:.*(?:\r?\n|$)/gm, "").trimEnd();

const metadata = `${withoutExistingMinimum}\nminimumSystemVersion: ${minimumSystemVersion}\n`;
if (metadata !== existingMetadata) {
  await writeFile(metadataPath, metadata);
}
