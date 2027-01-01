"""Run offline with python -m unittest test_deploy. No external executables needed."""
import argparse
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import deploy
from anima_studio import studio_dependencies as deps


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
        if path=="/object_info/LoraLoaderModelOnly":
            return {"LoraLoaderModelOnly":{}}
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

    def test_native_loader_without_plugin(self):
        with patch.object(deploy, "probe", side_effect=self.answer) as probe:
            env=deploy.discover(self.args)[4]
        paths=[call.args[1] for call in probe.call_args_list if call.args[1].startswith("/object_info/")]
        self.assertEqual(paths, ["/object_info/LoraLoaderModelOnly"])
        self.assertNotIn("ANIMA_TOOLS_DIR",env)
        self.args.tools=self.root/"wordlists"
        self.args.tools.mkdir()
        env=deploy.discover(self.args)[4]
        self.assertEqual(env["ANIMA_TOOLS_DIR"],str(self.args.tools))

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
                deploy.migrate(self.studio)
        self.assertEqual(py.read_text(),"# local edit")
        self.assertFalse((self.studio/"Backups").exists())


class UpdateTests(unittest.TestCase):
    def setUp(self):
        temp=self.enterContext(tempfile.TemporaryDirectory())
        self.root=Path(temp).resolve()/"Studio"
        self.record=self.root/deploy.studio_update.META
        self.record.parent.mkdir(parents=True)
        self.enterContext(patch.object(deploy,"listening",return_value=False))
        self.deps=self.enterContext(patch.object(deploy,"dependencies",return_value=self.root/".venv"))
        self.enterContext(patch("builtins.print"))
        self.app=self.root/"PromptStudio/app.py"
        self.app.parent.mkdir()
        self.config=self.app.with_name("config.json")
        self.config.write_bytes(b'{"server":{"port":9000}}')
        self.app.write_bytes(b"# old\n")
        self.added=self.app.parent/"static/compare.html"
        self.added.parent.mkdir()
        source=self.root.parent/"build"
        source.mkdir()
        (source/"src/PromptStudio/static").mkdir(parents=True)
        (source/"src/PromptStudio/app.py").write_bytes(b"# new\n")
        (source/"src/PromptStudio/static/compare.html").write_bytes(b"<html></html>")
        def entry(path):
            return {"sha256":hashlib.sha256(path.read_bytes()).hexdigest(),"file":path.relative_to(source).as_posix() if path.is_relative_to(source) else path.name}
        base={"absent.py":"0"*64}  # No old source cache is present during migration.
        old={"version":"v0.1.1","commit":"same","base":base,"files":{"PromptStudio/app.py":entry(self.app)}}
        self.recipe={"format":2,"version":"v1.3.4","files":{
            "PromptStudio/app.py":entry(source/"src/PromptStudio/app.py"),
            "PromptStudio/static/compare.html":entry(source/"src/PromptStudio/static/compare.html")}}
        self.record.write_text(json.dumps(old))
        self.enterContext(patch.object(deploy,"RECIPE",self.recipe))
        self.enterContext(patch("assemble.HERE",source))

    def test_skip_versions_and_repeat(self):
        deploy.migrate(self.root)
        self.assertEqual(self.app.read_bytes(),b"# new\n")
        self.assertTrue(self.added.is_file())
        self.assertEqual(json.loads(self.record.read_bytes()),self.recipe)
        self.assertEqual(self.config.read_bytes(),b'{"server":{"port":9000}}')
        self.assertTrue((self.root/"Start_Studio.cmd").is_file())
        (self.root/"Start_Studio.cmd").write_bytes(b"custom launcher")
        deploy.migrate(self.root)
        self.assertEqual((self.root/"Start_Studio.cmd").read_bytes(),b"custom launcher")
        backups=list((self.root/"Backups").glob("*/before/PromptStudio/app.py"))
        self.assertEqual(len(backups),1)
        self.assertEqual(backups[0].read_bytes(),b"# old\n")

    def test_user_change_is_not_overwritten(self):
        self.app.write_bytes(b"# edited")
        with self.assertRaisesRegex(ValueError,"app.py"):
            deploy.migrate(self.root)
        self.deps.assert_not_called()
        self.assertEqual(self.app.read_bytes(),b"# edited")
        self.assertFalse(self.added.exists())

    def test_dependencies_fail_before_replacement(self):
        self.deps.side_effect=ValueError("missing wheel")
        with self.assertRaisesRegex(ValueError,"missing wheel"):
            deploy.migrate(self.root)
        self.assertEqual(self.app.read_bytes(),b"# old\n")
        self.assertFalse(self.added.exists())

    def test_interruption_rolls_back_new_and_existing_files(self):
        previous=self.record.read_bytes()
        write=deploy.studio_update.atomic
        def fail_on_record(path,data):
            if path==self.record:
                raise OSError("disk full")
            write(path,data)
        with patch.object(deploy.studio_update,"atomic",side_effect=fail_on_record):
            with self.assertRaisesRegex(OSError,"disk full"):
                deploy.migrate(self.root)
        self.assertEqual(self.record.read_bytes(),previous)
        self.assertEqual(self.app.read_bytes(),b"# old\n")
        self.assertFalse(self.added.exists())


