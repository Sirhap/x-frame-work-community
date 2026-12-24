const staticWasmDirectory = "/static/wasm";
const workerScript = staticWasmDirectory + "/zopfli-worker.js";
const zopfliScript = staticWasmDirectory + "/zopfli-lib.js";
const zopfliBinary = staticWasmDirectory + "/libzopfli-1b9fd611.wasm";
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function readWasm(log) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(zopfliBinary);
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${zopfliBinary}`);
      return await response.arrayBuffer();
    } catch (error) {
      lastError = error;
      log(`[png-zopfli] wasm fetch attempt ${attempt}/3 failed:`, error.message);
      if (attempt < 3) await pause(500 * 2 ** (attempt - 1));
    }
  }
  throw new Error("Failed to fetch libzopfli wasm after 3 attempts", { cause: lastError });
}

async function loadMainThreadZopfli(log) {
  const wasmBinary = await readWasm(log);
  const module = (window.Module ??= {});
  Object.assign(module, { wasmBinary, noInitialRun: true });
  let timer;
  const script = document.createElement("script");
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("zopfli WASM initialization timeout (10s)")), 10_000);
      module.onRuntimeInitialized = resolve;
      script.src = zopfliScript;
      script.onerror = () => reject(new Error("Failed to load zopfli-lib.js"));
      document.head.append(script);
    });
    for (const name of [
      "_compress",
      "_createZopfliJsOutput",
      "_malloc",
      "_deallocate",
      "_getBuffer",
      "_getBufferSize",
    ]) {
      if (typeof module[name] !== "function")
        throw new Error("zopfli C exports not found on Module after init");
    }
    return module;
  } finally {
    clearTimeout(timer);
    script.remove();
  }
}

function compressWithWasm(module, bytes, iterations) {
  let input;
  let output;
  let outputBuffer;
  try {
    input = module._malloc(bytes.length);
    module.HEAPU8.set(bytes, input);
    output = module._createZopfliJsOutput();
    module._compress(input, bytes.length, output, 1, 0, 0, iterations, 1, 15);
    outputBuffer = module._getBuffer(output);
    return module.HEAPU8.slice(outputBuffer, outputBuffer + module._getBufferSize(output));
  } finally {
    if (outputBuffer === undefined && output != null) {
      try {
        outputBuffer = module._getBuffer(output);
      } catch {}
    }
    // Release both allocations even if a previous release fails.
    for (const pointer of [outputBuffer, output, input]) {
      if (pointer == null) continue;
      try {
        module._deallocate(pointer);
      } catch {}
    }
  }
}

/** Recompress one zlib stream in the same-origin worker, with a main-thread fallback. */
export function createZlibRecompressor(log) {
  let workerPromise;
  let workerUnavailable = false;
  let mainThreadModule;
  const pending = new Map();
  let nextId = 0;

  function stopWorker(worker, reason) {
    workerUnavailable = true;
    worker.terminate();
    for (const request of pending.values()) request.reject(reason);
    pending.clear();
  }

  function getWorker() {
    if (workerUnavailable) return null;
    workerPromise ??= (async () => {
      const worker = new Worker(workerScript);
      let timer;
      try {
        await new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error("Worker init timeout (5s)")), 5000);
          worker.onmessage = ({ data }) => {
            if (data?.type === "init-done") resolve();
            if (data?.type !== "result") return;
            const request = pending.get(data.id);
            if (!request) return;
            if (data.error) request.reject(new Error(data.error));
            else request.resolve(data.result == null ? null : new Uint8Array(data.result));
          };
          worker.onerror = (event) => {
            const error = new Error(event.message || "PNG compression worker failed");
            stopWorker(worker, error);
            reject(error);
          };
          worker.postMessage({
            type: "init",
            zopfliLibUrl: new URL(zopfliScript, location.origin).href,
            zopfliWasmUrl: new URL(zopfliBinary, location.origin).href,
          });
        });
        return worker;
      } catch (error) {
        stopWorker(worker, error);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    })().catch((error) => {
      workerUnavailable = true;
      log("[png-zopfli] Worker unavailable, falling back to main thread:", error.message);
      return null;
    });
    return workerPromise;
  }

  async function compressInWorker(worker, bytes, config, signal) {
    if (signal?.aborted) return null;
    const id = ++nextId;
    const buffer = bytes.slice().buffer;
    let timer;
    let abort;
    try {
      return await new Promise((resolve, reject) => {
        abort = () => resolve(null);
        signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(() => resolve(null), 600_000);
        pending.set(id, { resolve, reject });
        worker.postMessage({ type: "compress", id, buffer, config }, [buffer]);
      });
    } finally {
      clearTimeout(timer);
      pending.delete(id);
      signal?.removeEventListener("abort", abort);
    }
  }

  return async (bytes, config, signal) => {
    const worker = await getWorker();
    if (signal?.aborted) return null;
    if (worker) {
      try {
        return await compressInWorker(worker, bytes, config, signal);
      } catch (error) {
        log("[png-zopfli] Worker path failed, falling back to main thread:", error.message);
      }
    }
    if (signal?.aborted) return null;
    try {
      if (!window.pako) return null;
      const raw = window.pako.inflate(bytes);
      if (!raw.length) return null;
      if (config.engine === "pako") {
        const result = window.pako.deflate(raw, { level: config.deflateLevel });
        return result?.length > 0 && result.length < bytes.length ? result : null;
      }
      if (config.engine !== "zopfli") return null;
      mainThreadModule ??= loadMainThreadZopfli(log).catch((error) => {
        mainThreadModule = null;
        throw error;
      });
      const module = await mainThreadModule;
      if (signal?.aborted) return null;
      const result = compressWithWasm(module, raw, config.iterations);
      return result.length > 0 && result.length < bytes.length ? result : null;
    } catch (error) {
      log("[png-zopfli] zlib recompression failed:", error.message);
      return null;
    }
  };
}
