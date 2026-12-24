import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Explicit allowlist: never publish test files, local experiments or arbitrary HTML.
const names = [
  "page.template.html", "step1-empty.html", "step1-imported.html",
  "page2.template.html", "step2.template.html", "cell.template.html",
  "page4.template.html", "step2-organize.template.html", "organize-cell.template.html",
  "organize-add-cell.template.html", "organize-marker.template.html",
  "page3.template.html", "step3.template.html", "editor-overlay.template.html",
];

export async function workspaceTemplates(uiDirectory) {
  const inputs = await Promise.all(names.map(async (name) =>
    [name, await readFile(join(uiDirectory, name), "utf8")]));
  return Object.fromEntries(inputs);
}