class DependencyTests(unittest.TestCase):
    def test_baseline_and_full_requirements(self):
        # A changed bootstrap file prevents existing installers from even opening the package.
        name="PromptStudio/requirements.txt"
        old=json.loads((deploy.HERE/"migration-0.1.0.json").read_bytes())
        self.assertEqual(deploy.RECIPE["files"][name]["sha256"],old[name])
        self.assertIn("Pillow>="+deps.PILLOW, (deploy.HERE/"requirements.txt").read_text().splitlines())

    def test_only_use_compatible_local_wheel_and_offline_pip(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            (root/("pillow-"+deps.PILLOW+"-py3-none-any.whl")).touch()
            with patch.object(deps,"_fetch_wheel") as fetch, patch.object(deps.subprocess,"run") as run:
                deps.install("python",[root],{"pillow":deps.PILLOW},target=root/"site",only_pillow=True)
                fetch.assert_not_called()
                self.assertIn("--no-index",run.call_args.args[0])
                self.assertIn("--no-deps",run.call_args.args[0])
                self.assertFalse(deps._compatible("pillow-10.0.0-py3-none-any.whl","pillow",deps.PILLOW))

    def test_dependency_input_cannot_be_an_index_or_url(self):
        with tempfile.TemporaryDirectory() as tmp:
            req=Path(tmp)/"requirements.txt"
            for value in ["--index-url https://example.org","foo @ https://example.org/pkg.whl","-r other.txt"]:
                req.write_text(value)
                with self.assertRaises(ValueError):
                    deps._requirements(req)

    def test_cached_gallery_does_not_require_network_on_startup(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(deps,"install") as install:
            root=Path(tmp)
            req=root/"requirements.txt"
            req.write_text("Flask>=3.0.0")
            with patch.object(deps,"_missing",return_value=set()):
                deps.activate(root,requirements=req)
            with patch.object(deps,"_missing",return_value={"pillow"}):
                with self.assertRaisesRegex(RuntimeError,"Install.cmd"):
                    deps.activate(root,requirements=req)
            install.assert_not_called()

    def test_missing_wheel_is_fetched_direct_and_verified(self):
        from anima_studio import install_transport
        with tempfile.TemporaryDirectory() as tmp:
            folder=Path(tmp)
            file=f"pillow-{deps.PILLOW}-py3-none-any.whl"
            url="https://files.pythonhosted.org/packages/"+file
            entry=dict(url=url,filename=file,size=4,digests=dict(sha256=hashlib.sha256(b"test").hexdigest()))
            def receive(address,dest,**options):
                if address==url:
                    path=dest/file
                    path.write_bytes(b"test")
                else:
                    self.assertEqual(address,f"https://pypi.org/pypi/pillow/{deps.PILLOW}/json")
                    path=dest/"meta"
                    path.write_text(json.dumps({"urls":[entry]}))
                return path
            with patch.object(install_transport,"receive",side_effect=receive):
                self.assertEqual(deps._fetch_wheel("pillow",folder),folder/file)
                entry["digests"]["sha256"]="0"*64
                with self.assertRaises(ValueError):
                    deps._fetch_wheel("pillow",folder)
                entry["url"]="https://example.org/"+file
                with self.assertRaises(ValueError):
                    deps._fetch_wheel("pillow",folder)


if __name__=="__main__":
    unittest.main()
