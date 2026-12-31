const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const entries = [
    { id: 'portrait', name: 'IMG_2980.jpeg', type: 'photo', album: [],
        preview: 'media-previews/gts/portrait.jpg', thumbnail: 'media-thumbnails/gts/portrait.jpg', width: 1200, height: 1800 },
    { id: 'landscape', name: 'IMG_1234.jpeg', type: 'photo', album: [],
        preview: 'media-previews/gts/landscape.jpg', width: 1800, height: 1200 },
    { id: 'video', name: 'IMG_2066.mov', type: 'video', album: [],
        width: 1080, height: 1920, resourceKey: '0-test' },
    { id: 'unsupported', name: 'IMG_3456.heic', type: 'photo', album: [],
        width: 1800, height: 1200 },
];
const config = { collections: [{ id: 'tvus', displayName: 'TVUS', comingSoon: true },
    { id: 'gts', displayName: 'GTS' }] };
const root = path.resolve(__dirname, '..');
const svg = (width, height) => '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    width + '" height="' + height + '"><rect width="100%" height="100%" fill="#5573a3"/></svg>';

(async () => {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 660 },
            isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
        await page.route('http://gallery.test/**', async route => {
            const pathname = new URL(route.request().url()).pathname;
            if (pathname === '/photos-config.json') {
                return route.fulfill({ json: config });
            }
            if (pathname === '/photos-gts.json') {
                return route.fulfill({ json: entries });
            }
            if (pathname.startsWith('/media-')) {
                const item = pathname.includes('portrait') ? entries[0] : entries[1];
                return route.fulfill({ contentType: 'image/svg+xml', body: svg(item.width, item.height) });
            }
            const types = { '/photos.html': 'text/html', '/styles.css': 'text/css',
                '/gallery.js': 'text/javascript', '/script.js': 'text/javascript' };
            if (types[pathname]) {
                return route.fulfill({ contentType: types[pathname],
                    body: fs.readFileSync(path.join(root, pathname.slice(1)), 'utf8') });
            }
            return route.fulfill({ status: 404, body: '' });
        });
        // Stub the third-party frame; no real videos or external network are loaded.
        await page.route('https://drive.google.com/**', route => route.fulfill({
            contentType: 'text/html', body: '<html>Drive viewer fixture</html>'
        }));

        await page.goto('http://gallery.test/photos.html');
        await page.getByText('4 items', { exact: true }).waitFor();
        assert.equal(await page.locator('.media-card').count(), 4);
        assert.equal(await page.locator('.media-card-title').count(), 0);
        assert.equal(await page.getByText(/IMG_\d+/).count(), 0);

        await page.getByRole('button', { name: 'View photo 1', exact: true }).click();
        await page.waitForFunction(() => document.querySelector('#viewer-media img')?.naturalWidth === 1200);
        assert.equal(await page.locator('#viewer-media iframe').count(), 0);
        assert.equal(await page.locator('#viewer-counter').textContent(), '1 / 4');
        assert.equal(await page.getByRole('link', { name: 'Open in Google Drive' }).count(), 0);
        const bounds = await page.evaluate(() => {
            const viewer = document.querySelector('#media-viewer').getBoundingClientRect();
            const media = document.querySelector('#viewer-media').getBoundingClientRect();
            return { viewerWidth: viewer.width, viewerHeight: viewer.height, mediaWidth: media.width,
                mediaHeight: media.height, viewportWidth: innerWidth, viewportHeight: innerHeight,
                objectFit: getComputedStyle(document.querySelector('#viewer-media img')).objectFit };
        });
        assert(Math.abs(bounds.viewerWidth - bounds.viewportWidth) <= 1);
        assert(Math.abs(bounds.viewerHeight - bounds.viewportHeight) <= 1);
        assert(bounds.mediaWidth >= bounds.viewportWidth * 0.97);
        assert(bounds.mediaHeight >= bounds.viewportHeight * 0.8);
        assert.equal(bounds.objectFit, 'contain');

        await page.getByRole('button', { name: 'Next media' }).click();
        await page.waitForFunction(() => document.querySelector('#viewer-media img')?.naturalWidth === 1800);
        assert.equal(await page.locator('#viewer-counter').textContent(), '2 / 4');

        await page.getByRole('button', { name: 'Next media' }).click();
        await page.waitForFunction(() => {
            const frame = document.querySelector('#viewer-media iframe');
            if (!frame) return false;
            const rect = frame.getBoundingClientRect();
            return rect.height > 0 && Math.abs(rect.width / rect.height - 1080 / 1920) < 0.01;
        });
        assert.equal(await page.locator('#viewer-media iframe').getAttribute('src'),
            'https://drive.google.com/file/d/video/preview?resourcekey=0-test');
        await page.setViewportSize({ width: 844, height: 390 });
        await page.waitForFunction(() => {
            const frame = document.querySelector('#viewer-media iframe').getBoundingClientRect();
            const stage = document.querySelector('#viewer-media').getBoundingClientRect();
            return Math.abs(frame.height - stage.height) <= 2 && Math.abs(frame.width / frame.height - 1080 / 1920) < 0.01;
        });

        await page.getByRole('button', { name: 'Next media' }).click();
        assert.equal(await page.locator('#viewer-media iframe').getAttribute('src'),
            'https://drive.google.com/file/d/unsupported/preview');
        await page.getByRole('button', { name: 'Close viewer' }).click();
        await page.waitForFunction(() => !document.querySelector('#viewer-media iframe'));
        assert.equal(await page.locator('#media-viewer').evaluate(el => el.open), false);
        assert.equal(await page.locator('body').evaluate(el => el.classList.contains('modal-open')), false);

        console.log('Responsive gallery browser test passed (portrait, landscape, rotation, video sizing, fallback, navigation, and teardown).');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
