import { glob, rm } from "node:fs/promises";
import path from "node:path";
import { buildLiquidGlassAddon } from "./build-liquid-glass.mjs";

async function clearElectronRebuildMetadata() {
  const modules = path.resolve(import.meta.dirname, "../node_modules");
  const metadata = glob("{*,@*/*}/build/{Debug,Release}/.forge-meta", { cwd: modules });
  for await (const file of metadata) {
    await rm(path.join(modules, file), { force: true });
  }
}

export const beforeBuild = async (context) => {
  await clearElectronRebuildMetadata();
  if (!context || context.platform?.nodeName === "darwin") {
    await buildLiquidGlassAddon({
      arch: context?.arch || process.arch,
      electronVersion: context?.electronVersion,
    });
  }
  return true;
};

export default beforeBuild;

if (import.meta.main) {
  await beforeBuild();
}
