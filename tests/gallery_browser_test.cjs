const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { chromium, firefox, webkit } = require('playwright');

const entries = [
    { id: 'portrait', name: 'IMG_2980.jpeg', type: 'photo', album: [],
        preview: 'media-previews/gts/portrait.jpg', thumbnail: 'media-thumbnails/gts/portrait.jpg', width: 1200, height: 1800 },
    { id: 'landscape', name: 'IMG_1234.jpeg', type: 'photo', album: [],
        preview: 'media-previews/gts/landscape.jpg', thumbnail: 'media-thumbnails/gts/landscape.jpg', width: 1800, height: 1200 },
    { id: 'video', name: 'IMG_2066.mov', type: 'video', album: [],
        thumbnail: 'media-thumbnails/gts/video.jpg', width: 1080, height: 1920, resourceKey: '0-test' },
    { id: 'unsupported', name: 'IMG_3456.heic', type: 'photo', album: [],
        thumbnail: 'media-thumbnails/gts/unsupported.jpg', width: 1800, height: 1200 },
    { id: 'video-wide', name: 'IMG_8765.mov', type: 'video', album: [],
        thumbnail: 'media-thumbnails/gts/video-wide.jpg', width: 1920, height: 1080 },
    ...Array.from({length: 19}, (_, i) => ({
        id: 'extra-' + i, name: 'IMG_' + (7000 + i) + '.jpeg', type: 'photo', album: [],
        preview: 'media-previews/gts/extra-' + i + '.jpg', thumbnail: 'media-thumbnails/gts/extra-' + i + '.jpg',
        width: i % 3 === 0 ? 1200 : 1800, height: i % 3 === 0 ? 1800 : 1200
    }))
];
const config = { collections: [{ id: 'tvus', displayName: 'TVUS', comingSoon: true },
    { id: 'gts', displayName: 'GTS' }] };
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'test-results', 'gallery');

// Serve actual JPEGs over HTTP, exercising the same decoding as published previews.
const jpegFixtures = new Map();
function jpeg(item) {
    const colors = ['#5573a3', '#729287', '#9a7770', '#9e8d68', '#72749b'];
    const color = colors[entries.indexOf(item) % colors.length];
    const key = [item.width, item.height, color].join(':');
    if (!jpegFixtures.has(key)) {
        jpegFixtures.set(key, execFileSync('python', ['-c',
            'from PIL import Image, ImageDraw; import sys; w,h=map(int,sys.argv[1:3]); im=Image.new("RGB",(w,h),sys.argv[3]); ImageDraw.Draw(im).rectangle((w//10,h//10,w*9//10,h*9//10),outline="#e0e0e0",width=8); im.save(sys.stdout.buffer,format="JPEG")',
            String(item.width), String(item.height), color]));
    }
    return jpegFixtures.get(key);
}

const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const send = (contentType, body) => {
        response.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
        response.end(body);
    };
    if (pathname === '/photos-config.json') return send('application/json', JSON.stringify(config));
    if (pathname === '/photos-gts.json') return send('application/json', JSON.stringify(entries));
    if (pathname.startsWith('/media-')) {
        const id = pathname.split('/').pop().replace(/\.jpg$/, '');
        const item = entries.find(entry => entry.id === id);
        if (item) return send('image/jpeg', jpeg(item));
    }
    const types = { '/photos.html': 'text/html', '/styles.css': 'text/css',
        '/gallery.js': 'text/javascript', '/script.js': 'text/javascript',
        '/images/ukulele-icon-transparent.png': 'image/png' };
    if (types[pathname]) {
        const file = path.join(root, pathname.slice(1));
        if (fs.existsSync(file)) return send(types[pathname], fs.readFileSync(file));
    }
    response.writeHead(404);
    response.end();
});

