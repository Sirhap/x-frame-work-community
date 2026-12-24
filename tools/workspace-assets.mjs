import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const runtime = join(project, "runtime");
const assetEntries = {
  "local-fit-geometry.js": "rebuild/src/fit-geometry.js",
  "local-flood-fill.js": "tools/local-flood-fill-entry.mjs",
  "local-frame-name-template.js": "rebuild/wiring/adapters/frame-name-template.js",
  "local-frame.js": "tools/local-frame-entry.mjs",
  "local-lighting.js": "tools/local-lighting-entry.js",
  "local-loop-candidates.js": "rebuild/src/loop-candidates.js",
  "local-zopfli-level.js": "rebuild/src/zopfli-level.js",
};
const vendorFiles = ["mediabunny-1.55.2.min.mjs", "gifsicle-wasm-browser-1.5.19-gifsicle.min.js"];

/** Resolve runtime imports to documented source entries or unmodified vendor files. */
function sourceWorkspacePlugin(atlas) {
  const assets = join(runtime, "assets");
  const vendor = join(runtime, "static/vendor");
  return {
    name: "source-workspace",
    setup(bundle) {
      bundle.onResolve({ filter: /(?:^|\/)(?:assets|static)\// }, ({ path, resolveDir }) => {
        const absolute = path.startsWith("/runtime/")
          ? join(runtime, path.slice("/runtime/".length))
          : path.startsWith("/static/vendor/")
            ? join(vendor, basename(path))
            : resolve(resolveDir, path);
        const name = basename(absolute);
        if (dirname(absolute) === vendor) {
          if (!vendorFiles.includes(name))
            return { errors: [{ text: `No packaged vendor file for ${name}` }] };
          return { path: `/static/vendor/${name}`, external: true };
        }
        if (dirname(absolute) === assets) {
          if (name === "local-independent-atlas.js")
            return { path: name, namespace: "framepacker-generated" };
          if (Object.hasOwn(assetEntries, name)) return { path: join(project, assetEntries[name]) };
          return { errors: [{ text: `No source entry for runtime asset ${name}` }] };
        }
        return undefined;
      });
      bundle.onLoad(
        { filter: /^local-independent-atlas\.js$/, namespace: "framepacker-generated" },
        async () => ({
          contents: await readFile(atlas, "utf8"),
          loader: "js",
        }),
      );
    },
  };
}

export {sourceWorkspacePlugin};
