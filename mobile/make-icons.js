// Dessine l'icône de l'appli (carnet blanc sur fond violet) en PNG, sans bibliothèque : node make-icons.js
const fs = require("fs"), zlib = require("zlib"), path = require("path");
function crc32(buf) { let c, crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); }
function png(size) {
  const px = Buffer.alloc(size * (size * 4 + 1));
  const inRect = (x, y, x0, y0, x1, y1, r) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false;
    const cx = Math.min(Math.max(x, x0 + r), x1 - r), cy = Math.min(Math.max(y, y0 + r), y1 - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  for (let y = 0; y < size; y++) {
    px[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size, i = y * (size * 4 + 1) + 1 + x * 4;
      // fond violet en dégradé
      let r = 109 + (139 - 109) * v, g = 40 + (92 - 40) * v, b = 217 + (246 - 217) * v, a = 255;
      // carnet blanc
      if (inRect(u, v, 0.27, 0.2, 0.73, 0.8, 0.05)) { r = 255; g = 255; b = 255; }
      // reliure
      if (inRect(u, v, 0.27, 0.2, 0.36, 0.8, 0.03)) { r = 221; g = 214; b = 254; }
      // lignes
      for (const ly of [0.37, 0.47, 0.57, 0.67]) if (u > 0.42 && u < 0.66 && Math.abs(v - ly) < 0.014) { r = 167; g = 139; b = 250; }
      // étincelle « malin »
      const dx = u - 0.7, dy = v - 0.24;
      if (Math.abs(dx) * Math.abs(dy) < 0.0006 && Math.abs(dx) < 0.09 && Math.abs(dy) < 0.09) { r = 253; g = 224; b = 71; }
      px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(px, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
for (const s of [180, 192, 512]) fs.writeFileSync(path.join(__dirname, `icon-${s}.png`), png(s));
console.log("icônes faites");
