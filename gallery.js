(() => {
    'use strict';
    const get = id => document.getElementById(id);
    const idPattern = /^[A-Za-z0-9_-]+$/;

    function driveUrl(item, action) {
        const url = new URL(`https://drive.google.com/file/d/${encodeURIComponent(item.id)}/${action}`);
        if (item.resourceKey) url.searchParams.set('resourcekey', item.resourceKey);
        return url.href;
    }

    async function fetchJSON(path) {
        const response = await fetch(path, { cache: 'no-cache' });
        if (!response.ok) throw new Error(`Could not load ${path}`);
        return response.json();
    }

    document.addEventListener('DOMContentLoaded', async () => {
        const tabs = get('gallery-tabs');
        if (!tabs) return;
        const filters = get('gallery-filters');
        const status = get('gallery-status');
        const container = get('gallery-items');
        const viewer = get('media-viewer');
        const viewerMedia = get('viewer-media');
        const cache = new Map();
        let collection = null;
        let generation = 0;
        let items = [];
        let visibleItems = [];
        let filter = 'all';
        let viewerIndex = -1;
        let opener = null;

        function updateFilters() {
            filters.querySelectorAll('button').forEach(button => {
                const active = filter === button.dataset.filter;
                button.classList.toggle('active', active);
                button.setAttribute('aria-pressed', String(active));
            });
        }

        function mediaAsset(item, field, directory) {
            const expected = `${directory}/${collection.id}/${item.id}.jpg`;
            return item[field] === expected ? expected : null;
        }

        function sizeFrame() {
            const frame = viewerMedia.querySelector('.drive-photo-frame');
            if (!frame || !viewer.open) return;
            const width = viewerMedia.clientWidth;
            const height = viewerMedia.clientHeight;
            if (!width || !height) return;
            const ratio = Number(frame.dataset.aspectRatio);
            const fittedWidth = Math.min(width, height * ratio);
            frame.style.width = `${fittedWidth}px`;
            frame.style.height = `${fittedWidth / ratio}px`;
        }

        function showDriveFrame(item) {
            const frame = document.createElement('iframe');
            const isVideo = item.type === 'video';
            // A Drive video player includes controls as well as the video. Give its
            // entire UI the available stage; Drive handles the video's aspect ratio.
            // Fallback photos can still fit tightly to their known dimensions.
            frame.className = isVideo ? 'drive-video-frame' : 'drive-photo-frame';
            if (!isVideo) {
                const ratio = Number(item.width) / Number(item.height);
                frame.dataset.aspectRatio = String(Number.isFinite(ratio) && ratio > 0 ? ratio : 4 / 3);
            }
            frame.src = driveUrl(item, 'preview');
            frame.title = item.type === 'video' ? 'Video player' : 'Photo viewer';
            frame.allow = 'autoplay; fullscreen';
            frame.allowFullscreen = true;
            viewerMedia.replaceChildren(frame);
            sizeFrame();
        }

        function showViewer(index) {
            if (index < 0 || index >= visibleItems.length) return;
            viewerIndex = index;
            const item = visibleItems[index];
            viewer.classList.toggle('is-video', item.type === 'video');
            get('viewer-counter').textContent = `${index + 1} / ${visibleItems.length}`;
            get('viewer-prev').disabled = index === 0;
            get('viewer-next').disabled = index === visibleItems.length - 1;
            viewerMedia.replaceChildren();
            if (!viewer.open) {
                viewer.showModal();
                document.body.classList.add('modal-open');
            }

            const preview = item.type === 'photo' && mediaAsset(item, 'preview', 'media-previews');
            if (preview) {
                const image = document.createElement('img');
                image.alt = item.album.length ? `Photo from ${item.album.join(' / ')}` : 'Club photo';
                image.decoding = 'async';
                image.draggable = false;
                image.addEventListener('error', () => {
                    // Ignore an error from an image the visitor has already navigated away from.
                    if (viewer.open && viewerMedia.contains(image)) showDriveFrame(item);
                }, { once: true });
                viewerMedia.replaceChildren(image);
                image.src = preview;
            } else {
                // Video files remain hosted by Drive. Photos with unavailable or
                // unsupported original formats can still use the Drive viewer.
                showDriveFrame(item);
            }
            requestAnimationFrame(sizeFrame);
        }

        function card(item, index) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'media-card';
            button.setAttribute('aria-label', `${item.type === 'video' ? 'Play video' : 'View photo'} ${index + 1}`);
            const preview = document.createElement('div');
            preview.className = 'media-card-preview';
            const placeholder = document.createElement('span');
            placeholder.className = 'media-placeholder';
            placeholder.textContent = item.type === 'video' ? 'Video' : 'Photo';
            preview.append(placeholder);
            // Only use same-origin, generated previews, not arbitrary manifest URLs.
            const expectedThumbnail = mediaAsset(item, 'thumbnail', 'media-thumbnails');
            if (expectedThumbnail) {
                const image = document.createElement('img');
                image.loading = 'lazy';
                image.decoding = 'async';
                image.alt = '';
                image.addEventListener('error', () => image.remove(), { once: true });
                image.src = expectedThumbnail;
                preview.append(image);
            }
            if (item.type === 'video') {
                const play = document.createElement('span');
                play.className = 'media-play';
                play.textContent = '▶';
                play.setAttribute('aria-hidden', 'true');
                preview.append(play);
            }
            button.append(preview);
            button.addEventListener('click', () => {
                opener = button;
                showViewer(index);
            });
            return button;
        }

        function render() {
            container.replaceChildren();
            const filtered = items.filter(item => filter === 'all' || item.type === filter);
            // Group by album, preserving newest-first order within each album and group.
            const groups = new Map();
            for (const item of filtered) {
                const label = item.album.length ? item.album.join(' / ') : 'General';
                const key = JSON.stringify(item.album);
                if (!groups.has(key)) groups.set(key, { label, entries: [] });
                groups.get(key).entries.push(item);
            }
            visibleItems = [...groups.values()].flatMap(group => group.entries);
            status.textContent = visibleItems.length
                ? `${visibleItems.length} ${visibleItems.length === 1 ? 'item' : 'items'}`
                : 'No matching photos or videos yet.';
            let index = 0;
            for (const { label, entries } of groups.values()) {
                const section = document.createElement('section');
                if (groups.size > 1 || entries[0].album.length) {
                    const heading = document.createElement('h2');
                    heading.textContent = label;
                    section.append(heading);
                }
                const grid = document.createElement('div');
                grid.className = 'media-grid';
                entries.forEach(item => grid.append(card(item, index++)));
                section.append(grid);
                container.append(section);
            }
        }

        async function selectCollection(next) {
            const request = ++generation;
            collection = next;
            filter = 'all';
            items = [];
            visibleItems = [];
            updateFilters();
            container.replaceChildren();
            filters.hidden = true;
            tabs.querySelectorAll('button').forEach(button => {
                const active = button.dataset.collection === next.id;
                button.classList.toggle('active', active);
                button.setAttribute('aria-pressed', String(active));
            });
            if (next.comingSoon) {
                status.textContent = 'Coming Soon…';
                return;
            }
            status.textContent = 'Loading photos and videos…';
            try {
                if (!cache.has(next.id)) {
                    const data = await fetchJSON(`photos-${next.id}.json`);
                    if (!Array.isArray(data)) throw new Error('Invalid gallery manifest');
                    cache.set(next.id, data.filter(item =>
                        item && typeof item.id === 'string' && idPattern.test(item.id) &&
                        typeof item.name === 'string' && ['photo', 'video'].includes(item.type)
                    ).map(item => ({ ...item, album: Array.isArray(item.album) ?
                        item.album.filter(part => typeof part === 'string') : [] })));
                }
                if (request !== generation) return;
                items = cache.get(next.id);
                filters.hidden = false;
                render();
            } catch (error) {
                if (request !== generation) return;
                console.error(error);
                status.textContent = 'The gallery is temporarily unavailable. Please try again later.';
            }
        }

        filters.addEventListener('click', event => {
            const button = event.target.closest('button[data-filter]');
            if (!button || filters.hidden) return;
            filter = button.dataset.filter;
            updateFilters();
            render();
        });
        get('viewer-close').addEventListener('click', () => viewer.close());
        get('viewer-prev').addEventListener('click', () => showViewer(viewerIndex - 1));
        get('viewer-next').addEventListener('click', () => showViewer(viewerIndex + 1));
        if (typeof ResizeObserver !== 'undefined') {
            new ResizeObserver(sizeFrame).observe(viewerMedia);
        } else {
            window.addEventListener('resize', sizeFrame);
        }
        let swipeStart = null;
        viewerMedia.addEventListener('touchstart', event => {
            if (event.touches.length !== 1 || event.target.tagName !== 'IMG') {
                swipeStart = null;
                return;
            }
            const touch = event.touches[0];
            swipeStart = { x: touch.clientX, y: touch.clientY };
        }, { passive: true });
        viewerMedia.addEventListener('touchend', event => {
            if (!swipeStart) return;
            const touch = event.changedTouches[0];
            const dx = touch.clientX - swipeStart.x;
            const dy = touch.clientY - swipeStart.y;
            swipeStart = null;
            if (Math.abs(dx) > 60 && Math.abs(dx) > 1.5 * Math.abs(dy)) {
                showViewer(viewerIndex + (dx < 0 ? 1 : -1));
            }
        }, { passive: true });
        viewerMedia.addEventListener('touchcancel', () => { swipeStart = null; });
        viewer.addEventListener('close', () => {
            viewerMedia.replaceChildren();
            viewer.classList.remove('is-video');
            swipeStart = null;
            document.body.classList.remove('modal-open');
            if (opener && opener.isConnected) opener.focus();
            opener = null;
        });
        viewer.addEventListener('keydown', event => {
            if (event.key === 'ArrowLeft') showViewer(viewerIndex - 1);
            if (event.key === 'ArrowRight') showViewer(viewerIndex + 1);
        });

        try {
            const config = await fetchJSON('photos-config.json');
            const collections = config.collections.filter(item => idPattern.test(item.id));
            if (!collections.length) throw new Error('No collections configured');
            for (const entry of collections) {
                const button = document.createElement('button');
                button.className = 'tab-btn';
                button.type = 'button';
                button.dataset.collection = entry.id;
                button.textContent = entry.displayName;
                button.setAttribute('aria-pressed', 'false');
                button.addEventListener('click', () => selectCollection(entry));
                tabs.append(button);
            }
            // Show the first available gallery rather than an empty Coming Soon tab.
            await selectCollection(collections.find(entry => !entry.comingSoon) || collections[0]);
        } catch (error) {
            console.error(error);
            status.textContent = 'The gallery is temporarily unavailable. Please try again later.';
        }
    });
})();
