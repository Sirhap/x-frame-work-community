// Source paths and served URLs are intentionally shared by the two build routes.
export const workbenchModuleWorkers = [
  {
    source: "runtime/runtime/organizer-loop-worker.mjs",
    url: "runtime/organizer-loop-worker.mjs",
    local: "runtime/runtime/organizer-loop-worker.mjs",
  },
  {
    source: "runtime-plain/src/ui/editor-adjustment-worker.mjs",
    url: "runtime-plain/src/ui/editor-adjustment-worker.mjs",
    local: "runtime-plain/src/ui/editor-adjustment-worker.mjs",
  },
];