async function setRoutes(page) {
    // No real media or third-party content is fetched during fixture tests.
    // Give the fixture controls their own space, independent of media dimensions.
    await page.route('https://drive.google.com/**', route => route.fulfill({
        contentType: 'text/html', body: `<!doctype html>
        <html><head><meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
        * { box-sizing: border-box; }
        body { margin: 0; min-width: 240px; min-height: 256px; height: 100vh;
            background: black; color: white; display: flex; flex-direction: column; font: 16px sans-serif; }
        main { flex: 1; display: grid; place-items: center; background: #303030; }
        footer { padding: 8px; background: #222; display: flex; align-items: center; gap: 8px; }
        button { min-height: 44px; } input { min-width: 0; flex: 1; }
        </style></head>
        <body><main>Video player fixture</main>
        <footer><button>Play</button><input type="range" aria-label="Seek">
        <button>Settings</button></footer></body></html>`
    }));
}

async function checkGallery(page, spec) {
    const layout = await page.evaluate(() => {
        const grid = document.querySelector('.media-grid');
        const main = document.querySelector('.gallery-main').getBoundingClientRect();
        const filters = document.querySelector('#gallery-filters').getBoundingClientRect();
        const status = document.querySelector('#gallery-status').getBoundingClientRect();
        return { columns: getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length,
            width: innerWidth, scrollWidth: document.documentElement.scrollWidth, galleryWidth: main.width,
            filtersTop: filters.top, filtersBottom: filters.bottom, statusTop: status.top, statusBottom: status.bottom };
    });
    assert(layout.scrollWidth <= layout.width + 1, spec.label + ': horizontal overflow');
    assert(layout.columns >= spec.minColumns, spec.label + ': too few gallery columns: ' + layout.columns);
    if (spec.width >= 680) {
        assert(layout.filtersTop < layout.statusBottom && layout.statusTop < layout.filtersBottom,
            spec.label + ': filters and count should share a row');
    }
    if (spec.width >= 1280 && spec.width <= 1920) {
        assert(layout.galleryWidth >= layout.width * .9, spec.label + ': gallery too narrow');
    }
}

async function checkLayout(page, spec) {
    const bounds = await page.evaluate(() => {
        const rect = selector => {
            const r = document.querySelector(selector).getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
        };
        return { viewer: rect('#media-viewer'), media: rect('#viewer-media'), prev: rect('#viewer-prev'),
            next: rect('#viewer-next'), close: rect('#viewer-close'), width: innerWidth, height: innerHeight };
    });
    assert(Math.abs(bounds.viewer.width - bounds.width) <= 2, spec.label + ': viewer width');
    assert(Math.abs(bounds.viewer.height - bounds.height) <= 2, spec.label + ': viewer height');
    assert(bounds.media.width >= bounds.width * .8, spec.label + ': media width');
    assert(bounds.media.height >= bounds.height * .8, spec.label + ': media height');
    for (const r of [bounds.prev, bounds.next, bounds.close]) {
        assert(r.width >= 44 && r.height >= 44, spec.label + ': small hit target');
        assert(r.left >= -1 && r.right <= bounds.width + 1 && r.top >= -1 && r.bottom <= bounds.height + 1,
            spec.label + ': control outside viewport');
    }
    if (spec.sideNav) {
        assert(bounds.prev.right <= bounds.media.left + 1 && bounds.next.left >= bounds.media.right - 1,
            spec.label + ': side controls must not overlap media');
        const mid = (bounds.media.top + bounds.media.bottom) / 2;
        assert(Math.abs((bounds.prev.top + bounds.prev.bottom) / 2 - mid) <= 2,
            spec.label + ': side navigation should be centered');
    } else {
        assert(bounds.prev.top >= bounds.media.bottom - 1 && bounds.next.top >= bounds.media.bottom - 1,
            spec.label + ': bottom controls must not overlap media');
    }
}

async function checkPhotoFallbackFit(page, ratio) {
    await page.waitForFunction(expected => {
        const frame = document.querySelector('#viewer-media iframe')?.getBoundingClientRect();
        const stage = document.querySelector('#viewer-media').getBoundingClientRect();
        if (!frame || !frame.height || !frame.width) return false;
        return Math.abs(frame.width / frame.height - expected) < .015
            && frame.height <= stage.height + 1 && frame.width <= stage.width + 1
            && (Math.abs(frame.height - stage.height) <= 2 || Math.abs(frame.width - stage.width) <= 2);
    }, ratio);
}

