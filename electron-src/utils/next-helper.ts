import { once } from "node:events";
import { createServer } from "node:http";
import path from "node:path";
import { app } from "electron";
import { devServerPort } from "./routes";

export default async function prepareNext() {
  // Next is external to the packaged app and only available in development.
  const { default: next } = await import("next");
  const renderer = next({ dev: true, dir: path.resolve(__dirname, "../../src"), quiet: true });
  const server = createServer(renderer.getRequestHandler());
  try {
    await renderer.prepare();
    server.listen(devServerPort, "localhost");
    await once(server, "listening");
  } catch (error) {
    server.close();
    await renderer.close();
    throw error;
  }
  app.once("before-quit", () => server.close());
}
