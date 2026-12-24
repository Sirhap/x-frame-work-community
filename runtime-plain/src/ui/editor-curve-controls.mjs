import { buildCurveLut } from "../../../runtime/runtime/editor-tonal-adjustments.mjs";

const identity = [
  { x: 0, y: 0 },
  { x: 255, y: 255 },
];
const clampByte = (value) => Math.min(255, Math.max(0, Math.round(value)));

/** Edit one channel at a time. Omitted channels remain unchanged on replay. */
export function createCurveControls(host, onChange) {
  host.innerHTML = `
    <label>曲线通道<select>
      <option value="rgb">RGB</option><option value="r">红</option>
      <option value="g">绿</option><option value="b">蓝</option>
      <option value="l">亮度</option><option value="a">透明度</option>
    </select></label>
    <button type="button">重置当前通道</button>
    <canvas aria-label="曲线编辑区" width="256" height="256"
      style="display:block;width:256px;max-width:100%;height:auto;touch-action:none;cursor:crosshair"></canvas>
    <output style="display:block;min-height:1.5em"></output><p>点击添加，拖动调整，双击删除中间点</p>`;
  const select = host.querySelector("select");
  const graph = host.querySelector("canvas");
  const output = host.querySelector("output");
  const ctx = graph.getContext("2d");
  const channels = {};
  const points = () => channels[select.value] ?? identity;
  let drag = null;
  let hovered = -1;
  let lut;

  function draw() {
    const anchors = points();
    lut = buildCurveLut(anchors);
    ctx.fillStyle = "#2a2a2a";
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = "#3a3a3a";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 64.5; i < 256; i += 64) {
      ctx.moveTo(i, 0);
      ctx.lineTo(i, 256);
      ctx.moveTo(0, i);
      ctx.lineTo(256, i);
    }
    ctx.stroke();
    ctx.strokeStyle = "#555";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(0, 255);
    ctx.lineTo(255, 0);
    ctx.stroke();
    ctx.setLineDash([]);
    if (anchors === identity) return;
    ctx.strokeStyle = "#4a9eff";
    ctx.lineWidth = 2;
    ctx.beginPath();
    lut.forEach((value, x) => ctx.lineTo(x, 255 - value));
    ctx.stroke();
    anchors.forEach(({ x, y }, index) => {
      const endpoint = index === 0 || index === anchors.length - 1;
      const radius = endpoint ? 5 : 4;
      ctx.fillStyle = index === hovered || index === drag?.index ? "white" : "#bbb";
      ctx.beginPath();
      ctx.arc(x, 255 - y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = endpoint ? "#ff8844" : "#4a9eff";
      ctx.beginPath();
      ctx.arc(x, 255 - y, radius - 2, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  function update(anchors) {
    if (anchors.length === 2 && anchors[0].y === 0 && anchors[1].y === 255) delete channels[select.value];
    else channels[select.value] = anchors;
    draw();
    onChange();
  }
  function position(event) {
    const rect = graph.getBoundingClientRect();
    return {
      x: clampByte(((event.clientX - rect.left) * 256) / rect.width),
      y: 255 - clampByte(((event.clientY - rect.top) * 256) / rect.height),
    };
  }
  function hit(point) {
    if (!channels[select.value]) return -1;
    // Hit tolerance is measured on screen even when a narrow dialog scales down the canvas.
    const rect = graph.getBoundingClientRect();
    return points().findIndex(
      ({ x, y }) => Math.hypot(((point.x - x) * rect.width) / 256, ((point.y - y) * rect.height) / 256) <= 8,
    );
  }
  function readout({ x }) {
    output.value = `输入 ${x}　输出 ${lut[x]}`;
  }
  graph.onpointerdown = (event) => {
    if (event.button !== 0 || drag) return;
    const point = position(event);
    let index = hit(point);
    const anchors = points().slice();
    if (index < 0) {
      if (anchors.length >= 16 || anchors.some((anchor) => anchor.x === point.x)) return;
      index = anchors.findIndex((anchor) => anchor.x > point.x);
      anchors.splice(index, 0, point);
      update(anchors);
    }
    readout(anchors[index]);
    drag = { index, pointerId: event.pointerId };
    graph.setPointerCapture(event.pointerId);
  };
  graph.onpointermove = (event) => {
    const point = position(event);
    if (!drag) {
      const index = hit(point);
      if (index !== hovered) {
        hovered = index;
        draw();
      }
      return readout(point);
    }
    if (drag.pointerId !== event.pointerId) return;
    const { index } = drag;
    const anchors = points().slice();
    // Fixed input endpoints cover the whole lookup table; interior inputs cannot cross.
    point.x =
      index === 0 || index === anchors.length - 1
        ? anchors[index].x
        : Math.max(anchors[index - 1].x + 1, Math.min(anchors[index + 1].x - 1, point.x));
    if (anchors[index].x === point.x && anchors[index].y === point.y) return;
    anchors[index] = point;
    update(anchors);
    readout(point);
  };
  graph.onlostpointercapture = () => {
    drag = null;
    draw();
  };
  graph.onpointerleave = () => {
    hovered = -1;
    output.value = "";
    draw();
  };
  graph.ondblclick = (event) => {
    const index = hit(position(event));
    if (index > 0 && index < points().length - 1) {
      hovered = -1;
      update(points().filter((_, i) => i !== index));
      readout(position(event));
    }
  };
  select.onchange = () => {
    output.value = "";
    draw();
  };
  host.querySelector("button").onclick = () => {
    output.value = "";
    update(identity);
  };
  draw();
  return {
    channels,
    reset() {
      for (const key of Object.keys(channels)) delete channels[key];
      output.value = "";
      draw();
    },
  };
}