async function checkVideoFrame(page, spec) {
    await page.waitForFunction(() => {
        const iframe = document.querySelector('#viewer-media iframe.drive-video-frame');
        if (!iframe) return false;
        const frame = iframe.getBoundingClientRect();
        const stage = document.querySelector('#viewer-media').getBoundingClientRect();
        return frame.width > 0 && frame.height > 0
            && Math.abs(frame.left - stage.left) <= 1 && Math.abs(frame.top - stage.top) <= 1
            && Math.abs(frame.width - stage.width) <= 1 && Math.abs(frame.height - stage.height) <= 1;
    });
    await checkLayout(page, spec);
    assert.equal(await page.locator('#media-viewer').evaluate(el => el.classList.contains('is-video')), true);
}

// Check that a control strip inside an iframe is both visible and clickable,
// not just that the outer iframe element has the right geometry.
async function checkFixtureControls(page) {
    const selector = '#viewer-media iframe';
    const frame = page.frameLocator(selector);
    const play = frame.getByRole('button', { name: 'Play', exact: true });
    const settings = frame.getByRole('button', { name: 'Settings', exact: true });
    await play.waitFor();
    const stage = await page.locator(selector).boundingBox();
    for (const control of [play, settings]) {
        const r = await control.boundingBox();
        assert(r && r.width > 0 && r.height >= 44);
        assert(r.x >= stage.x - 1 && r.x + r.width <= stage.x + stage.width + 1);
        assert(r.y >= stage.y - 1 && r.y + r.height <= stage.y + stage.height + 1);
    }
    await play.click({ trial: true });
    await settings.click({ trial: true });
}

const specs = [
    { label: 'phone-portrait', width: 390, height: 660, minColumns: 2, sideNav: false, mobile: true },
    { label: 'phone-landscape', width: 844, height: 390, minColumns: 3, sideNav: true, mobile: true },
    { label: 'tablet-portrait', width: 768, height: 1024, minColumns: 3, sideNav: false, mobile: true },
    { label: 'tablet-landscape', width: 1024, height: 768, minColumns: 4, sideNav: true, mobile: true },
    { label: 'laptop', width: 1280, height: 800, minColumns: 5, sideNav: true },
    { label: 'desktop', width: 1440, height: 900, minColumns: 5, sideNav: true },
    { label: 'full-hd', width: 1920, height: 1080, minColumns: 6, sideNav: true },
    { label: 'wide-monitor', width: 2560, height: 1440, minColumns: 6, sideNav: true }
];

