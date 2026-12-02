// Draws the ClassTime app icons and writes electron/icons/{teacher,student}.{ico,png}.
// Run with Electron (it renders the SVG):  npx electron scripts/make-icons.cjs
// The .ico holds PNG images at the sizes Windows asks for (16–256). Teacher is violet, student teal.
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const OUT = path.join(__dirname, '..', 'electron', 'icons');
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const THEMES = {
  teacher: ['#6d28d9', '#4338ca'],
  student: ['#0d9488', '#0369a1']
};

function svg([from, to], size) {
  // Small sizes drop the cursor line so the brackets stay readable.
  const small = size <= 24;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 256 256">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>
  <rect x="${small ? 0 : 8}" y="${small ? 0 : 8}" width="${small ? 256 : 240}" height="${small ? 256 : 240}" rx="${small ? 48 : 56}" fill="url(#g)"/>
  <g fill="none" stroke="#fff" stroke-width="${small ? 30 : 22}" stroke-linecap="round" stroke-linejoin="round">
    <polyline points="${small ? '96,70 40,128 96,186' : '100,78 52,128 100,178'}"/>
    <polyline points="${small ? '160,70 216,128 160,186' : '156,78 204,128 156,178'}"/>
  </g>
  ${small ? '' : '<rect x="112" y="166" width="32" height="14" rx="7" fill="#fff" opacity="0.85"/>'}
</svg>`;
}

async function render(win, markup, size) {
  // Draw the SVG onto a canvas inside the page and read it back as PNG.
  const url = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = ${size};
      const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, ${size}, ${size}); resolve(c.toDataURL('image/png')); };
    img.onerror = () => reject(new Error('svg'));
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(${JSON.stringify(markup)});
  })`);
  return Buffer.from(url.split(',')[1], 'base64');
}

function ico(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + i * 16;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt8(0, at + 2); header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4); header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8); header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map(i => i.png)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  fs.mkdirSync(OUT, { recursive: true });
  for (const [name, colors] of Object.entries(THEMES)) {
    const images = [];
    for (const size of SIZES) images.push({ size, png: await render(win, svg(colors, size), size) });
    fs.writeFileSync(path.join(OUT, `${name}.ico`), ico(images));
    fs.writeFileSync(path.join(OUT, `${name}.png`), images.at(-1).png);
    console.log(name, images.map(i => `${i.size}:${i.png.length}`).join(' '));
  }
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
