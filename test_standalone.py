"""Offline coverage of deployment, community data integrity and self-contained updates."""
import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import assemble
import deploy
import release
import setup_catalogs as catalogs
from anima_studio import install_transport, studio_update


class StandaloneTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()

    def test_standalone_package(self):
        recipe = deploy.RECIPE
        self.assertEqual(recipe["format"], 2)
        self.assertFalse({"base", "commit"} & recipe.keys())
        files = release.inputs(recipe)
        self.assertTrue(all((assemble.HERE / item).is_file() for item in files))
        self.assertFalse(any(name.endswith((".part", ".safetensors")) for name in files))
        assemble.materialize(self.root, recipe)
        assemble.prepare(self.root)
        assemble.save_installation(self.root, recipe)
        self.assertFalse((self.root / "Runtime/studio-update/base").exists())
        self.assertTrue((self.root / "PromptStudio/static/index.html").is_file())
        self.assertTrue((self.root / "PromptStudio/app.py").is_file())
        for path in self.root.rglob("*.py"):
            self.assertNotIn("@@ANIMA_BASE", path.read_text("utf-8"))
            compile(path.read_bytes(), str(path), "exec")
        counts = [len(json.loads((self.root / "Datasets/tags" / f"{key}.json").read_bytes()))
                  for key in catalogs.NAMES]
        self.assertEqual(counts, [42197, 8000, 7999, 430, 1087, 297])
        copy = self.root / "Datasets/tags/artist.json"
        copy.write_bytes(b'[{"name":"user edit"}]')
        catalogs.install_tags(self.root)
        self.assertEqual(json.loads(copy.read_bytes())[0]["name"], "user edit")

    def test_extension_fetch_only_reads_approved_data(self):
        rows = [dict(id="example",name="demo",tags="sky")]
        raw = b"const tags = "+json.dumps(rows).encode()+b"; throw new Error();"
        spec = dict(size=len(raw),source_sha256=hashlib.sha256(raw).hexdigest(),
                    count=1,sha256=hashlib.sha256(catalogs.encode(rows)).hexdigest())

        def receive(url, folder, **options):
            self.assertIn("raw.githubusercontent.com/nregret/Comfyui-Anima-Tools/", url)
            self.assertEqual(options["maximum"],len(raw))
            p = folder / "response"
            p.write_bytes(raw if "raven" in url else b"x" + raw[1:])
            return p

        incoming = self.root/"cache"
        incoming.mkdir()
        (incoming/"qianteng.json").write_bytes(json.dumps(rows).encode())
        with patch.dict(catalogs.CATALOGS["extensions"], {key:spec for key in catalogs.OPTIONAL}), \
                patch.object(install_transport,"receive", side_effect=receive) as get, patch("builtins.print"):
            failed = catalogs.install_extensions(self.root, [incoming])
            self.assertEqual(get.call_count, 2)
            self.assertEqual(failed, ["composition_style"])
            folder = self.root/"Datasets/extensions"
            self.assertEqual(json.loads((folder/"raven.json").read_bytes()),rows)
            self.assertFalse((folder/"composition_style.json").exists())
            self.assertFalse(list(folder.glob("*.js")))
            (folder/"raven.json").write_text("private","utf8")
            catalogs.install_extensions(self.root, [], offline=True)
            self.assertEqual(get.call_count, 2)
            self.assertEqual((folder/"raven.json").read_text(),"private")

    def test_fail_closed_install_transfers(self):
        with patch.dict(os.environ, ANIMA_SETUP_OFFLINE="1"), \
             patch.object(install_transport,"_receive_https") as direct, \
             patch.object(install_transport.guarded, "_receive_direct") as verified:
            for url in ("https://pypi.org/pypi/test/json", "https://example.org/wheel",
                        "http://raw.githubusercontent.com/data", "https://pypi.org@evil.test/file"):
                with self.assertRaises(ValueError):
                    install_transport.receive(url,self.root,maximum=123,timeout=2)
            direct.assert_not_called()
            verified.assert_not_called()
        from urllib.parse import urlsplit
        with patch.object(install_transport,"_physical_source", side_effect=ValueError("unverified")), \
             patch.object(install_transport.socket,"getaddrinfo",return_value=[(0,0,0,0,("1.2.3.4",443))]), \
             patch.object(install_transport.socket,"create_connection") as connect:
            with self.assertRaisesRegex(ValueError,"unverified"):
                install_transport._receive_https(urlsplit("https://pypi.org/file"),self.root,123,2)
            connect.assert_not_called()

    def test_nested_models_and_aliased_folders(self):
        profile=self.root/"extra_model_paths.yaml"
        profile.write_text("set:\n  base_path: ./模型\n  unet: |\n    diffusion\n    missing\n"
                           "  clip: clip\n  vae: vae\n  loras: LoRA\n","utf8")
        for field, (_,name,_) in deploy.MODELS.items():
            folder={"diffusion_models":"diffusion","text_encoders":"clip","vae":"vae"}[field]
            path=self.root/"模型"/folder/"Anima"/name
            path.parent.mkdir(parents=True)
            path.write_bytes(b"fixture")
        (self.root/"模型/LoRA").mkdir()
        extra=deploy.profile_roots([profile])
        self.assertEqual(extra["loras"],[self.root/"模型/LoRA"])
        models=deploy.model_info([],8188,False,extra)
        self.assertEqual(len(models),3)
        for relative,path,online in models.values():
            self.assertEqual(Path(relative).parent,Path("Anima"))
            self.assertTrue(path.is_file())
            self.assertFalse(online)

    def test_page_update_without_original_cache(self):
        # Use two throwaway manifests and a local archive, with no release or network.
        old = "v0.2.0"
        new = "v0.2.1"
        root = self.root
        def data(version):
            return {studio_update.VERSION_FILE:f'VERSION = "{version}"',
                    studio_update.INDEX:f'<button id="studioVersion">{version}</button>'}
        def manifest(version):
            records = {name:dict(sha256=assemble.digest(text),file="src/"+name)
                       for name,text in data(version).items()}
            return json.dumps(dict(format=2,version=version,files=records)).encode()
        for name, body in data(old).items():
            p = root/name
            p.parent.mkdir(parents=True,exist_ok=True)
            p.write_text(body,"utf8")
        meta = root/studio_update.META
        meta.parent.mkdir(parents=True)
        meta.write_bytes(manifest(old))
        buf = io.BytesIO()
        prefix = f"AnimaStudio-{new}/"
        with ZipFile(buf,"w") as z:
            z.writestr(prefix+"assembly.json",manifest(new))
            for name, body in data(new).items():
                z.writestr(prefix+"src/"+name,body)
        info = dict(latest=new,size=buf.tell(),sha=studio_update.digest(buf.getvalue()))
        job = studio_update.prepare(root,old,info,buf)
        plan = json.loads((job/"plan.json").read_bytes())
        studio_update.apply(root,job,plan)
        self.assertEqual(meta.read_bytes(),manifest(new))
        studio_update.apply(root,job,plan,undo=True)
        self.assertEqual(meta.read_bytes(),manifest(old))
        self.assertFalse((meta.parent/"base").exists())


if __name__ == "__main__":
    unittest.main()
