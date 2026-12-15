// Tiled Meta & WRI tree-canopy loader (2 km x 2 km binary tiles in local metres).

let indexPromise = null;
const tileCache = new Map();

async function loadCanopyIndex() {
  if (!indexPromise) {
    indexPromise = fetch("data/canopy/index.json")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data || !Array.isArray(data.tiles)) return null;
        return { ...data, tileSet: new Set(data.tiles) };
      })
      .catch(() => null);
  }
  return indexPromise;
}

function decodeTile(buffer, tx, ty, tileSize, scale, recordBytes) {
  const view = new DataView(buffer);
  const count = Math.floor(buffer.byteLength / recordBytes);
  const out = new Float32Array(count * 4);
  const x0 = tx * tileSize;
  const y0 = ty * tileSize;
  for (let i = 0; i < count; i++) {
    const off = i * recordBytes;
    const dx = view.getUint16(off, true) * scale;
    const dy = view.getUint16(off + 2, true) * scale;
    const height = view.getUint8(off + 4) * scale;
    const radius = view.getUint8(off + 5) * scale;
    const j = i * 4;
    out[j] = x0 + dx;
    out[j + 1] = y0 + dy;
    out[j + 2] = height;
    out[j + 3] = radius;
  }
  return out;
}

function fetchTile(key, tx, ty, index) {
  if (!tileCache.has(key)) {
    const promise = fetch(`data/canopy/${key}.bin`)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((buf) => (buf ? decodeTile(buf, tx, ty, index.tileSize, index.scale, index.recordBytes) : new Float32Array(0)))
      .catch(() => {
        tileCache.delete(key);
        return new Float32Array(0);
      });
    tileCache.set(key, promise);
  }
  return tileCache.get(key);
}

/**
 * Load all real canopy tiles overlapping the square [cx-radius, cx+radius] x [cy-radius, cy+radius].
 * @param {[number, number]} center
 * @param {number} radius
 * @returns {Promise<{ tiles: Float32Array[], available: boolean }>}
 */
export async function loadCanopyCrowns(center, radius) {
  const index = await loadCanopyIndex();
  if (!index) return { tiles: [], available: false };

  const [cx, cy] = center;
  const s = index.tileSize;
  const tx0 = Math.floor((cx - radius) / s);
  const tx1 = Math.floor((cx + radius) / s);
  const ty0 = Math.floor((cy - radius) / s);
  const ty1 = Math.floor((cy + radius) / s);

  const pending = [];
  for (let tx = tx0; tx <= tx1; tx++) {
    for (let ty = ty0; ty <= ty1; ty++) {
      const key = `${tx}_${ty}`;
      if (index.tileSet.has(key)) pending.push(fetchTile(key, tx, ty, index));
    }
  }

  const tiles = await Promise.all(pending);
  return { tiles, available: true };
}
