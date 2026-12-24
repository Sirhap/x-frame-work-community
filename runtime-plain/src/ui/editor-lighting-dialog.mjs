import {
  applyLighting,
  applyShadow,
  buildLightingPlan,
  LIGHT_DEFAULTS,
  NY_BOUNDS,
  PARAM_BOUNDS,
} from "../../../runtime/assets/local-lighting.js";

const fieldNames = {
  nx: "水平位置",
  ny: "垂直位置",
  height: "高度",
  intensity: "强度",
  ambient: "环境光",
  exposure: "曝光",
  relief: "浮雕",
  shadowDistance: "距离",
  shadowBlur: "模糊",
  shadowOpacity: "不透明度",
  shadowFlatten: "压扁",
  shadowAlphaCut: "透明度阈值",
  shadowMinObjectPx: "最小物体面积",
  groundLine: "地面线 (%)",
};

function input(key) {
  const [min, max] = PARAM_BOUNDS[key] ?? NY_BOUNDS;
  const step = key === "groundLine" ? 0.1 : key === "nx" || key === "ny" ? 0.001 : 1;
  return `<label>${fieldNames[key]} <input name="${key}" type="number" required
    value="${LIGHT_DEFAULTS[key]}" min="${min}" max="${max}" step="${step}"></label>`;
}

function color(key, label) {
  const hex = LIGHT_DEFAULTS[key].map((channel) => channel.toString(16).padStart(2, "0")).join("");
  return `<label>${label} <input name="${key}" type="color" value="#${hex}"></label>`;
}

function readPlan(form, source) {
  const config = { canvasW: source.width, canvasH: source.height };
  for (const field of form.elements) {
    if (!field.name || field.disabled) continue;
    const name = "lg" + field.name[0].toUpperCase() + field.name.slice(1);
    if (field.type === "number") config[name] = field.valueAsNumber;
    else if (field.type === "checkbox") config[name] = field.checked;
    else if (field.type === "color")
      config[name] = field.value
        .slice(1)
        .match(/../g)
        .map((v) => parseInt(v, 16));
    else config[name] = field.value;
  }
  return buildLightingPlan(config);
}

/** Yield between scanline groups so a new input or closing the dialog can supersede a large preview. */
async function runPreview(generator, isCurrent) {
  let start = performance.now();
  for (let step = generator.next(); !step.done; step = generator.next()) {
    if (performance.now() - start < 12) continue;
    await new Promise(requestAnimationFrame);
    if (!isCurrent()) return false;
    start = performance.now();
  }
  return isCurrent();
}

