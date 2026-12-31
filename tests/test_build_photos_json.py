import io
import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image
from scripts.build_photos_json import FOLDER, build_gallery, escape_query_value, scan_folder


class Request:
    def __init__(self, value):
        self.value = value

    def execute(self, **kwargs):
        return self.value


class FakeDrive:
    def __init__(self):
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
