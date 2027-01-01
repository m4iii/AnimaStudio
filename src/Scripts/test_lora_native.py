"""Offline regression tests for the native workflow and Studio-owned LoRA stores."""
from concurrent.futures import ThreadPoolExecutor
import copy
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from time import time
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "PromptStudio"))
from anima_studio import local_controls as controls
from anima_studio.lora_downloads import DownloadHistory
from anima_studio.lora_library import LoRALibrary
from anima_studio.lora_hub import Hub, digest
from anima_studio.tools_library import _rows, read_library


def template(name="custom"):
    return json.loads((ROOT / "Workflows" / (name + ".json")).read_bytes())


def without_legacy_loader(graph):
    # Installed workspaces retain their original custom.json across upgrades.
    if graph.get("27", {}).get("class_type") == "AnimaMultiLoraLoader":
        graph["24"]["inputs"]["model"] = graph.pop("27")["inputs"]["model"]
    return graph


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.names = ["Civitai/样本 A.safetensors", "B.safetensors", "C.safetensors", "D.safetensors",
                      "anima-turbo-lora-v0.2.safetensors"]
        self.stack = [dict(name=name, enabled=i != 1, strength_model=weight)
                      for i, (name, weight) in enumerate(zip(self.names, (.75, 1.5, -.25, 0)))]
        self.files = self.enterContext(patch.object(controls, "available", return_value=self.names))

    def test_order_metadata_and_unchanged_inputs(self):
        graph = template()
        graph["28"] = {"class_type": "Other", "inputs": {}}
        original = without_legacy_loader(copy.deepcopy(graph))
        self.assertEqual(controls.bind_loras(graph, "custom", self.stack), self.stack)
        tip = graph["24"]["inputs"]["model"]
        for name, strength in [(self.names[2], -.25), (self.names[0], .75)]:
            node = graph[tip[0]]
            self.assertEqual(node["class_type"], "LoraLoaderModelOnly")
            self.assertEqual(node["inputs"]["lora_name"], str(Path(name)))
            self.assertEqual(node["inputs"]["strength_model"], strength)
            self.assertEqual(set(node["inputs"]), {"model", "lora_name", "strength_model"})
            tip = node["inputs"]["model"]
        self.assertEqual(tip, ["23", 0])
        self.assertEqual(len(graph), len(original) + 2)
        controls.bind_loras(graph, "custom", [])
        self.assertEqual(graph, original)

    def test_native_templates_and_empty_fast_path(self):
        for name in ("base", "custom"):
            graph = template(name)
            controls.bind_loras(graph, name, [])
            self.assertEqual(graph["24"]["inputs"]["model"], ["23", 0])
            self.assertEqual(graph, without_legacy_loader(template(name)))
        self.files.assert_not_called()
        turbo = template("turbo")
        expected = [dict(name=self.names[-1], strength_model=1., enabled=True)]
        self.assertEqual(controls.preset_loras(turbo), expected)
        self.assertEqual(controls.bind_loras(turbo, "turbo", []), expected)
        self.assertEqual(turbo["27"]["class_type"], "LoraLoaderModelOnly")
        with self.assertRaises(ValueError):
            controls.bind_loras(turbo, "turbo", self.stack)

    def test_previous_templates_without_plugin(self):
        for mode, preset in (("custom", self.stack), ("turbo", [dict(name=self.names[-1], strength_model=1, enabled=True)])):
            graph = template(mode)
            graph["27"] = dict(class_type="AnimaMultiLoraLoader",
                               inputs=dict(model=["23", 0], lora_list_json=json.dumps(preset)))
            graph["24"]["inputs"]["model"] = ["27", 0]
            self.assertEqual(controls.preset_loras(graph), preset)
            self.assertEqual(controls.bind_loras(graph, mode, None), preset)
            self.assertNotIn("AnimaMultiLoraLoader", json.dumps(graph))
            self.assertNotIn("lora_list_json", json.dumps(graph))
            self.assertEqual(len(controls.preset_loras(graph)), 2 if mode == "custom" else 1)

    def test_validation_before_mutation(self):
        for stack in ([self.stack[0]] * 2, [dict(name="../unknown")],
                      [dict(self.stack[0], strength_model="nan")], [dict(self.stack[0], enabled=1)]):
            graph = template()
            with self.assertRaises(ValueError):
                controls.bind_loras(graph, "custom", stack)
            self.assertEqual(graph, template())


