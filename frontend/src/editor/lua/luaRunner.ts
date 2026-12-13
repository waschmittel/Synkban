import type { LuaFactory } from "wasmoon";
import { formatLuaError } from "./luaErrors";
import {
  LUA_TIMEOUT_MSG,
  evaluateLuaWithFactory,
  hashLuaCode,
  type LuaEvalResult,
} from "./luaEval";

export { hashLuaCode };
export type { LuaEvalResult };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<
  number,
  { resolve: (r: LuaEvalResult) => void; timer: ReturnType<typeof setTimeout> }
>();

let fallbackFactory: LuaFactory | null = null;

/// Resolves every pending run with `error` (the worker is gone).
function failPending(error: string) {
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer);
    pending.delete(id);
    entry.resolve({ output: null, error, values: null });
  }
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL("./luaWorker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<LuaEvalResult & { id: number }>) => {
      const { id, output, error, values } = event.data;
      const entry = pending.get(id);
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.resolve({ output, error, values });
    };
    worker.onerror = (event) => {
      failPending(event.message || "Lua worker error");
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

/// Evaluates `code` in a sandboxed Lua 5.4 Web Worker with a hard timeout
/// (terminating the worker on infinite loops), falling back to an in-process
/// WASM engine in non-Worker environments (Vitest / Node). Errors come back
/// in their saved form (`Line N: …`).
export async function runLua(code: string, timeoutMs = 1500): Promise<LuaEvalResult> {
  const res = await evaluate(code, timeoutMs);
  return { ...res, error: res.error === null ? null : formatLuaError(res.error) };
}

async function evaluate(code: string, timeoutMs: number): Promise<LuaEvalResult> {
  if (typeof Worker === "undefined") {
    if (!fallbackFactory) {
      const { LuaFactory: Factory } = await import("wasmoon");
      fallbackFactory = new Factory();
    }
    return evaluateLuaWithFactory(fallbackFactory, code);
  }

  return new Promise<LuaEvalResult>((resolve) => {
    const w = getWorker();
    const id = nextId++;
    const timer = setTimeout(() => {
      // Kill the worker outright so even tight loops that bypass hooks stop.
      failPending(LUA_TIMEOUT_MSG);
      w.terminate();
      if (worker === w) worker = null;
    }, timeoutMs);

    pending.set(id, { resolve, timer });
    w.postMessage({ id, code });
  });
}
