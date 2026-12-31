import io
import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image
from scripts.build_photos_json import FOLDER, MAX_PHOTO_BYTES, build_gallery, escape_query_value, media_dimensions, scan_folder


class Request:
    def __init__(self, value):
        self.value = value

    def execute(self, **kwargs):
        return self.value


class FakeDrive:
    def __init__(self):
        self.media_reads = []
        self.originals = {}
        self.public = {"root", "album", "photo", "video", "nested", "shortcut", "extra"}
        self.children = {
            "root": [
                {"id": "photo", "name": "Picture.jpg", "mimeType": "image/jpeg",
                 "createdTime": "2026-01-01T00:00:00Z",
                 "thumbnailLink": "https://lh3.googleusercontent.com/preview"},
                {"id": "album", "name": "Christmas", "mimeType": FOLDER},
                {"id": "private", "name": "Private.jpg", "mimeType": "image/jpeg"},
                {"id": "hidden", "name": "Hidden", "mimeType": FOLDER},
                {"id": "shortcut", "name": "Shortcut", "mimeType": "application/vnd.google-apps.shortcut"},
                {"id": "extra", "name": "PDF.pdf", "mimeType": "application/pdf"},
            ],
            "album": [
                {"id": "video", "name": "Performance.mp4", "mimeType": "video/mp4",
                 "createdTime": "2026-12-25T00:00:00Z", "resourceKey": "0-key"},
                {"id": "nested", "name": "Second.jpg", "mimeType": "image/jpeg"},
            ],
            "hidden": [{"id": "leak", "name": "Never publish", "mimeType": "image/jpeg"}],
        }

    def files(self):
        return self

    def permissions(self):
        raise AssertionError("Gallery must not request ACL enumeration as a Viewer")

    def get(self, **kwargs):
        return Request({"id": kwargs["fileId"], "name": "GTS Photos", "mimeType": FOLDER})

    def get_media(self, **kwargs):
        file_id = kwargs["fileId"]
        self.media_reads.append(file_id)
        assert file_id != "video", "Must not download video content"
        return Request(self.originals[file_id])

    def list(self, **kwargs):
        query = kwargs["q"]
        assert "(visibility = 'anyoneWithLink' or visibility = 'anyoneCanFind')" in query
        if query.startswith("name = "):
            # Include another publicly shared folder with the same name to ensure
            # a match requires the configured folder's ID, not just its name.
            return Request({"files": [{"id": "same-name-other-folder"}] +
                            ([{"id": "root"}] if "root" in self.public else [])})
        folder = query.split("'")[1]
        if folder == "hidden":
            raise AssertionError("Must not scan restricted folders")
        # Simulate Drive applying visibility before returning files.
        files = [file for file in self.children[folder] if file["id"] in self.public]
        if not kwargs["pageToken"] and len(files) > 2:
            return Request({"files": files[:2], "nextPageToken": "next"})
        return Request({"files": files[2:] if kwargs["pageToken"] else files})


class Response:
    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def raise_for_status(self):
        pass

    def iter_content(self, size):
        buffer = io.BytesIO()
        Image.new("RGB", (800, 600), "blue").save(buffer, "PNG")
        yield buffer.getvalue()


class Session:
    def get(self, url, **kwargs):
        assert url == "https://lh3.googleusercontent.com/preview"
        return Response()