/** Lighting uses the active mask. The projected shadow uses the entire layer and may extend beyond it. */
export function openLightingDialog(host, source, mask, commit) {
  const dialog = document.createElement("dialog");
  dialog.className = "fp-lighting";
  dialog.setAttribute("aria-label", "光照与阴影");
  dialog.innerHTML = `<form method="dialog">
    <h3>光照与阴影</h3>
    <div class="fp-light-grid">
      <div>
        <div class="fp-light-stage">
          <canvas aria-label="光照与阴影预览"></canvas>
          <span data-origin aria-hidden="true"></span>
          <span data-ground hidden aria-hidden="true"></span>
        </div>
        <p>拖动画面定位光源，拖动虚线调整手动地面线。</p>
        ${mask ? "<p>光照只作用于选区，阴影按整个图层生成。</p>" : ""}
      </div>
      <div class="fp-light-fields">
        <fieldset><legend>光源</legend>
          ${input("nx")}${input("ny")}${input("height")}
        </fieldset>
        <fieldset><legend><label><input type="checkbox" name="lightEnabled" checked> 光照效果</label></legend>
          ${color("lightColor", "光源颜色")}${input("intensity")}${input("ambient")}${input("exposure")}${input("relief")}
        </fieldset>
        <fieldset><legend><label><input type="checkbox" name="shadowEnabled" checked> 阴影</label></legend>
          <label>阴影类型 <select name="shadowType">
            <option value="silhouette">真实（轮廓投影）</option>
            <option value="ellipse">椭圆（地面阴影）</option>
            <option value="ground">真实（地面投影）</option>
          </select></label>
          ${color("shadowColor", "阴影颜色")}${input("shadowDistance")}${input("shadowBlur")}
          ${input("shadowOpacity")}${input("shadowAlphaCut")}${input("shadowFlatten")}${input("shadowMinObjectPx")}
          <label>地面模式 <select name="groundMode">
            <option value="auto">自动</option><option value="manual">手动</option>
          </select></label>
          ${input("groundLine")}
        </fieldset>
      </div>
    </div>
    <p role="alert" hidden></p>
    <footer><button type="button" data-cancel>取消</button> <button type="reset">重置</button>
      <button type="submit">应用效果</button></footer>
  </form>`;
  const form = dialog.querySelector("form");
  const controls = form.elements;
  const preview = form.querySelector("canvas");
  const stage = form.querySelector(".fp-light-stage");
  const marker = form.querySelector("[data-origin]");
  const ground = form.querySelector("[data-ground]");
  const submit = form.querySelector('[type="submit"]');
  const error = form.querySelector('[role="alert"]');
  const { width, height } = source;
  stage.style.setProperty("--light-aspect", String(width / height));
  preview.width = width;
  preview.height = height;
  const ctx = preview.getContext("2d", { willReadFrequently: true });
  ctx.putImageData(source, 0, 0);
  let revision = 0;
  let pending;
  let request;

  function showField(name, visible) {
    controls[name].disabled = !visible;
    controls[name].parentElement.hidden = !visible;
  }

  function queuePreview() {
    const current = ++revision;
    cancelAnimationFrame(request);
    submit.disabled = true;
    pending = null;
    error.hidden = true;
    const shape = controls.shadowType.value;
    const projected = shape !== "silhouette";
    const manual = projected && controls.groundMode.value === "manual";
    showField("shadowDistance", shape !== "ground");
    for (const key of ["groundMode", "shadowFlatten", "shadowMinObjectPx"]) showField(key, projected);
    showField("groundLine", manual);
    ground.hidden = !manual || !controls.shadowEnabled.checked;
    ground.style.top = controls.groundLine.value + "%";
    marker.style.left = controls.nx.valueAsNumber * 100 + "%";
    marker.style.top = controls.ny.valueAsNumber * 100 + "%";
    if (!form.checkValidity()) return;
    const plan = readPlan(form, source);
    const operations = [];
    if (plan.lightOn) operations.push({ type: "lighting", ...plan.lighting, ...(mask && { mask }) });
    if (plan.shadowOn) {
      operations.push({
        type: "castShadow",
        ...plan.shadow,
        ...(plan.lightOn && { plainUndoWithPrevious: true }),
      });
    }
    if (!operations.length) {
      ctx.putImageData(source, 0, 0);
      return;
    }
    const isCurrent = () => current === revision && dialog.open;
    request = requestAnimationFrame(async () => {
      try {
        let pixels = new ImageData(source.data.slice(), width, height);
        if (plan.lightOn) {
          if (!(await runPreview(applyLighting(pixels, plan.lighting, width, height, mask), isCurrent)))
            return;
          if (plan.shadowOn) {
            // Project replay round-trips each operation through the canvas (premultiplied alpha).
            ctx.putImageData(pixels, 0, 0);
            pixels = ctx.getImageData(0, 0, width, height);
          }
        }
        if (plan.shadowOn && !(await runPreview(applyShadow(pixels, plan.shadow, width, height), isCurrent)))
          return;
        if (!isCurrent()) return;
        ctx.putImageData(pixels, 0, 0);
        pending = { operations, pixels };
        submit.disabled = false;
      } catch (cause) {
        if (!isCurrent()) return;
        error.textContent = "光照预览失败，" + cause.message;
        error.hidden = false;
      }
    });
  }

  let dragGround = false;
  function place(event) {
    const bounds = preview.getBoundingClientRect();
    const ny = (event.clientY - bounds.top) / bounds.height;
    if (dragGround) controls.groundLine.value = (Math.min(1, Math.max(0, ny)) * 100).toFixed(1);
    else {
      const nx = (event.clientX - bounds.left) / bounds.width;
      controls.nx.value = Math.min(NY_BOUNDS[1], Math.max(NY_BOUNDS[0], nx)).toFixed(3);
      controls.ny.value = Math.min(NY_BOUNDS[1], Math.max(NY_BOUNDS[0], ny)).toFixed(3);
    }
    queuePreview();
  }
  stage.onpointerdown = (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    dragGround = event.target === ground;
    stage.setPointerCapture(event.pointerId);
    place(event);
  };
  stage.onpointermove = (event) => {
    if (stage.hasPointerCapture(event.pointerId)) place(event);
  };
  form.oninput = queuePreview;
  form.onreset = () => queueMicrotask(queuePreview);
  form.querySelector("[data-cancel]").onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!pending) return;
    commit(pending.operations, pending.pixels);
    dialog.close();
  };
  dialog.onclose = () => {
    cancelAnimationFrame(request);
    dialog.remove();
  };
  host.appendChild(dialog);
  dialog.showModal();
  queuePreview();
  return dialog;
}
