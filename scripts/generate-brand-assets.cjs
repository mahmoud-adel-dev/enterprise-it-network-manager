/**
 * Renders high-DPI PNGs from public/logo.svg using Electron Chromium Canvas
 * and packs standard Windows multi-resolution ICO (16, 24, 32, 48, 64, 128, 256)
 * plus Inno Setup 24-bit BMP wizard images (164x314 & 55x58).
 *
 * Run: npx electron scripts/generate-brand-assets.cjs
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DESKTOP_ASSETS = path.join(ROOT, 'desktop', 'assets');
fs.mkdirSync(PUBLIC_DIR, { recursive: true });
fs.mkdirSync(DESKTOP_ASSETS, { recursive: true });

function buildMultiResIco(frames) {
  // ICONDIR header (6 bytes) + N * 16-byte ICONDIRENTRY
  const headerSize = 6 + frames.length * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(frames.length, 4);

  let offset = headerSize;
  const buffers = [header];

  frames.forEach(({ size, pngBuffer }, idx) => {
    const entryOffset = 6 + idx * 16;
    header.writeUInt8(size >= 256 ? 0 : size, entryOffset + 0); // width (0 = 256)
    header.writeUInt8(size >= 256 ? 0 : size, entryOffset + 1); // height
    header.writeUInt8(0, entryOffset + 2); // color palette
    header.writeUInt8(0, entryOffset + 3); // reserved
    header.writeUInt16LE(1, entryOffset + 4); // planes
    header.writeUInt16LE(32, entryOffset + 6); // bpp
    header.writeUInt32LE(pngBuffer.length, entryOffset + 8);
    header.writeUInt32LE(offset, entryOffset + 12);
    offset += pngBuffer.length;
    buffers.push(pngBuffer);
  });

  return Buffer.concat(buffers);
}

function rgbaTo24BitBmp(rgbaBuffer, width, height) {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const pixelArraySize = rowSize * height;
  const fileSize = 54 + pixelArraySize;
  const bmp = Buffer.alloc(fileSize);

  // BITMAPFILEHEADER
  bmp.write('BM', 0, 'ascii');
  bmp.writeUInt32LE(fileSize, 2);
  bmp.writeUInt32LE(0, 6);
  bmp.writeUInt32LE(54, 10);

  // BITMAPINFOHEADER
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22); // positive = bottom-up
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(0, 30);
  bmp.writeUInt32LE(pixelArraySize, 34);
  bmp.writeInt32LE(2835, 38);
  bmp.writeInt32LE(2835, 42);

  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y; // BMP bottom-up row order
    const dstRow = 54 + y * rowSize;
    for (let x = 0; x < width; x++) {
      const srcIdx = (srcY * width + x) * 4;
      const dstIdx = dstRow + x * 3;
      const b = rgbaBuffer[srcIdx + 2];
      const g = rgbaBuffer[srcIdx + 1];
      const r = rgbaBuffer[srcIdx + 0];
      bmp[dstIdx + 0] = b;
      bmp[dstIdx + 1] = g;
      bmp[dstIdx + 2] = r;
    }
  }
  return bmp;
}

app.whenReady().then(async () => {
  const logoSvg = fs.readFileSync(path.join(PUBLIC_DIR, 'logo.svg'), 'utf8');
  const win = new BrowserWindow({
    width: 600,
    height: 600,
    show: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  const html = `<!DOCTYPE html><html><body style="margin:0;background:transparent;"><script>
    const { ipcRenderer } = require('electron');
    const svgText = ${JSON.stringify(logoSvg)};
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText);
    img.onload = async () => {
      const sizes = [16, 24, 32, 48, 64, 128, 256, 512];
      const icons = {};
      for (const s of sizes) {
        const c = document.createElement('canvas');
        c.width = s; c.height = s;
        const ctx = c.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, s, s);
        const dataUrl = c.toDataURL('image/png');
        icons[s] = dataUrl.replace(/^data:image\\/png;base64,/, '');
      }

      function renderBanner(w, h, withText) {
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        const grad = ctx.createLinearGradient(0, 0, w, h);
        grad.addColorStop(0, '#0F172A');
        grad.addColorStop(1, '#1E293B');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
        // Decorative blue/cyan stripe
        ctx.fillStyle = '#2563EB';
        ctx.fillRect(0, 0, w, withText ? 6 : 3);
        ctx.fillStyle = '#06B6D4';
        ctx.fillRect(0, h - (withText ? 6 : 3), w, withText ? 6 : 3);

        if (withText) {
          ctx.drawImage(img, (w - 96) / 2, 46, 96, 96);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = 'bold 15px Segoe UI, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('EIT MANAGER', w / 2, 174);
          ctx.fillStyle = '#06B6D4';
          ctx.font = '11px Segoe UI, sans-serif';
          ctx.fillText('Enterprise Network', w / 2, 198);
          ctx.fillText('& Endpoint Suite', w / 2, 214);
          ctx.fillStyle = '#64748B';
          ctx.font = '10px Consolas, monospace';
          ctx.fillText('v2.0.0 x64', w / 2, 270);
        } else {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 4, 5, 47, 47);
        }
        return Array.from(ctx.getImageData(0, 0, w, h).data);
      }

      ipcRenderer.send('rendered', {
        icons,
        bannerRgba: renderBanner(164, 314, true),
        smallRgba: renderBanner(55, 58, false),
      });
    };
  </script></body></html>`;

  ipcMain.once('rendered', (_evt, data) => {
    const icoSizes = [16, 24, 32, 48, 64, 128, 256];
    const frames = icoSizes.map((size) => ({
      size,
      pngBuffer: Buffer.from(data.icons[size], 'base64'),
    }));

    const multiIco = buildMultiResIco(frames);
    fs.writeFileSync(path.join(DESKTOP_ASSETS, 'app.ico'), multiIco);
    fs.writeFileSync(path.join(DESKTOP_ASSETS, 'installer.ico'), multiIco);
    fs.writeFileSync(path.join(DESKTOP_ASSETS, 'uninstaller.ico'), multiIco);
    fs.writeFileSync(path.join(PUBLIC_DIR, 'favicon.ico'), multiIco);

    fs.writeFileSync(path.join(DESKTOP_ASSETS, 'app.png'), Buffer.from(data.icons[512], 'base64'));
    fs.writeFileSync(path.join(PUBLIC_DIR, 'app.png'), Buffer.from(data.icons[512], 'base64'));
    fs.writeFileSync(path.join(DESKTOP_ASSETS, 'tray.png'), Buffer.from(data.icons[32], 'base64'));

    fs.writeFileSync(
      path.join(DESKTOP_ASSETS, 'wizard-banner.bmp'),
      rgbaTo24BitBmp(Buffer.from(data.bannerRgba), 164, 314),
    );
    fs.writeFileSync(
      path.join(DESKTOP_ASSETS, 'wizard-small.bmp'),
      rgbaTo24BitBmp(Buffer.from(data.smallRgba), 55, 58),
    );

    console.log('Generated brand assets successfully in desktop/assets and public/');
    app.quit();
  });

  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
});
