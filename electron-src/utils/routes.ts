import { realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import logger from "./logger";

const messagesAttachmentsRoot = path.join(os.homedir(), "Library", "Messages", "Attachments");
export const rendererOrigin = "mimessage-app://app";
export const devServerPort = 3020;
export const devOrigin = `http://localhost:${devServerPort}`;

const isBundledRenderer = (url: URL) =>
  url.protocol === "mimessage-app:" && url.host === "app" && !url.username && !url.password;

export function isApplicationUrl(rawUrl: string, development: boolean) {
  const url = URL.parse(rawUrl);
  return !!url && (development ? url.origin === devOrigin : isBundledRenderer(url));
}

class AssetRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const isContainedPath = (rootPath: string, candidatePath: string) => {
  const relativePath = path.relative(rootPath, candidatePath);
  return (
    relativePath !== "" &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relativePath)
  );
};

async function resolveFile(root: string, candidate: string, kind: string) {
  try {
    const [directory, file] = await Promise.all([realpath(root), realpath(candidate)]);
    if (!isContainedPath(directory, file)) {
      throw new AssetRequestError(403, `${kind} path is outside its root`);
    }
    if ((await stat(file)).isFile()) {
      return file;
    }
  } catch (error) {
    if (error instanceof AssetRequestError) {
      throw error;
    }
  }
  throw new AssetRequestError(404, `${kind} not found`);
}

/** Resolves a database attachment path while rejecting traversal and symlink escapes. */
export const resolveAttachmentPath = async (requestedPath: string, rootPath = messagesAttachmentsRoot) => {
  if (!requestedPath || requestedPath.includes("\0")) {
    throw new AssetRequestError(400, "Invalid attachment path");
  }

  const expandedPath = requestedPath.startsWith("~/") ? path.join(os.homedir(), requestedPath.slice(2)) : requestedPath;
  if (!path.isAbsolute(expandedPath)) {
    throw new AssetRequestError(400, "Attachment path must be absolute");
  }

  return resolveFile(rootPath, expandedPath, "Attachment");
};

const pathFromRequestUrl = (requestUrl: string) => {
  const url = URL.parse(requestUrl);
  if (!url || url.protocol !== "mimessage-asset:") {
    throw new AssetRequestError(400, "Invalid attachment URL");
  }

  const queryPath = url.searchParams.get("path");
  if (queryPath) {
    return queryPath;
  }

  // Preserve the renderer's existing `mimessage-asset:///absolute/path` form.
  // A host is included for defensive compatibility with the two-slash form.
  try {
    return decodeURIComponent(`${url.host ? `/${url.host}` : ""}${url.pathname}`);
  } catch {
    throw new AssetRequestError(400, "Invalid attachment path encoding");
  }
};

type AssetFileFetcher = (url: string, init: RequestInit) => Promise<Response>;

const fetchLocalFile: AssetFileFetcher = async (url, init) => {
  const { net } = await import("electron");
  return net.fetch(url, init);
};

const resolveRendererAssetPath = async (requestUrl: string, rootPath: string) => {
  const url = URL.parse(requestUrl);
  if (!url) {
    throw new AssetRequestError(400, "Invalid renderer URL");
  }
  if (!isBundledRenderer(url)) {
    throw new AssetRequestError(403, "Invalid renderer origin");
  }

  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new AssetRequestError(400, "Invalid renderer path encoding");
  }
  if (pathname.includes("\0")) {
    throw new AssetRequestError(400, "Invalid renderer path");
  }

  const relativePath = pathname.replace(/^\/+/, "") || "index.html";
  return resolveFile(rootPath, path.resolve(rootPath, relativePath), "Renderer asset");
};

function createFileHandler(
  resolvePath: (url: string) => Promise<string>,
  fetchFile: AssetFileFetcher,
  attachment: boolean,
) {
  return async (request: Request) => {
    const { method, headers, url } = request;
    if (method !== "GET" && method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    try {
      const file = pathToFileURL(await resolvePath(url)).href;
      // Preserve Range for media playback. Electron's file protocol may
      // return a body even for HEAD, so close the stream before replying.
      const response = await fetchFile(file, attachment ? { method, headers } : { method: "GET" });
      const head = method === "HEAD";
      const origin = attachment && headers.get("origin");
      const allowOrigin = origin === devOrigin || origin === rendererOrigin;
      if (!head && !allowOrigin) {
        return response;
      }
      if (head) {
        await response.body?.cancel();
      }
      const result = new Response(head ? null : response.body, response);
      if (allowOrigin) {
        result.headers.set("Access-Control-Allow-Origin", origin);
      }
      return result;
    } catch (error) {
      if (error instanceof AssetRequestError) {
        return new Response(error.message, { status: error.status });
      }
      logger.error(`Failed to serve local file: ${String(error)}`);
      return new Response("Unable to read local file", { status: 500 });
    }
  };
}

export const createRendererHandler = (root: string, fetchFile: AssetFileFetcher = fetchLocalFile) =>
  createFileHandler((url) => resolveRendererAssetPath(url, root), fetchFile, false);

export const createAssetHandler = (root = messagesAttachmentsRoot, fetchFile: AssetFileFetcher = fetchLocalFile) =>
  createFileHandler((url) => resolveAttachmentPath(pathFromRequestUrl(url), root), fetchFile, true);

export async function setupRouteHandlers() {
  const { app, protocol } = await import("electron");
  if (!protocol.isProtocolHandled("mimessage-app")) {
    const rendererRoot = path.join(app.getAppPath(), "src", "out");
    protocol.handle("mimessage-app", createRendererHandler(rendererRoot));
  }
  if (!protocol.isProtocolHandled("mimessage-asset")) {
    protocol.handle("mimessage-asset", createAssetHandler());
  }
}
