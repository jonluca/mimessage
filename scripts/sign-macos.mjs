import { sign as signApp } from "@electron/osx-sign";

export const sign = async (options) => {
  const identity = process.env.MIMESSAGE_CODESIGN_IDENTITY;
  if (!identity || !/^[A-F0-9]{40}$/.test(identity)) {
    throw new Error("MIMESSAGE_CODESIGN_IDENTITY must be a 40-character signing certificate fingerprint.");
  }

  await signApp({ ...options, identity });
};
