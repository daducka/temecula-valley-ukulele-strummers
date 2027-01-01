# temecula-valley-ukulele-strummers

Temecula Valley Ukulele Strummers

## Features

- 🎵 Dynamic song list loaded from multiple Google Drive sources
- 📑 Tab-based interface for different song collections (TVUS, GTS)
- 📄 PDF song sheets with view and download links
- 🔄 Automatically updated daily via GitHub Actions
- 📱 Responsive design for all devices
- 🔍 Search functionality within each tab

## Setup

This site uses a Google Cloud service account to automatically fetch PDF song sheets from multiple Google Drive folders. Each drive source is configured in `config.json` and can be displayed on a separate tab.

For detailed setup instructions, see [SETUP.md](SETUP.md).

## Quick Start for Development

1. Clone the repository
2. Open `index.html` in a web browser to view the site locally
3. The `songs-tvus.json` and `songs-gts.json` files contain sample data for development
4. The `script.js` file handles dynamic loading and display of songs
5. The `config.json` file defines available drive sources and their configurations

## Updating Songs

Songs and galleries are automatically updated daily at 08:17 UTC. You can also:
- Manually trigger the workflow from the Actions tab
- The workflow fetches PDFs from the configured Google Drive folders
- Changes are automatically committed back to the repository

To add a new drive source:
1. Add a new entry to `config.json` with a unique ID and display name
2. Add the corresponding Google Drive folder ID as a secret (e.g., `DRIVE_FOLDER_ID_NEWID`)
3. Update the GitHub Actions workflow to include the new environment variable

## Structure

- `index.html` - Home page
- `songs.html` - Dynamic song list page with search and tabs
- `script.js` - JavaScript for loading and displaying songs dynamically
- `styles.css` - Stylesheet
- `config.json` - Configuration file defining drive sources
- `songs-tvus.json` - Generated list of TVUS songs from Google Drive
- `songs-gts.json` - Generated list of GTS songs from Google Drive
- `scripts/build_songs_json.py` - Python script to fetch songs from multiple Google Drive folders
- `.github/workflows/update-songs.yml` - GitHub Actions workflow
- `screenshots/` - Website screenshots

## Photos and videos

The Photos page has active TVUS and GTS collections.
The public Google Drive roots are defined in `photos-config.json`; original media
remains in Drive. The scheduled build checks all public descendants, generates
small thumbnails, up to 1920px optimized photo previews, media dimensions and a JSON
manifest in the Pages artifact. Photos open directly in a viewport-sized lightbox;
videos use an embedded Drive player that fills the available viewing area. Photo originals are read
temporarily (up to 40 MiB per photo), re-encoded without EXIF metadata, and never
published as original files. Oversized or unsupported images fall back to the
Drive viewer. Video content is never downloaded. Generated gallery data and images
are not committed to Git.

**One-time GitHub Pages migration:** in Settings → Pages → Build and deployment,
change Source to **GitHub Actions** (leave the existing custom domain as is).
After merging the workflow change, run **Sync Google Drive and deploy website**
from the Actions tab on `main`. The workflow syncs songs and media and deploys
directly on each successful run. It also runs on pushes to main and nightly at
08:17 UTC (12:17 AM PST / 1:17 AM PDT; scheduled starts can be delayed).

The current service account must have Viewer access to each approved folder,
and its contents must be publicly link-viewable. Only media returned by Drive's public visibility filters (`anyoneWithLink` or
`anyoneCanFind`) is published; restricted items and shortcuts are skipped. This
works with Viewer access and does not require permission-list or edit privileges.
If the root is inaccessible or a Drive API request fails, the build stops
instead of publishing an incomplete gallery. If a preview is unavailable, the
card still links to the original Drive viewer.

To add or replace a collection, share its folder with the existing service account
and enable link viewing. Set its `folderId` in `photos-config.json` and remove
`comingSoon` if present. No new Google Cloud project or secret is needed.
Before merging a folder change, run the workflow from the feature branch with
`verify_gallery_only` enabled and check the summary for both collections. After
deployment, verify photos and videos in a signed-out browser.

Local gallery sync (requires the existing service-account JSON credential via
the `SERVICE_ACCOUNT_JSON` environment variable; do not commit credentials):

```sh
pip install -r requirements.txt
python -m unittest discover -s tests -v
python scripts/build_photos_json.py --output _site
```

The songbook JSON files continue to be committed when they change; gallery
manifests and thumbnails are regenerated in the deployment artifact instead.
The site deploys explicitly even when only gallery data changes. Removing public
media from Drive removes it from the next successful deployment; the old
deployment may remain cached temporarily.