async function runViewport(browser, engine, spec) {
    const page = await browser.newPage({ viewport: { width: spec.width, height: spec.height },
        isMobile: engine !== 'firefox' && Boolean(spec.mobile), hasTouch: Boolean(spec.mobile),
        deviceScaleFactor: 1 });
    try {
        await setRoutes(page);
        page.on('pageerror', error => console.error(engine, spec.label, error));
        await page.goto('http://127.0.0.1:' + server.address().port + '/photos.html');
        await page.getByText('24 items', { exact: true }).waitFor();
        assert.equal(await page.locator('.media-card').count(), 24);
        assert.equal(await page.locator('.media-card-title').count(), 0);
        assert.equal(await page.getByText(/IMG_\d+/).count(), 0);
        await checkGallery(page, spec);
        const capture = engine === 'chromium' && ['phone-portrait', 'tablet-portrait', 'desktop', 'full-hd'].includes(spec.label);
        if (capture) await page.screenshot({ path: path.join(output, spec.label + '-grid.png') });

        await page.getByRole('button', { name: 'View photo 1', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('#viewer-media img')?.naturalWidth === 1200);
        assert.equal(await page.locator('#viewer-media iframe').count(), 0);
        assert.equal(await page.locator('#viewer-counter').textContent(), '1 / 24');
        assert.equal(await page.getByRole('link', { name: 'Open in Google Drive' }).count(), 0);
        await checkLayout(page, spec);
        assert.equal(await page.locator('#viewer-media img').evaluate(el => getComputedStyle(el).objectFit), 'contain');
        if (capture) await page.screenshot({ path: path.join(output, spec.label + '-portrait.png') });

        await page.getByRole('button', { name: 'Next media' }).click();
        await page.waitForFunction(() => document.querySelector('#viewer-media img')?.naturalWidth === 1800);
        assert.equal(await page.locator('#viewer-counter').textContent(), '2 / 24');
        if (capture) await page.screenshot({ path: path.join(output, spec.label + '-landscape.png') });

        await page.getByRole('button', { name: 'Next media' }).click();
        await checkVideoFrame(page, spec);
        assert.equal(await page.locator('#viewer-media iframe').getAttribute('src'),
            'https://drive.google.com/file/d/video/preview?resourcekey=0-test');
        if (capture) {
            await checkFixtureControls(page);
            await page.screenshot({ path: path.join(output, spec.label + '-vertical-video.png') });
        }
        // Orientation change while viewer is open.
        if (spec.label === 'phone-portrait') {
            await page.setViewportSize({ width: 844, height: 390 });
            await checkVideoFrame(page, specs[1]);
            await page.setViewportSize({ width: spec.width, height: spec.height });
            await checkVideoFrame(page, spec);
        }
        await page.getByRole('button', { name: 'Next media' }).click();
        await checkPhotoFallbackFit(page, 1800 / 1200);
        assert.equal(await page.locator('#media-viewer').evaluate(el => el.classList.contains('is-video')), false);
        assert.equal(await page.locator('#viewer-media iframe').getAttribute('src'),
            'https://drive.google.com/file/d/unsupported/preview');
        await page.getByRole('button', { name: 'Next media' }).click();
        await checkVideoFrame(page, spec);
        if (capture) {
            await checkFixtureControls(page);
            await page.screenshot({ path: path.join(output, spec.label + '-video.png') });
        }
        // A landscape movie on a portrait phone is the specific regression.
        if (engine === 'chromium' && spec.label === 'phone-portrait') {
            await page.setViewportSize({ width: 844, height: 390 });
            await checkVideoFrame(page, specs[1]);
            await checkFixtureControls(page);
            await page.screenshot({ path: path.join(output, 'phone-landscape-video.png') });
            await page.setViewportSize({ width: spec.width, height: spec.height });
            await checkVideoFrame(page, spec);
        }

        await page.getByRole('button', { name: 'Close viewer' }).click();
        await page.waitForFunction(() => !document.querySelector('#viewer-media iframe'));
        assert.equal(await page.locator('#media-viewer').evaluate(el => el.open), false);
        assert.equal(await page.locator('body').evaluate(el => el.classList.contains('modal-open')), false);
        assert.equal(await page.locator('#media-viewer').evaluate(el => el.classList.contains('is-video')), false);
        if (!spec.mobile) {
            await page.getByRole('button', { name: 'View photo 1', exact: true }).click();
            await page.keyboard.press('ArrowRight');
            assert.equal(await page.locator('#viewer-counter').textContent(), '2 / 24');
            await page.keyboard.press('Escape');
            await page.waitForFunction(() => !document.querySelector('#media-viewer').open);
        }
        console.log(engine + ' ' + spec.label + ': passed');
    } catch (error) {
        console.error(engine, spec.label, await page.evaluate(() => ({
            viewerOpen: document.querySelector('#media-viewer')?.open,
            counter: document.querySelector('#viewer-counter')?.textContent,
            photo: document.querySelector('#viewer-media img')?.outerHTML,
            naturalWidth: document.querySelector('#viewer-media img')?.naturalWidth,
            frame: document.querySelector('#viewer-media iframe')?.outerHTML
        })));
        throw error;
    } finally { await page.close(); }
}

(async () => {
    fs.mkdirSync(output, { recursive: true });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
    for (const [name, browserType] of [['chromium', chromium], ['webkit', webkit], ['firefox', firefox]]) {
        const browser = await browserType.launch();
        try {
            const cases = name === 'chromium' ? specs : specs.filter(s =>
                ['phone-portrait', 'tablet-portrait', 'desktop'].includes(s.label));
            for (const spec of cases) await runViewport(browser, name, spec);
        } finally { await browser.close(); }
    }
    } finally { server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
