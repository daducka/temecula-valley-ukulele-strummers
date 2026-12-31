#!/usr/bin/env python3
"""Build a public media gallery from explicitly shared Drive folders.

Only metadata and small previews are published. Original media stays in Drive.
Do not persist ephemeral Drive thumbnail URLs or download video files.
"""
import argparse
import io
import json
import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from PIL import Image, ImageOps

FOLDER = "application/vnd.google-apps.folder"
ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]+$")
PUBLIC_VISIBILITY = "(visibility = 'anyoneWithLink' or visibility = 'anyoneCanFind')"
MAX_THUMBNAIL_BYTES = 8 * 1024 * 1024


def execute(request):
    return request.execute(num_retries=3)


def pages(method, result_key, **kwargs):
    token = None
    while True:
        result = execute(method(pageToken=token, **kwargs))
        if result.get("incompleteSearch"):
            raise RuntimeError("Drive returned an incomplete folder search")
        yield from result.get(result_key, [])
        token = result.get("nextPageToken")
        if not token:
            break


def escape_query_value(value):
    """Escape a Drive query string literal (including backslashes and apostrophes)."""
    return value.replace("\\", "\\\\").replace("'", "\\'")


def root_is_public(service, root):
    """Require a public visibility match for the exact configured folder ID.

    Viewers can search file visibility but cannot always enumerate ACL entries
    through permissions.list. Search by the folder name, then match its ID so
    a different public folder with the same name never authorizes this root.
    """
    name = escape_query_value(root["name"])
    return any(
        file.get("id") == root["id"]
        for file in pages(
            service.files().list,
            "files",
            q=f"name = '{name}' and mimeType = '{FOLDER}' and trashed = false and {PUBLIC_VISIBILITY}",
            fields="nextPageToken,incompleteSearch,files(id)",
            spaces="drive",
            supportsAllDrives=True,
            includeItemsFromAllDrives=True,
            pageSize=100,
        )
    )


def media_type(mime):
    if mime.startswith("image/"):
        return "photo"
    if mime.startswith("video/"):
        return "video"
    return None


def scan_folder(service, root_id):
    """Return public photos/videos, recursively, excluding shortcuts and private branches."""
    if not ID_PATTERN.fullmatch(root_id):
        raise ValueError("Invalid Drive folder ID")
    root = execute(service.files().get(
        fileId=root_id, fields="id,name,mimeType,trashed", supportsAllDrives=True
    ))
    if root.get("mimeType") != FOLDER or root.get("trashed"):
        raise ValueError("Configured media root is not an active Drive folder")
    if not root_is_public(service, root):
        raise ValueError("Configured media folder must be shared with anyone with the link")

    pending = [(root_id, ())]
    seen = {root_id}
    result = []
    while pending:
        folder_id, album = pending.pop()
        for file in pages(
            service.files().list, "files",
            q=f"'{folder_id}' in parents and trashed = false and {PUBLIC_VISIBILITY}",
            fields=("nextPageToken,incompleteSearch,files(id,name,mimeType,createdTime,modifiedTime,"
                    "resourceKey,thumbnailLink)"),
            spaces="drive", pageSize=100,
            supportsAllDrives=True, includeItemsFromAllDrives=True,
        ):
            file_id = file["id"]
            if not ID_PATTERN.fullmatch(file_id) or file_id in seen:
                continue
            seen.add(file_id)
            mime = file.get("mimeType", "")
            kind = media_type(mime)
            if mime != FOLDER and not kind:
                continue
            if mime == FOLDER:
                pending.append((file_id, album + (file["name"],)))
                continue
            result.append({
                "id": file_id,
                "name": file["name"],
                "type": kind,
                "album": list(album),
                "createdTime": file.get("createdTime", ""),
                "modifiedTime": file.get("modifiedTime", ""),
                "resourceKey": file.get("resourceKey", ""),
                # Kept only in memory; never serialized.
                "_thumbnailLink": file.get("thumbnailLink"),
            })

    # Stable tie-breakers, even if Drive returns files in a different order.
    result.sort(key=lambda item: (item["name"].casefold(), item["id"]))
    result.sort(key=lambda item: item["createdTime"], reverse=True)
    return result


def save_thumbnail(session, url, destination):
    """Fetch an ephemeral Google-generated thumbnail without exposing the credential or URL."""
    if not url:
        return False
    parts = urlsplit(url)
    host = parts.hostname or ""
    if parts.scheme != "https" or not (
        host == "googleusercontent.com" or host.endswith(".googleusercontent.com")
        or host == "google.com" or host.endswith(".google.com")
    ):
        return False
    try:
        # The source file is public. No service-account token is sent to thumbnail URLs.
        with session.get(url, timeout=(10, 30), stream=True) as response:
            response.raise_for_status()
            data = bytearray()
            for chunk in response.iter_content(65536):
                data.extend(chunk)
                if len(data) > MAX_THUMBNAIL_BYTES:
                    return False
        with Image.open(io.BytesIO(data)) as image:
            preview = ImageOps.exif_transpose(image)
            preview.thumbnail((640, 640), Image.Resampling.LANCZOS)
            preview.convert("RGB").save(destination, format="JPEG", quality=85, optimize=True)
        return True
    except Exception:
        # A missing/processing thumbnail is normal; the original Drive viewer remains available.
        destination.unlink(missing_ok=True)
        return False


def build_gallery(service, session, config, output):
    """Build into a clean staging directory; deployment occurs only after success."""
    output.mkdir(parents=True, exist_ok=True)
    for collection in config["collections"]:
        collection_id = collection["id"]
        if not ID_PATTERN.fullmatch(collection_id):
            raise ValueError("Invalid collection ID")
        if collection.get("comingSoon"):
            continue
        folder_id = collection.get("folderId")
        if not folder_id:
            raise ValueError(f"Missing folder ID for {collection_id}")
        items = scan_folder(service, folder_id)
        thumb_dir = output / "media-thumbnails" / collection_id
        thumb_dir.mkdir(parents=True, exist_ok=True)
        count = 0
        for item in items:
            thumbnail = item.pop("_thumbnailLink")
            destination = thumb_dir / f'{item["id"]}.jpg'
            if save_thumbnail(session, thumbnail, destination):
                item["thumbnail"] = destination.relative_to(output).as_posix()
                count += 1
        manifest = output / f"photos-{collection_id}.json"
        manifest.write_text(json.dumps(items, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        print(f"{collection_id}: {len(items)} public media files, {count} previews")


def main():
    from google.oauth2 import service_account
    from googleapiclient.discovery import build
    import requests

    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--config", type=Path, default=Path("photos-config.json"))
    args = parser.parse_args()
    credentials = service_account.Credentials.from_service_account_info(
        json.loads(os.environ["SERVICE_ACCOUNT_JSON"]),
        scopes=["https://www.googleapis.com/auth/drive.readonly"],
    )
    service = build("drive", "v3", credentials=credentials, cache_discovery=False)
    config = json.loads(args.config.read_text(encoding="utf-8"))
    with requests.Session() as session:
        build_gallery(service, session, config, args.output)


if __name__ == "__main__":
    main()
