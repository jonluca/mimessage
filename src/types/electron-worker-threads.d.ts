// The package exposes declarations through its CommonJS entry only.
// These are the APIs used by the bundled Electron workers.
declare module "electron-worker-threads" {
  export class Worker {
    constructor(path: string, options?: { asar?: boolean });
  }

  type AsyncMethod = (...args: never[]) => Promise<unknown>;
  export type ModuleThread<T> = { [K in keyof T as T[K] extends AsyncMethod ? K : never]: T[K] };
  export function spawn<T>(worker: Worker): Promise<ModuleThread<T>>;
  export const Thread: {
    terminate(thread: Record<string, AsyncMethod>): Promise<void>;
  };
}

declare module "electron-worker-threads/worker" {
  // The runtime exposes only the object's own function-valued properties.
  export function expose(module: object): void;
}
