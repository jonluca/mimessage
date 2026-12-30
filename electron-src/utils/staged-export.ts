import { constants } from "node:fs";
import { copyFile, cp, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";

interface StagedExportPaths {
  filePath: string;
  attachmentsPath?: string;
}

export const copyExportAttachment = async (source: string, destination: string) => {
  // A previous export may contain a symlink. Replace the entry itself before
  // copying so refreshing that attachment cannot write through the link.
  await rm(destination, { force: true });
  await copyFile(source, destination, constants.COPYFILE_EXCL);
};

const inspectDestination = (destination: string) =>
  lstat(destination).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") {
      throw error;
    }
    return null;
  });

/** Build the complete export before replacing either existing output. */
export const writeStagedExport = async (
  filePath: string,
  includeAttachments: boolean,
  write: (paths: StagedExportPaths) => Promise<void>,
) => {
  const existingFile = await inspectDestination(filePath);
  if (existingFile?.isDirectory()) {
    throw new Error("The transcript destination must be a file");
  }
  const directory = path.dirname(filePath);
  const stageRoot = await mkdtemp(path.join(directory, ".mimessage-export-"));
  const output = (destination: string, name: string) => ({
    destination,
    staged: path.join(stageRoot, name),
    backup: path.join(stageRoot, `previous-${name}`),
    backedUp: false,
    installed: false,
  });
  const transcript = output(filePath, "transcript");
  const attachments = output(path.join(directory, `${path.parse(filePath).name}-attachments`), "attachments");
  const outputs = includeAttachments ? [transcript, attachments] : [transcript];
  let preserveBackup = false;

  try {
    if (includeAttachments) {
      const existing = await inspectDestination(attachments.destination);
      if (existing) {
        if (!existing.isDirectory()) {
          throw new Error("The export attachments destination must be a directory");
        }
        // Keep earlier attachments even when Messages no longer has the source
        // file, together with anything the user added to the export directory.
        await cp(attachments.destination, attachments.staged, {
          recursive: true,
          dereference: false,
          verbatimSymlinks: true,
        });
      } else {
        await mkdir(attachments.staged);
      }
    }
    await write({ filePath: transcript.staged, attachmentsPath: includeAttachments ? attachments.staged : undefined });

    try {
      for (const output of outputs) {
        try {
          await rename(output.destination, output.backup);
          output.backedUp = true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            throw error;
          }
        }
        await rename(output.staged, output.destination);
        output.installed = true;
      }
    } catch (error) {
      const restorationErrors: unknown[] = [];
      for (const output of outputs.toReversed()) {
        try {
          if (output.installed) {
            await rm(output.destination, { recursive: true, force: true });
          }
          if (output.backedUp) {
            await rename(output.backup, output.destination);
          }
        } catch (restorationError) {
          restorationErrors.push(restorationError);
        }
      }
      if (restorationErrors.length) {
        preserveBackup = true;
        throw new AggregateError(
          [error, ...restorationErrors],
          `Export replacement failed. Previous output is retained in ${stageRoot}`,
        );
      }
      throw error;
    }
  } finally {
    if (!preserveBackup) {
      await rm(stageRoot, { recursive: true, force: true });
    }
  }
};
