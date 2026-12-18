// Stickers: turning pictures (and WhatsApp chat exports) into Teri stickers,
// and loading them for players.
//
// Each sticker is stored twice: a small still thumbnail in stickers/{id}
// (everyone loads these to show the sticker picker) and the full sticker in
// stickerData/{id}, which is only downloaded when someone actually sends it.
// Animated WebP, GIF and APNG files are kept as they are so they keep moving.

export const MAX_FULL_BYTES = 500 * 1024; // WhatsApp's own limit for animated stickers

const readBytes = async (blob, start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer());
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

// ---------------------------------------------------------------- zip files

// Pull every .webp file out of a zip (a WhatsApp "Export chat" with media
// keeps its stickers as .webp; photos are .jpg so they're skipped). Reads
// only the parts of the zip it needs, so a big export is fine.
export async function stickersFromZip(zip) {
  const size = zip.size;
  const tail = await readBytes(zip, Math.max(0, size - 65557), size);
  const tv = new DataView(tail.buffer);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`${zip.name} isn't a zip file Teri can read.`);
  let count = tv.getUint16(eocd + 10, true);
  let cdSize = tv.getUint32(eocd + 12, true);
  let cdOff = tv.getUint32(eocd + 16, true);
  if (cdOff === 0xffffffff || count === 0xffff || cdSize === 0xffffffff) {
    // Very large zips use the ZIP64 format; its locator sits just before the end record.
    const loc = eocd - 20;
    if (loc < 0 || tv.getUint32(loc, true) !== 0x07064b50) throw new Error(`${zip.name} is too large to read.`);
    const z64 = Number(tv.getBigUint64(loc + 8, true));
    const zv = new DataView((await readBytes(zip, z64, z64 + 56)).buffer);
    count = Number(zv.getBigUint64(32, true));
    cdSize = Number(zv.getBigUint64(40, true));
    cdOff = Number(zv.getBigUint64(48, true));
  }
  const cd = await readBytes(zip, cdOff, cdOff + cdSize);
  const dv = new DataView(cd.buffer);
  const files = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.length; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    let csize = dv.getUint32(p + 20, true);
    let usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    let localOff = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(cd.subarray(p + 46, p + 46 + nameLen));
    if (csize === 0xffffffff || usize === 0xffffffff || localOff === 0xffffffff) {
      for (let e = p + 46 + nameLen, end = e + extraLen; e + 4 <= end;) {
        const id = dv.getUint16(e, true);
        const len = dv.getUint16(e + 2, true);
        if (id === 1) {
          let q = e + 4;
          if (usize === 0xffffffff) { usize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(q, true)); q += 8; }
          if (localOff === 0xffffffff) localOff = Number(dv.getBigUint64(q, true));
          break;
        }
        e += 4 + len;
      }
    }
    p += 46 + nameLen + extraLen + commentLen;
    const base = name.split('/').pop();
    if (!/\.webp$/i.test(base) || base.startsWith('._') || usize > 4 * MAX_FULL_BYTES) continue;
    const lv = new DataView((await readBytes(zip, localOff, localOff + 30)).buffer);
    if (lv.getUint32(0, true) !== 0x04034b50) continue;
    const start = localOff + 30 + lv.getUint16(26, true) + lv.getUint16(28, true);
    const raw = zip.slice(start, start + csize);
    let blob;
    if (method === 0) blob = raw;
    else if (method === 8 && typeof DecompressionStream !== 'undefined') {
      blob = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
    } else continue;
    files.push(new File([blob], base, { type: 'image/webp' }));
  }
  return files;
}

export const isZip = (file) => /\.zip$/i.test(file.name) || /zip/.test(file.type);

// ---------------------------------------------------------------- pictures

function sniff(head) {
  const at = (i, s) => [...s].every((ch, k) => head[i + k] === ch.charCodeAt(0));
  if (at(0, 'RIFF') && at(8, 'WEBP')) return { mime: 'image/webp', animated: at(12, 'VP8X') && (head[20] & 0x02) !== 0 };
  if (at(0, 'GIF8')) return { mime: 'image/gif', animated: new TextDecoder().decode(head).includes('NETSCAPE2.0') };
  if (head[0] === 0x89 && at(1, 'PNG')) {
    const text = new TextDecoder('latin1').decode(head);
    const actl = text.indexOf('acTL');
    return { mime: 'image/png', animated: actl > 0 && actl < text.indexOf('IDAT') };
  }
  if (head[0] === 0xff && head[1] === 0xd8) return { mime: 'image/jpeg', animated: false };
  return { mime: '', animated: false };
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('this browser can\'t open that picture')); };
    img.src = url;
  });
}

// A still picture no bigger than `max` pixels, as compact as the browser can make it.
function still(img, max, limit) {
  for (let m = max; m >= 48; m = Math.round(m * 0.75)) {
    const scale = Math.min(1, m / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    let data = c.toDataURL('image/webp', 0.85);
    if (!data.startsWith('data:image/webp')) data = c.toDataURL('image/png');
    if (data.length <= limit) return data;
  }
  throw new Error('the picture is too detailed');
}

const toDataURL = (blob) => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => resolve(fr.result);
  fr.onerror = () => reject(new Error('could not read the file'));
  fr.readAsDataURL(blob);
});

// -> { name, hash, animated, tooBigToMove, thumb, full }
export async function makeSticker(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { mime, animated } = sniff(bytes.subarray(0, 256 * 1024));
  const hash = hex(await crypto.subtle.digest('SHA-256', bytes)).slice(0, 24);
  const img = await loadImage(new Blob([bytes], { type: mime || file.type }));
  const thumb = still(img, 96, 40000);
  let full;
  let keptMoving = false;
  if (animated && bytes.length <= MAX_FULL_BYTES) {
    full = await toDataURL(new Blob([bytes], { type: mime }));
    keptMoving = true;
  } else {
    full = still(img, 256, 300000);
  }
  return {
    name: /STICKER|^Pasted/i.test(file.name) ? 'Sticker' : file.name.replace(/\.[^.]+$/, '').slice(0, 30) || 'Sticker',
    hash,
    animated: keptMoving,
    tooBigToMove: animated && !keptMoving,
    thumb,
    full,
  };
}

// ---------------------------------------------------------------- players

const fullCache = new Map();
const loading = new Map();

export const cachedFull = (id) => fullCache.get(id) || null;

// Fetch a sticker's full picture once, then reuse it.
export function loadFull(net, id) {
  if (fullCache.has(id)) return Promise.resolve(fullCache.get(id));
  if (!loading.has(id)) {
    loading.set(id, net.get(`stickerData/${id}`).then((data) => {
      if (data) fullCache.set(id, data);
      loading.delete(id);
      return data || null;
    }).catch(() => { loading.delete(id); return null; }));
  }
  return loading.get(id);
}
