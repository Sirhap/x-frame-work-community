export function fillSelectionHoles(mask, width, height, maxAreaRatio = 1) {
  return fillEnclosed(mask.slice(), width, height, { maxAreaRatio });
}

/** Automatic edge cleanup precedes the separate fill-holes option. Mutates
 * the scratch mask and reuses the picker's queue; diagonal openings stay open. */
export function closeAutomaticSpecks(mask, width, height, queue) {
  return fillEnclosed(mask, width, height, {
    maxPixels: Math.max(1, Math.round(mask.length * 0.005)),
    diagonal: true,
    queue,
  });
}

function fillEnclosed(result, width, height, { maxAreaRatio, maxPixels, diagonal, queue }) {
  let left = width, top = height, right = -1, bottom = -1, area = 0;
  for (let i = 0; i < result.length; i++) {
    if (!result[i]) continue;
    area++;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (right - left < 2 || bottom - top < 2) return result;

  // 在选区包围盒内逐块查找空白；临时值 2 标记已经遍历的背景。
  const limit = maxPixels ?? area * maxAreaRatio;
  queue ??= new Uint32Array((right - left + 1) * (bottom - top + 1));
  let count;
  function enqueue(i) {
    if (result[i] !== 0) return;
    result[i] = 2;
    queue[count++] = i;
  }
  for (let y = top; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      if (result[y * width + x]) continue;
      count = 0;
      enqueue(y * width + x);
      let open = false;
      for (let j = 0; j < count; j++) {
        const i = queue[j], col = i % width, row = Math.floor(i / width);
        if (col === left || col === right || row === top || row === bottom) open = true;
        if (col > left) enqueue(i - 1);
        if (col < right) enqueue(i + 1);
        if (row > top) enqueue(i - width);
        if (row < bottom) enqueue(i + width);
        if (diagonal) {
          if (row > top && col > left) enqueue(i - width - 1);
          if (row > top && col < right) enqueue(i - width + 1);
          if (row < bottom && col > left) enqueue(i + width - 1);
          if (row < bottom && col < right) enqueue(i + width + 1);
        }
      }
      if (!open && count <= limit) {
        for (let j = 0; j < count; j++) result[queue[j]] = 1;
      }
    }
  }
  for (let i = 0; i < result.length; i++) if (result[i] === 2) result[i] = 0;
  return result;
}
