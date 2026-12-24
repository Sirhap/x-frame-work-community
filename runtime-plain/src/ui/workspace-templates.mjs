// Built releases stamp these snippets into their JS bundle. No separate network
// trip at page transitions, and JS and HTML always belong to the same release.
const bundled = typeof __FP_WORKSPACE_TEMPLATES__ === "undefined" ? null : __FP_WORKSPACE_TEMPLATES__;
const pending = new Map();

// The direct-source developer server still serves HTML files. Coalesce concurrent
// requests, remember successes for this page, and allow retry after any failure.
export function loadTemplate(name) {
  if (bundled && Object.hasOwn(bundled, name)) return Promise.resolve(bundled[name]);
  if (!pending.has(name)) {
    const result = fetch("/runtime-plain/src/ui/" + name, { cache: "no-cache" })
      .then((response) => {
        if (!response.ok) throw new Error(`模板加载失败: ${name} (${response.status})`);
        return response.text();
      })
      .catch((error) => {
        pending.delete(name);
        throw error;
      });
    pending.set(name, result);
  }
  return pending.get(name);
}
