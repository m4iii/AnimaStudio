"""Run with Python from the Studio environment. These tests make no network calls."""
import hashlib
import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from flask import Flask

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "PromptStudio"))
from anima_studio import studio_release as release


class StudioReleaseTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.enterContext(patch.object(release, "ROOT", Path(self.tmp.name)))
        data = io.BytesIO()
        with zipfile.ZipFile(data, "w") as bundle:
            bundle.writestr("README.md", "test")
        self.data = data.getvalue()
        self.tag = "v0.10.0"
        self.sha = hashlib.sha256(self.data).hexdigest()
        filename = f"AnimaPromptStudio-{self.tag}.zip"
        self.url = f"{release.SITE}/download/{self.tag}/{filename}"
        self.meta = dict(tag_name=self.tag, html_url=f"{release.SITE}/tag/{self.tag}",
                         assets=[dict(name=filename, size=len(self.data), state="uploaded",
                                      digest="sha256:"+self.sha, browser_download_url=self.url)])
        def receive(url, folder, **options):
            self.assertIn(url, [release.LATEST, self.url])
            self.assertNotIn("api_key", options)
            out = Path(folder) / "payload"
            out.write_bytes(json.dumps(self.meta).encode() if url == release.LATEST else self.data)
            return out
        self.fetch = self.enterContext(patch.object(release, "_receive_direct", side_effect=receive))
        app = Flask(__name__)
        release.register(app)
        self.app = app
        self.client = app.test_client()
        self.headers = {"Origin":"http://localhost", "X-Anima-Studio":"updates"}
        self.route = "/api/studio/release"

    def download(self):
        return self.client.post(self.route+"/download", headers=self.headers,
                                json=dict(tag=self.tag, sha=self.sha))

    def test_latest_and_download(self):
        self.assertGreater(release.version_number("v0.10.0"), release.version_number("v0.9.9"))
        status = self.client.post(self.route, headers=self.headers, json={})
        self.assertEqual(status.json["sha"], self.sha)
        self.assertEqual(status.headers["Cache-Control"], "no-store")
        result = self.download()
        self.assertEqual(result.data, self.data)
        self.assertEqual(result.mimetype, "application/zip")
        self.assertIn(self.tag, result.headers["Content-Disposition"])
        self.assertFalse(list((Path(self.tmp.name)/"Runtime").iterdir()))

    def test_deny_foreign_request_and_bad_source(self):
        for h in [{}, {**self.headers,"Origin":"https://example.invalid"},
                  {**self.headers,"Sec-Fetch-Site":"cross-site"}]:
            self.assertEqual(self.client.post(self.route, headers=h, json={}).status_code, 403)
        self.fetch.assert_not_called()
        self.meta["assets"][0]["browser_download_url"] = "https://example.invalid/test.zip"
        self.assertEqual(self.download().status_code, 409)
        self.assertEqual(self.fetch.call_count, 1)
        with self.assertRaises(ValueError):
            release.inspect_release({**self.meta,"html_url":"https://example.invalid"})
        with self.assertRaises(ValueError):
            release.inspect_release({**self.meta,"prerelease":True})

    def test_integrity_and_metadata_change(self):
        self.data = b"x"*len(self.data)
        self.assertEqual(self.download().status_code, 422)
        self.meta["assets"][0]["digest"] = "sha256:"+hashlib.sha256(self.data).hexdigest()
        self.assertEqual(self.download().status_code, 409)
        self.sha = hashlib.sha256(self.data).hexdigest()
        self.assertEqual(self.download().status_code, 422)
        self.meta["assets"][0]["size"] = release.LIMIT+1
        self.assertEqual(self.download().status_code, 409)

    def test_no_fallback_if_route_unknown(self):
        self.fetch.side_effect = release.DirectError("unavailable", "route")
        self.assertEqual(self.download().status_code, 503)
        self.fetch.assert_called_once()

    def test_channels(self):
        order = ["v0.1.1-alpha.1", "v0.1.1-beta.2", "v0.1.1-beta.11", "v0.1.1", "v0.2.0-alpha.1"]
        self.assertEqual(order, sorted(order[::-1], key=release.version_number))
        def metadata(tag):
            return dict(tag_name=tag, html_url=release.SITE+"/tag/"+tag,
                        prerelease="-" in tag, assets=[])
        rows = [metadata(tag) for tag in order]
        with patch.object(release,"VERSION","v0.1.0"):
            with self.assertRaises(ValueError):
                release.inspect_release(rows[2])
        with patch.object(release,"VERSION","v0.1.1-beta.1"):
            self.meta = rows
            self.assertEqual(self.client.post(self.route,headers=self.headers,json={}).json["latest"],"v0.1.1")
            self.meta = rows[:3]
            self.assertEqual(self.client.post(self.route,headers=self.headers,json={}).json["latest"],"v0.1.1-beta.11")
        with self.assertRaises(ValueError):
            release.version_number("v0.1.1-beta.01")

    def test_busy_and_unsupported_server(self):
        from unittest.mock import Mock
        def install():
            return self.client.post(self.route+"/install", headers=self.headers,
                                    json=dict(tag=self.tag,sha=self.sha))
        self.assertEqual(install().status_code,409)
        shutdown=Mock()
        self.app.extensions["studio_restart"]=(7862,shutdown)
        manager=self.app.extensions["studio_loras"]=Mock()
        for status in ("pending","downloading","cancelling"):
            manager.jobs.snapshot.return_value={"job":{"status":status}}
            self.assertEqual(install().status_code,409)
        self.fetch.assert_not_called()
        shutdown.assert_not_called()

    def test_generation_guard_and_loopback(self):
        app=Flask("busy")
        release.register(app,lambda:[{"id":"pending"}])
        app.extensions["studio_restart"]=(7862,self.fail)
        client=app.test_client()
        self.assertEqual(client.post(self.route+"/install",headers=self.headers,json={}).status_code,409)
        headers={**self.headers,"Origin":"http://example.invalid"}
        self.assertEqual(client.post(self.route+"/install",base_url=headers["Origin"],headers=headers,json={}).status_code,403)
        self.assertEqual(client.post(self.route+"/status",headers=self.headers,json={}).json["current"],release.VERSION)
        self.fetch.assert_not_called()

    def test_restore_and_protected_paths(self):
        u=release.studio_update
        root=Path(self.tmp.name).resolve()
        job=root/"job"
        name="PromptStudio/static/app.js"
        dest=root/name
        dest.parent.mkdir(parents=True)
        for path in ["PromptStudio/config.json","PromptStudio/static/../config.json",
                     "LoRA/sample.safetensors","Outputs/Gallery/sample.png","PromptStudio/.venv/python.exe"]:
            with self.assertRaises(ValueError):
                u.target(root,path)
        for folder,body in [("before",b"old"),("after",b"new")]:
            staged=job/folder/name
            staged.parent.mkdir(parents=True)
            staged.write_bytes(body)
        plan={"files":{name:[u.digest(b"old"),u.digest(b"new")]}}
        dest.write_bytes(b"personal")
        with self.assertRaises(ValueError):
            u.apply(root,job,plan)
        self.assertEqual(dest.read_bytes(),b"personal")
        dest.write_bytes(b"old")
        u.apply(root,job,plan)
        self.assertEqual(dest.read_bytes(),b"new")
        u.apply(root,job,plan,undo=True)
        self.assertEqual(dest.read_bytes(),b"old")


if __name__ == "__main__":
    unittest.main()
