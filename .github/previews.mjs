// Keeps the project screenshots in README.md in step with the live sites.
// Every <a href="SITE"><img src="assets/NAME.jpg"> pair in the README is one preview,
// so adding a project there is all the setup it needs.
import { chromium } from 'playwright-core';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const WIDTH = 1200, HEIGHT = 630;  // size of the saved picture
const ZOOM = 0.75;                 // the site is laid out at 1600 x 840, then scaled down
const CHANGED = 0.001;             // share of pixels that must differ before a picture is replaced

const previews = [...readFileSync('README.md', 'utf8')
  .matchAll(/<a href="(https:\/\/[^"]+)"><img src="(assets\/[\w-]+\.jpg)"/g)]
  .map(([, url, file]) => ({ url, file }));
if (!previews.length) throw new Error('No previews found in README.md');

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });

async function shoot(url) {
  const context = await browser.newContext({
    viewport: { width: WIDTH / ZOOM, height: HEIGHT / ZOOM }, deviceScaleFactor: ZOOM,
    locale: 'en-US', timezoneId: 'America/Chicago', reducedMotion: 'reduce', colorScheme: 'light',
  });
  try {
    const page = await context.newPage();
    // Pictures from other hosts (such as album covers) stay out of this repository.
    const { host } = new URL(url);
    await page.route('**/*', route => {
      const request = route.request(), from = new URL(request.url());
      const foreign = request.resourceType() === 'image' && from.protocol.startsWith('http') && from.host !== host;
      return foreign ? route.abort() : route.continue();
    });
    const response = await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
    if (!response?.ok()) throw new Error(`HTTP ${response?.status()}`);
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1500);
    if ((await page.innerText('body')).trim().length < 20) throw new Error('the page is empty');
    return await page.screenshot({ type: 'jpeg', quality: 88, animations: 'disabled' });
  } finally { await context.close(); }
}

// Share of pixels that look different, from 0 to 1.
async function difference(before, after) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(async sources => {
      const [a, b] = await Promise.all(sources.map(async source => {
        const image = new Image(); image.src = `data:image/jpeg;base64,${source}`; await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height), draw = canvas.getContext('2d');
        draw.drawImage(image, 0, 0);
        return draw.getImageData(0, 0, image.width, image.height);
      }));
      if (a.width !== b.width || a.height !== b.height) return 1;
      let changed = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        if ([0, 1, 2].some(c => Math.abs(a.data[i + c] - b.data[i + c]) > 40)) changed++;
      }
      return changed / (a.width * a.height);
    }, [before, after].map(x => x.toString('base64')));
  } finally { await page.close(); }
}

async function update({ url, file }) {
  let picture;
  for (let attempt = 1; !picture; attempt++) {
    try { picture = await shoot(url); } catch (error) { if (attempt === 3) throw error; }
  }
  const change = existsSync(file) ? await difference(readFileSync(file), picture) : 1;
  if (change >= CHANGED) writeFileSync(file, picture);
  console.log(`${file}: ${(change * 100).toFixed(2)}% different, ${change >= CHANGED ? 'updated' : 'kept'}`);
}

// One broken site must not stop the others, and never overwrites its last good picture.
const results = await Promise.allSettled(previews.map(update));
await browser.close();
results.forEach((result, i) => {
  if (result.status === 'rejected') { console.error(`::error::${previews[i].url}: ${result.reason.message}`); process.exitCode = 1; }
});