class FileTests(unittest.TestCase):
    def setUp(self):
        self.folder = Path(self.enterContext(TemporaryDirectory(dir=ROOT / "Runtime")))
        self.history = self.folder / "jobs.json"
        self.item = dict(key="12-34", size=500, name="demo", apiKey="do-not-store")

    def test_selected_files_only(self):
        name = "Civitai/样本 A.safetensors"
        chosen = self.folder / name
        chosen.parent.mkdir()
        chosen.touch()
        (self.folder / "unused.safetensors").touch()
        with patch.object(controls, "LORAS", self.folder), patch.object(controls, "compatible", return_value=True) as checked, \
                patch.object(Path, "rglob", side_effect=AssertionError("full tree scan")):
            names = [name, "../B.safetensors", "C:/B.safetensors", str(chosen), "Civitai/../unused.safetensors"]
            self.assertEqual(controls.available(names), [name])
            self.assertEqual(checked.call_count, 1)
            hub = Hub([], root=self.folder, loras=self.folder)
            self.addCleanup(hub.pool.shutdown)
            self.assertEqual(hub.local_path(name), chosen)
            chosen.unlink()
            with self.assertRaises(ValueError):
                hub.local_path(name)

    def test_inventory_refresh_and_concurrent_readers(self):
        paths = [self.folder / (str(i) + ".safetensors") for i in range(2)]
        for p in paths:
            p.write_bytes(p.stem.encode())
        files = Mock(side_effect=lambda: [p.name for p in paths if p.exists()])
        hashing = Mock(wraps=digest)
        library = LoRALibrary(self.folder, files, hashing)
        with ThreadPoolExecutor(max_workers=6) as pool:
            views = list(pool.map(lambda _: library.scan(), range(20)))
        self.assertTrue(all(view is views[0] for view in views))
        self.assertEqual((files.call_count, hashing.call_count), (1, 2))
        library.scan(refresh=True)
        self.assertEqual(hashing.call_count, 2)
        paths[0].write_bytes(b"changed")
        paths[1].unlink()
        updated = library.scan(refresh=True)
        self.assertEqual(dict(updated.by_hash), {digest(paths[0]): paths[0].name})
        self.assertEqual(hashing.call_count, 3)
        self.assertEqual(len(views[0].files), 2)

    def test_local_wordlist_only(self):
        rows = [{"id": "raven-001", "name": "example", "tags": "example"}]
        (self.folder / "raven.json").write_text(json.dumps(rows), "utf-8")
        self.assertEqual(_rows("raven", self.folder), rows)
        with patch.dict(os.environ, ANIMA_TOOLS_DIR=str(self.folder)):
            os.environ.pop("ANIMA_ENABLE_LOCAL_LIBRARIES", None)
            result = read_library(labels={})
            self.assertEqual([row["raw"] for row in result["items"]], ["example"])
            self.assertEqual([row["count"] for row in result["sources"]], [0, 1, 0])

    def test_download_admission_and_writes(self):
        history = DownloadHistory(self.history)
        with patch.object(history, "_save", wraps=history._save) as writes:
            with ThreadPoolExecutor(max_workers=6) as pool:
                attempts = list(pool.map(lambda _: history.enqueue(self.item, True), range(12)))
            self.assertEqual(sum(created for _, created in attempts), 1)
            self.assertEqual(len({job["id"] for job, _ in attempts}), 1)
            jid = attempts[0][0]["id"]
            self.assertIsNotNone(history.claim(jid))
            for i in range(1, 501):
                history.progress(jid, "下载中", received=i, total=500)
            self.assertEqual(history.snapshot(jid)["received"], 500)
            self.assertEqual(writes.call_count, 1)
            history.finish(jid, filename="demo.safetensors")
            self.assertEqual(writes.call_count, 2)
        self.assertNotIn("do-not-store", self.history.read_text("utf-8"))
        self.assertEqual(DownloadHistory(self.history).snapshot(), history.snapshot())

    def test_cancellation_capacity_and_recovery(self):
        history = DownloadHistory(self.history)
        ids = [history.enqueue(dict(self.item, key=str(i)), False)[0]["id"] for i in range(6)]
        with self.assertRaises(ValueError):
            history.enqueue(self.item, False)
        event = history.claim(ids[0])
        self.assertEqual(history.request_cancel(ids[0])["status"], "cancelling")
        self.assertTrue(event.is_set())
        history.progress(ids[0], "late")
        self.assertEqual(history.snapshot(ids[0])["status"], "cancelling")
        self.assertEqual(history.request_cancel(ids[1])["status"], "cancelled")
        self.assertIsNone(history.claim(ids[1]))
        history.claim(ids[2])
        self.assertEqual(history.dismiss(ids), 1)
        restored = DownloadHistory(self.history)
        self.assertEqual(restored.snapshot(ids[0])["status"], "cancelled")
        self.assertTrue(all(restored.snapshot(i)["status"] == "failed" for i in ids[2:]))
        restored.enqueue(dict(self.item, key="2"), False)
        self.assertEqual(restored.snapshot(ids[2]), {"status": "not_found"})

    def test_existing_history_and_private_fields(self):
        old = dict(id="old", key="12-34", name="old", status="failed", failed_at=int(time()),
                   reason="auth", retry_payload={"apiKey": "do-not-store"}, token="do-not-store")
        rows = {"old": old, "stale": dict(old, failed_at=int(time()) - 90000), "broken": None}
        self.history.write_text(json.dumps({"version": 1, "jobs": rows}), "utf-8")
        original = DownloadHistory(self.history)
        self.assertEqual(list(original.snapshot()), ["old"])
        self.assertEqual(original.snapshot("old")["reason"], "auth")
        self.assertNotIn("do-not-store", self.history.read_text("utf-8"))
        with patch("anima_studio.lora_downloads.os.replace", side_effect=OSError()):
            with self.assertRaises(ValueError):
                original.enqueue(self.item, True)
        self.assertEqual(original.snapshot(), DownloadHistory(self.history).snapshot())

    def test_unavailable_worker(self):
        hub = Hub([], root=self.folder, loras=self.folder)
        self.addCleanup(hub.pool.shutdown)
        with patch.object(hub, "lookup", return_value=self.item), patch.object(hub.pool, "submit", side_effect=RuntimeError()):
            with self.assertRaises(ValueError):
                hub.start(self.item["key"])
        self.assertFalse(hub.jobs.active(self.item["key"]))


if __name__ == "__main__":
    unittest.main()