class TestGallery(unittest.TestCase):
    def test_pagination_nested_folders_permissions_and_order(self):
        items = scan_folder(FakeDrive(), "root")
        self.assertEqual([item["id"] for item in items], ["video", "photo", "nested"])
        self.assertEqual(items[0]["album"], ["Christmas"])
        self.assertEqual(items[0]["resourceKey"], "0-key")
        self.assertEqual(items[1]["album"], [])

    def test_drive_query_literal_escaping(self):
        self.assertEqual(escape_query_value("A's \\ album"), "A\\'s \\\\ album")

    def test_private_root_fails(self):
        drive = FakeDrive()
        drive.public.remove("root")
        with self.assertRaisesRegex(ValueError, "shared"):
            scan_folder(drive, "root")

    def test_rescan_reflects_removals_and_changes(self):
        drive = FakeDrive()
        before = scan_folder(drive, "root")
        self.assertEqual(len(before), 3)
        drive.children["root"][0]["name"] = "Renamed.jpg"
        drive.children["root"][0]["modifiedTime"] = "2026-12-30T14:00:00Z"
        drive.public.remove("nested")
        after = scan_folder(drive, "root")
        self.assertEqual(len(after), 2)
        self.assertEqual(after[1]["name"], "Renamed.jpg")
        self.assertEqual(after[1]["modifiedTime"], "2026-12-30T14:00:00Z")

    def test_public_empty_root(self):
        drive = FakeDrive()
        drive.children["root"] = []
        self.assertEqual(scan_folder(drive, "root"), [])

    def test_media_dimensions_and_rotation(self):
        self.assertEqual(media_dimensions(
            {"imageMediaMetadata": {"width": 3000, "height": 2000, "rotation": 1}}, "photo"
        ), {"width": 2000, "height": 3000})
        self.assertEqual(media_dimensions(
            {"videoMediaMetadata": {"width": 1080, "height": 1920}}, "video"
        ), {"width": 1080, "height": 1920})
        self.assertEqual(media_dimensions({}, "video"), {})

    def test_high_resolution_photo_preview_oriented_and_video_not_downloaded(self):
        drive = FakeDrive()
        original = io.BytesIO()
        image = Image.new("RGB", (3000, 2000), "blue")
        exif = image.getexif()
        exif[274] = 6
        image.save(original, "JPEG", exif=exif)
        drive.originals["photo"] = original.getvalue()
        drive.children["root"][0]["size"] = str(len(drive.originals["photo"]))
        drive.children["album"][0].update(
            size="10000", videoMediaMetadata={"width": 1080, "height": 1920}
        )
        drive.children["album"][1]["size"] = str(MAX_PHOTO_BYTES + 1)
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            build_gallery(drive, Session(), {"collections": [{"id": "gts", "folderId": "root"}]}, output)
            items = {item["id"]: item for item in json.loads((output / "photos-gts.json").read_text())}
            photo, video = items["photo"], items["video"]
            self.assertEqual(drive.media_reads, ["photo"])
            self.assertEqual((photo["width"], photo["height"]), (1280, 1920))
            self.assertNotIn("_size", photo)
            self.assertNotIn("_thumbnailLink", photo)
            with Image.open(output / photo["preview"]) as preview:
                self.assertEqual(preview.size, (1280, 1920))
                self.assertFalse(preview.getexif())
            with Image.open(output / photo["thumbnail"]) as thumb:
                self.assertEqual(max(thumb.size), 640)
            self.assertNotIn("preview", video)
            self.assertEqual((video["width"], video["height"]), (1080, 1920))
            self.assertNotIn("preview", items["nested"])

    def test_failed_original_download_keeps_thumbnail_and_viewer_fallback(self):
        drive = FakeDrive()
        drive.children["root"][0]["size"] = "10000"
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            build_gallery(drive, Session(), {"collections": [{"id": "gts", "folderId": "root"}]}, output)
            photo = next(item for item in json.loads((output / "photos-gts.json").read_text()) if item["id"] == "photo")
            self.assertIn("thumbnail", photo)
            self.assertNotIn("preview", photo)
            self.assertEqual((photo["width"], photo["height"]), (640, 480))

    def test_artifact_thumbnails_and_public_manifest(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            config = {"collections": [
                {"id": "tvus", "comingSoon": True},
                {"id": "gts", "folderId": "root"},
            ]}
            build_gallery(FakeDrive(), Session(), config, output)
            manifest = json.loads((output / "photos-gts.json").read_text())
            self.assertFalse((output / "photos-tvus.json").exists())
            self.assertFalse((output / "media-thumbnails/tvus").exists())
            self.assertEqual([item["type"] for item in manifest], ["video", "photo", "photo"])
            self.assertNotIn("thumbnail", manifest[0])
            self.assertNotIn("_thumbnailLink", manifest[1])
            path = output / manifest[1]["thumbnail"]
            with Image.open(path) as thumbnail:
                self.assertEqual(thumbnail.format, "JPEG")
                self.assertEqual(thumbnail.size, (640, 480))


if __name__ == "__main__":
    unittest.main()
