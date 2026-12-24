import { build, context } from "esbuild";
import { cp, copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildIndependentAtlas } from "./build-independent-atlas.mjs";
import { sourceWorkspacePlugin } from "./workspace-assets.mjs";
import { workspaceTemplates } from "./workspace-templates.mjs";
import { workbenchModuleWorkers } from "./workbench-worker-assets.mjs";

const temp = await mkdtemp(join(tmpdir(), "x-frame-"));
const out = "dist";
const ui = "runtime-plain/src/ui";
try {
  const atlas = join(temp, "atlas.mjs");
  await buildIndependentAtlas({ repo: process.cwd(), output: atlas });
  const templates = await workspaceTemplates(ui);
  const entries = [
    { source: ui + "/next-page.mjs", url: ui + "/next-page.mjs" },
    ...workbenchModuleWorkers,
  ];
  for (const { source, url } of entries) {
    await build({
      entryPoints: [source],
      outfile: join(out, url),
      format: "esm",
      bundle: true,
      charset: "utf8",
      define: { __FP_WORKSPACE_TEMPLATES__: JSON.stringify(templates) },
      plugins: [sourceWorkspacePlugin(atlas)],
    });
  }
  await cp("landing", join(out, "landing"), { recursive: true });
  const editorRoute = join(out, "pages/video-to-frames/video-to-frames");
  await mkdir(editorRoute, { recursive: true });
  await copyFile("runtime-plain/next.html", join(editorRoute, "index.html"));
  await copyFile("runtime-plain/next.html", join(out, "index.html"));
  await cp("runtime-plain/styles", join(out, "runtime-plain/styles"), {
    recursive: true,
  });
  await cp("runtime/static", join(out, "static"), { recursive: true });
  await copyFile(
    "node_modules/mediabunny/dist/bundles/mediabunny.min.mjs",
    join(out, "static/vendor/mediabunny-1.55.2.min.mjs"),
  );
  await copyFile(
    "node_modules/gifsicle-wasm-browser/dist/gifsicle.min.js",
    join(out, "static/vendor/gifsicle-wasm-browser-1.5.19-gifsicle.min.js"),
  );
  await copyFile("LICENSE", join(out, "LICENSE.txt"));
} finally {
  await rm(temp, { recursive: true, force: true });
}
if (process.argv.includes("--serve")) {
  const server = await context({ write: false });
  const { port } = await server.serve({
    servedir: out,
    host: "127.0.0.1",
    port: Number(process.env.PORT || 4173),
  });
  console.log("http://127.0.0.1:" + port);
}
