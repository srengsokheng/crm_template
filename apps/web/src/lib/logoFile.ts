/** The browser reads far more kinds of pictures than a PDF can hold, so the logo is made ready here, before it is sent. */
const MAX = { width: 800, height: 320 }; // sharp when printed about 8 cm wide
const WORK = 1600;
const MAX_FILE = 10 * 1024 * 1024, MAX_PNG = 400_000; // the server takes up to 500 KB

const load = (file: File) => new Promise<HTMLImageElement>((ok, fail) => {
  const unreadable = () => fail(new Error('This file isn’t a picture that can be read. Use a PNG, JPG, WebP or SVG file.'));
  const reader = new FileReader(), img = new Image();
  reader.onerror = unreadable; img.onerror = unreadable;
  img.onload = () => ok(img);
  reader.onload = () => { img.src = reader.result as string; };
  reader.readAsDataURL(file);
});

function canvas(width: number, height: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(width)); c.height = Math.max(1, Math.round(height));
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  return { c, g };
}

/** The part with something on it: clear and white edges would only make the logo smaller. */
function inked(g: CanvasRenderingContext2D, width: number, height: number) {
  const { data } = g.getImageData(0, 0, width, height);
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (data[i + 3] < 8 || Math.min(data[i], data[i + 1], data[i + 2]) > 250) continue;
    if (x < left) left = x; if (x > right) right = x; if (y < top) top = y; if (y > bottom) bottom = y;
  }
  return right < 0 ? { left: 0, top: 0, width, height } : { left, top, width: right - left + 1, height: bottom - top + 1 };
}

/** A small PNG of any picture the browser can read, without its empty edges. */
export async function toLogo(file: File): Promise<Blob> {
  if (file.size > MAX_FILE) throw new Error('This file is too large. Choose a picture of up to 10 MB.');
  const img = await load(file);
  // Drawings (SVG) have no pixels of their own: they are drawn large. Photos are never blown up.
  const drawing = file.type === 'image/svg+xml';
  const width = img.naturalWidth || WORK, height = img.naturalHeight || WORK;
  const fit = Math.min(WORK / width, WORK / height), size = drawing ? fit : Math.min(fit, 1);
  const whole = canvas(width * size, height * size);
  whole.g.drawImage(img, 0, 0, whole.c.width, whole.c.height);
  const part = inked(whole.g, whole.c.width, whole.c.height);
  for (let scale = Math.min(MAX.width / part.width, MAX.height / part.height, 1); ; scale *= 0.7) {
    const small = canvas(part.width * scale, part.height * scale);
    small.g.drawImage(whole.c, part.left, part.top, part.width, part.height, 0, 0, small.c.width, small.c.height);
    const png = await new Promise<Blob | null>((ok) => small.c.toBlob(ok, 'image/png'));
    if (!png) throw new Error('Your browser couldn’t read this picture. Try another file.');
    if (png.size <= MAX_PNG || small.c.width < 100) return png;
  }
}
