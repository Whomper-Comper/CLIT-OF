import { crc32, deflateSync } from "node:zlib";

export interface RatingGraphPoint { at: string | number; rating: number }

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MARKER_OFFSETS: readonly [number, number][] = (() => {
  const offsets: [number, number][] = [];
  for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) if (dx * dx + dy * dy <= 10) offsets.push([dx, dy]);
  return offsets;
})();

/** A small dependency-free PNG, so Discord can display a real line chart as an attachment. */
export function eloLineGraph(values: RatingGraphPoint[]): Buffer | null {
  const points = values.map((point) => ({ at: typeof point.at === "number" ? point.at : Date.parse(point.at), rating: point.rating }))
    .filter((point) => Number.isFinite(point.at) && Number.isFinite(point.rating)).sort((a, b) => a.at - b.at);
  if (!points.length) return null;
  const width = 900, height = 380, left = 92, right = 34, top = 40, bottom = 68;
  const pixels = Buffer.alloc(width * height * 3);
  const background = [22, 27, 38], grid = [58, 68, 87], text = [203, 213, 225], line = [96, 165, 250];
  for (let offset = 0; offset < pixels.length; offset += 3) { pixels[offset] = background[0]; pixels[offset + 1] = background[1]; pixels[offset + 2] = background[2]; }
  const pixelInt = (ix: number, iy: number, color: number[]) => {
    if (ix < 0 || iy < 0 || ix >= width || iy >= height) return;
    const offset = (iy * width + ix) * 3;
    pixels[offset] = color[0]; pixels[offset + 1] = color[1]; pixels[offset + 2] = color[2];
  };
  const pixel = (x: number, y: number, color: number[]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const offset = (Math.round(y) * width + Math.round(x)) * 3;
    pixels[offset] = color[0]; pixels[offset + 1] = color[1]; pixels[offset + 2] = color[2];
  };
  const drawLine = (x0: number, y0: number, x1: number, y1: number, color: number[], thick = false) => {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1, dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
    let error = dx + dy;
    for (;;) {
      pixelInt(x0, y0, color); if (thick) { pixelInt(x0, y0 + 1, color); pixelInt(x0 + 1, y0, color); }
      if (x0 === x1 && y0 === y1) break;
      const twice = 2 * error;
      if (twice >= dy) { error += dy; x0 += sx; }
      if (twice <= dx) { error += dx; y0 += sy; }
    }
  };
  const write = (value: string, x: number, y: number, scale = 2) => {
    for (const char of value.toUpperCase()) {
      const glyph = font[char] ?? font[" "];
      glyph.forEach((row, iy) => [...row].forEach((cell, ix) => { if (cell === "1") for (let a = 0; a < scale; a++) for (let b = 0; b < scale; b++) pixel(x + ix * scale + a, y + iy * scale + b, text); }));
      x += 6 * scale;
    }
  };
  let minimum = points[0].rating, maximum = points[0].rating;
  for (let index = 1; index < points.length; index++) {
    const rating = points[index].rating;
    if (rating < minimum) minimum = rating;
    if (rating > maximum) maximum = rating;
  }
  const margin = Math.max(10, (maximum - minimum) * 0.12);
  minimum = Math.floor(minimum - margin); maximum = Math.ceil(maximum + margin);
  const first = points[0].at, last = points[points.length - 1].at;
  const x = (time: number) => last === first ? (left + width - right) / 2 : left + (time - first) / (last - first) * (width - left - right);
  const y = (rating: number) => height - bottom - (rating - minimum) / (maximum - minimum) * (height - top - bottom);
  for (let index = 0; index <= 4; index++) {
    const rating = minimum + (maximum - minimum) * index / 4, at = y(rating);
    drawLine(left, at, width - right, at, grid);
    const label = Math.round(rating).toString(); write(label, left - label.length * 12 - 14, at - 6);
  }
  drawLine(left, top, left, height - bottom, text); drawLine(left, height - bottom, width - right, height - bottom, text);
  write("ELO", left, 12); write("UTC", width - right - 36, 12);
  const date = (time: number) => new Date(time).toISOString().slice(0, 10);
  write(date(first), left, height - bottom + 16);
  if (last !== first) write(date(last), width - right - 120, height - bottom + 16);
  if (last - first < 48 * 3_600_000) {
    const time = (at: number) => new Date(at).toISOString().slice(11,16);
    write(time(first),left,height-bottom+36);
    if (last !== first) write(time(last),width-right-60,height-bottom+36);
  }
  const dense = points.length > 2 * (width - left - right);
  // Dense histories can retrace the same thick segment many times per column.
  // Only identical ordered endpoints are interchangeable: reversing Bresenham
  // endpoints can change its tie pixels. Up to two observations per column, keep
  // the original loop: sets cost more when rounded segments rarely repeat.
  if (dense) {
    const segments = new Set<number>();
    let x0 = Math.round(x(points[0].at)), y0 = Math.round(y(points[0].rating));
    for (let index = 1; index < points.length; index++) {
      const x1 = Math.round(x(points[index].at)), y1 = Math.round(y(points[index].rating));
      // Plot endpoints lie inside the image: x * height + y encodes one point.
      // The ordered pair is below (900 * 380)^2, safely exact below 2^53.
      const key = (x0 * height + y0) * (width * height) + x1 * height + y1;
      if (!segments.has(key)) {
        segments.add(key);
        drawLine(x0, y0, x1, y1, line, true);
      }
      x0 = x1; y0 = y1;
    }
  } else {
    let px0 = x(points[0].at), py0 = y(points[0].rating);
    for (let index = 1; index < points.length; index++) {
      const px1 = x(points[index].at), py1 = y(points[index].rating);
      drawLine(px0, py0, px1, py1, line, true);
      px0 = px1; py0 = py1;
    }
  }
  // Keep marker coordinates unrounded until pixel(): round(center + offset)
  // can differ from round(center) + offset at floating-point half-pixel edges.
  // For dense histories, non-boundary integer centers safely share identical rounded disks.
  const drawnCenters = dense ? new Uint8Array(width * height) : null;
  let lastPx = NaN, lastPy = NaN;
  for (const point of points) {
    const px = x(point.at), py = y(point.rating);
    if (dense) {
      if (px === lastPx && py === lastPy) continue;
      lastPx = px; lastPy = py;
      const rx = Math.round(px), ry = Math.round(py);
      if (rx >= 0 && rx < width && ry >= 0 && ry < height && Math.abs(px - rx) < 0.49 && Math.abs(py - ry) < 0.49) {
        const idx = ry * width + rx;
        if (drawnCenters![idx]) continue;
        drawnCenters![idx] = 1;
      }
    }
    for (const [dx, dy] of MARKER_OFFSETS) pixel(px + dx, py + dy, line);
  }
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let row = 0; row < height; row++) pixels.copy(rows, row * (width * 3 + 1) + 1, row * width * 3, (row + 1) * width * 3);
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([PNG_SIGNATURE, chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), IEND_CHUNK]);
}

function chunk(type: string, data: Buffer): Buffer {
  const result = Buffer.allocUnsafe(data.length + 12);
  result.writeUInt32BE(data.length, 0);
  result.write(type, 4, 4, "ascii");
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, data.length + 8)) >>> 0, data.length + 8);
  return result;
}
const IEND_CHUNK = chunk("IEND", Buffer.alloc(0));

const font: Record<string, string[]> = {
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "10000", "11110", "00001", "00001", "11110"],
  "6": ["01110", "10000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
  "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  "U": ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  "C": ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
};
