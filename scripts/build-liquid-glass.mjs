import { execFile } from "node:child_process";
import { access, copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const addonDirectory = path.resolve(import.meta.dirname, "../native/liquid-glass");
const addonFileName = "mimessage_liquid_glass.node";

const assertLiquidGlassSdk = async () => {
  const [{ stdout: versionOutput }, { stdout: pathOutput }] = await Promise.all([
    execFileAsync("xcrun", ["--sdk", "macosx", "--show-sdk-version"]),
    execFileAsync("xcrun", ["--sdk", "macosx", "--show-sdk-path"]),
  ]);
  const sdkVersion = versionOutput.trim();
  const sdkMajorVersion = Number.parseInt(sdkVersion, 10);
  if (!Number.isFinite(sdkMajorVersion) || sdkMajorVersion < 26) {
    throw new Error(
      `Liquid Glass packaging requires the macOS 26 SDK or newer; xcrun selected ${sdkVersion || "an unknown SDK"}`,
    );
  }
  const glassHeader = path.join(
    pathOutput.trim(),
    "System/Library/Frameworks/AppKit.framework/Headers/NSGlassEffectView.h",
  );
  try {
    await access(glassHeader);
  } catch {
    throw new Error(`The selected macOS ${sdkVersion} SDK does not contain NSGlassEffectView.h`);
  }
  return sdkVersion;
};

const assertAddonArchitecture = async (addonPath, arch) => {
  const expectedArchitecture = arch === "x64" ? "x86_64" : arch;
  const { stdout } = await execFileAsync("lipo", ["-archs", addonPath]);
  if (stdout.trim() !== expectedArchitecture) {
    throw new Error(
      `Liquid Glass bridge architecture mismatch: expected ${expectedArchitecture}, found ${stdout.trim()}`,
    );
  }
};

export const buildLiquidGlassAddon = async ({ arch = process.arch, electronVersion } = {}) => {
  if (process.platform !== "darwin") {
    return null;
  }
  if (arch !== "arm64" && arch !== "x64") {
    throw new Error(`Unsupported Liquid Glass architecture: ${arch}`);
  }

  const targetElectronVersion = electronVersion ?? require("electron/package.json").version;
  const sdkVersion = await assertLiquidGlassSdk();
  const nodeGyp = require.resolve("node-gyp/bin/node-gyp.js");
  const buildDirectory = await mkdtemp(path.join(os.tmpdir(), "mimessage-liquid-glass-"));
  try {
    await Promise.all(
      ["binding.gyp", "liquid_glass.mm", "options.cc", "options.h"].map((fileName) =>
        copyFile(path.join(addonDirectory, fileName), path.join(buildDirectory, fileName)),
      ),
    );

    console.log(
      `Building public AppKit Liquid Glass bridge for Electron ${targetElectronVersion} (${arch}, macOS SDK ${sdkVersion})`,
    );
    await execFileAsync(
      process.execPath,
      [
        nodeGyp,
        "rebuild",
        `--target=${targetElectronVersion}`,
        `--arch=${arch}`,
        "--dist-url=https://electronjs.org/headers",
      ],
      {
        cwd: buildDirectory,
        env: {
          ...process.env,
          npm_config_arch: arch,
          npm_config_target_arch: arch,
        },
        maxBuffer: 10 * 1024 * 1024,
      },
    );

    const builtAddon = path.join(buildDirectory, "build", "Release", addonFileName);
    await assertAddonArchitecture(builtAddon, arch);

    const prebuild = path.join(addonDirectory, "prebuilds", `darwin-${arch}`, addonFileName);
    await mkdir(path.dirname(prebuild), { recursive: true });
    const stagedPrebuild = `${prebuild}.${process.pid}.${Date.now()}.tmp`;
    try {
      await copyFile(builtAddon, stagedPrebuild);
      await rename(stagedPrebuild, prebuild);
    } finally {
      await rm(stagedPrebuild, { force: true });
    }
    return prebuild;
  } finally {
    await rm(buildDirectory, { force: true, recursive: true });
  }
};

if (import.meta.main) {
  const option = (name) => process.argv.find((argument) => argument.startsWith(`--${name}=`))?.split("=")[1];
  await buildLiquidGlassAddon({ arch: option("arch"), electronVersion: option("electron-version") });
}
