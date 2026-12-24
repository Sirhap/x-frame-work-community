const localGifsicle = "/static/vendor/gifsicle-wasm-browser-1.5.19-gifsicle.min.js";

export class GifCompressError extends Error {
  constructor(message, cause) {
    super(message, { cause });
    this.name = "GifCompressError";
  }
}

async function loadGifsicle(urls, signal) {
  let error;
  for (const url of urls) {
    signal?.throwIfAborted();
    try {
      const module = await import(url);
      return module.default;
    } catch (loadError) {
      error = loadError;
    }
  }
  throw new GifCompressError("Unable to load Gifsicle", error);
}

/** Optimize the GIF with the locally bundled Gifsicle worker. */
export async function compressGifWithGifsicle(blob, options = {}) {
  const { lossy, cdnUrls, abortSignal, onProgress, wasmInitialMemory } = options;
  if (!(typeof lossy === "number" && lossy > 0)) {
    throw new GifCompressError(`Invalid GIF compression strength ${lossy}`);
  }
  try {
    const gifsicle = await loadGifsicle(cdnUrls?.length ? cdnUrls : [localGifsicle], abortSignal);
    abortSignal?.throwIfAborted();
    onProgress?.(0);
    const runOptions = {
      input: [{ file: blob, name: "input.gif" }],
      command: [`--lossy=${lossy} -O3 input.gif -o /out/output.gif`],
      onProgress: (progress) => onProgress?.(progress),
    };
    if (typeof wasmInitialMemory === "number" && wasmInitialMemory > 0) {
      runOptions.INITIAL_MEMORY = wasmInitialMemory;
    }
    const [output] = (await gifsicle.run(runOptions)) ?? [];
    abortSignal?.throwIfAborted();
    if (!(output instanceof File)) throw new GifCompressError("Gifsicle returned no output file");
    onProgress?.(1);
    return new Blob([output], { type: blob.type || "image/gif" });
  } catch (error) {
    if (error instanceof GifCompressError) throw error;
    throw new GifCompressError("Gifsicle compression failed", error);
  }
}
