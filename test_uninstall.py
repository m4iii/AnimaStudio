"""Offline tests. Every removal is confined to an independent, synthetic installation."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import deploy
import uninstall


class UninstallTests(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(folder).resolve() / "Studio 测试"
        self.enterContext(patch.dict(os.environ, {"ANIMA_PORT": ""}))
        self.env = self.root / ".venv"
        self.put(".venv/pyvenv.cfg")
        self.put(".venv/Scripts/python.exe")
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.address = probe.getsockname()
        self.put("PromptStudio/config.json", json.dumps({"server": {"port": self.address[1]}}).encode())
        names = ["PromptStudio/app.py", "PromptStudio/static/index.html",
                 "PromptStudio/anima_studio/studio_release.py", "Scripts/studio_agent.py"]
        self.record = {"files": {n: {"sha256": uninstall.checksum(self.put(n))} for n in names}}
        self.put(uninstall.META, json.dumps(self.record).encode())
        deploy.install_tools(self.root, self.env, created=True)

    def put(self, name, data=b"example\n"):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def test_protected_files_even_when_listed_in_manifest(self):
        names = ["Models/base.safetensors", "LoRA/style.safetensors", "Outputs/Gallery/one.png",
                 "Outputs/Gallery/one.json", "Runtime/credentials.dat", "Runtime/studio-paths.json",
                 "Workflows/custom.json", "Datasets/tags/test.json", "Backups/Studio/app.py",
                 "PromptStudio/prompt.txt", "extra_model_paths.yaml"]
        for name in names:
            self.record["files"][name] = {"sha256": uninstall.checksum(self.put(name))}
        self.record["files"]["../outside.py"] = {"sha256": uninstall.checksum(self.put("../outside.py"))}
        self.put(uninstall.META, json.dumps(self.record).encode())
        extra = self.put("PromptStudio/static/my.js")
        plan, kept = uninstall.inspect(self.root)
        self.assertFalse(kept)
        self.assertIn(".venv", plan)
        self.assertTrue(set(uninstall.COMMANDS).issubset(plan))
        uninstall.remove(self.root, plan)
        for name in names + ["../outside.py"]:
            self.assertEqual((self.root / name).read_bytes(), b"example\n")
        self.assertTrue(extra.exists())
        self.assertTrue((self.root / "PromptStudio/config.json").exists())
        self.assertFalse(any((self.root / n).exists() for n in plan))
        self.assertEqual(uninstall.inspect(self.root), ({}, []))

    def test_user_changes_survive_repeated_install_and_removal(self):
        edited = ["Start_Studio.cmd", "PromptStudio/app.py", ".venv/extra.dat"]
        for name in edited:
            self.put(name, b"modified")
        self.put("Uninstall.cmd", b"\xffcustom")
        deploy.install_tools(self.root, self.env)
        plan, kept = uninstall.inspect(self.root)
        self.assertEqual(set(kept), {".venv", "Start_Studio.cmd", "PromptStudio/app.py", "Uninstall.cmd"})
        uninstall.remove(self.root, plan)
        for name in edited:
            self.assertEqual((self.root / name).read_bytes(), b"modified")
        self.assertEqual((self.root / "Uninstall.cmd").read_bytes(), b"\xffcustom")

    def test_legacy_installation_does_not_claim_existing_environment(self):
        (self.root / uninstall.OWNED).unlink()
        plan, kept = uninstall.inspect(self.root)
        self.assertIn(".venv", kept)
        self.assertTrue(set(uninstall.LEGACY).issubset(plan))
        deploy.install_tools(self.root, self.env)
        self.assertNotIn(".venv", uninstall.inspect(self.root)[0])

    def test_refuses_incomplete_or_unrelated_workspace(self):
        for name in (uninstall.META, "PromptStudio/app.py"):
            self.assertTrue((self.root / name).exists())
        self.put(uninstall.META, b'{"files":{}}')
        with self.assertRaisesRegex(ValueError, "不完整"):
            uninstall.inspect(self.root)
        with self.assertRaisesRegex(ValueError, "没有 Studio"):
            uninstall.inspect(self.root.parent)

    def test_changes_during_confirmation_roll_back(self):
        plan, _ = uninstall.inspect(self.root)
        self.put("Runtime/uninstall.py", b"user edit")
        with self.assertRaisesRegex(ValueError, "发生变化"):
            uninstall.remove(self.root, plan)
        self.assertTrue(all((self.root / n).exists() for n in plan))
        self.assertEqual((self.root / "Runtime/uninstall.py").read_bytes(), b"user edit")
        self.assertFalse(list((self.root / "Runtime").glob("uninstall-*")))

    def test_link_not_followed(self):
        path = self.root / "PromptStudio/app.py"
        original = Path.lstat
        def link_info(item, *args, **kwargs):
            if item == path:
                return type("Link", (), {"st_mode": 0, "st_file_attributes": 1024})()
            return original(item, *args, **kwargs)
        with patch.object(Path, "lstat", link_info):
            with self.assertRaisesRegex(ValueError, "链接"):
                uninstall.inspect(self.root)

    def test_busy_workspace_refused_before_and_after_confirmation(self):
        plan, _ = uninstall.inspect(self.root)
        with socket.socket() as running:
            running.bind(self.address)
            running.listen(1)
            with self.assertRaisesRegex(ValueError, "请先关闭 Studio"):
                uninstall.inspect(self.root)
            with self.assertRaisesRegex(ValueError, "请先关闭 Studio"):
                uninstall.remove(self.root, plan)
        self.assertTrue(all((self.root / n).exists() for n in plan))

    def test_default_cancel_and_preview(self):
        with patch("builtins.print"), patch("builtins.input", return_value="") as reply:
            for mode in (["--dry-run"], []):
                with patch.object(sys, "argv", ["uninstall.py", str(self.root), *mode]):
                    uninstall.main()
            reply.assert_called_once()
        self.assertTrue((self.root / "PromptStudio/app.py").exists())

    @unittest.skipUnless(os.name == "nt", "Windows launcher")
    def test_installed_command_removes_itself_and_exits_successfully(self):
        def launch():
            return subprocess.run(["cmd.exe", "/d", "/c", "Uninstall.cmd"], cwd=self.root,
                                  input=b"Y\r\n\r\n", capture_output=True, timeout=30,
                                  env={k:v for k,v in os.environ.items() if k.upper()!="ANIMA_PORT"})
        with socket.socket() as running:
            running.bind(self.address)
            running.listen(1)
            blocked = launch()
            self.assertNotEqual(blocked.returncode, 0)
            self.assertIn("请先关闭 Studio", blocked.stderr.decode("utf8"))
            self.assertTrue((self.root / "PromptStudio/app.py").exists())
        result = launch()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, b"")
        self.assertFalse((self.root / "Uninstall.cmd").exists())
        self.assertTrue((self.root / "PromptStudio/config.json").exists())


if __name__ == "__main__":
    unittest.main()
