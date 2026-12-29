"""Run offline with python -m unittest test_deploy. No external executables needed."""
import argparse
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import deploy


class DiscoveryTests(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root=Path(t.name).resolve()
        self.comfy=self.root/"ComfyUI_windows_portable/ComfyUI"
        (self.comfy/"comfy").mkdir(parents=True)
        for f in ["main.py","folder_paths.py"]:
            (self.comfy/f).touch()
        self.studio=self.root/"Studio"
        self.args=argparse.Namespace(comfy=None,comfy_port=None,tools=None,upgrade=None,models=None,
                                     out=self.studio,wheels=None,base=None,tags=None)
        self.options=[str(self.comfy/"main.py"),"--port","8932"]
        self.enterContext(patch.object(deploy,"running_ports",return_value=[8932]))
        self.enterContext(patch.object(deploy,"probe",side_effect=self.answer))
        self.enterContext(patch.object(deploy,"env_path",return_value=None))
        self.enterContext(patch("builtins.print"))

    def answer(self,port,path):
        if port!=8932:
            return None
        if path=="/system_stats":
            return {"system":{"comfyui_version":"test","argv":self.options},"devices":[]}
        if path=="/object_info/AnimaMultiLoraLoader":
            return {"AnimaMultiLoraLoader":{}}
        if path=="/models/diffusion_models":
            return ["Anima/"+deploy.BASE,"wrong.safetensors"]
        return []

    def test_portable_layout_and_subfolder(self):
        path=self.comfy/"models/diffusion_models/Anima"/deploy.BASE
        path.parent.mkdir(parents=True)
        path.write_bytes(b"test")
        _,_,_,port,env,models,_=deploy.discover(self.args)
        self.assertEqual(port,8932)
        self.assertEqual(Path(env["ANIMA_COMFYUI"]),self.comfy)
        self.assertEqual(Path(env["ANIMA_BASE_MODEL"]),path)
        self.assertEqual(models["unet_name"][0],"Anima/"+deploy.BASE)
        self.assertFalse(self.studio.exists())

    def test_offline_standard_layout(self):
        self.comfy.rename(self.root/"ComfyUI")
        with patch.object(deploy,"probe",return_value=None):
            _,_,_,port,env,*_=deploy.discover(self.args)
        self.assertEqual(port,8188)
        self.assertEqual(Path(env["ANIMA_COMFYUI"]),self.root/"ComfyUI")

    def test_port_ambiguity(self):
        with patch.object(deploy,"probe",side_effect=lambda _,p:self.answer(8932,p)):
            with self.assertRaisesRegex(ValueError,"--comfy-port"):
                deploy.find_service(None,None)
            self.assertEqual(deploy.find_service(8932,None)[0],8932)

    def test_unrelated_service_not_used(self):
        with patch.object(deploy,"probe",return_value={"system":{}}):
            self.assertEqual(deploy.find_service(8900,None),(8900,None,None))

    def test_unknown_node_not_loaded(self):
        node=self.comfy/"custom_nodes"/deploy.TOOLS
        backend=node/"lora_manager/backend"
        backend.mkdir(parents=True)
        for name in deploy.NODE_HASHES:
            (backend/name).write_text("raise RuntimeError()")
        self.assertFalse(deploy.trusted_node(node))

    def test_ambiguous_model_and_traversal(self):
        with patch.object(deploy,"probe",return_value=["a/"+deploy.BASE,"b/"+deploy.BASE]):
            with self.assertRaises(ValueError):
                deploy.model_info([],8932,True)
        with patch.object(deploy,"probe",return_value=["../"+deploy.BASE]):
            self.assertFalse(deploy.model_info([],8932,True)["unet_name"][2])

    def test_migration_blocks_unknown_local_change(self):
        (self.studio/"Runtime").mkdir(parents=True)
        src=self.studio/"PromptStudio"
        src.mkdir()
        cfg=src/"config.json"
        cfg.write_text(json.dumps({"server":{"port":12345}}))
        py=src/"app.py"
        py.write_text("# local edit")
        with patch.object(deploy,"listening",return_value=False):
            with self.assertRaisesRegex(ValueError,"app.py"):
                deploy.migrate(self.studio,self.root)
        self.assertEqual(py.read_text(),"# local edit")
        self.assertFalse((self.studio/"Backups").exists())


if __name__=="__main__":
    unittest.main()
