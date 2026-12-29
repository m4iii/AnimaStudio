"""Exercise a unique disposable WinCred record across real Python processes."""
from pathlib import Path
import subprocess
import sys
import uuid

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"PromptStudio"))
from anima_studio.civitai_credential import CivitaiCredential


def exercise():
    namespace="AnimaPromptStudio-TestOnly/"+uuid.uuid4().hex
    cred=CivitaiCredential()
    cred.target=namespace
    assert not cred.saved() and cred.load() is None
    try:
        cred.save("only_a_synthetic_test_value")
        assert cred.saved()
        subprocess.run([sys.executable, "-B", __file__, namespace], check=True)
        assert cred.load()=="replacement_for_test_only"
        try:
            cred.save("bad key")
        except ValueError:
            pass
        else:
            raise AssertionError("invalid replacement accepted")
        assert cred.load()=="replacement_for_test_only"
    finally:
        cred.delete()
    assert not cred.saved() and cred.load() is None
    cred.delete()
    print("OK Windows Credential Manager: create, read in second process, replace, reject invalid value, delete, verify absent.")


if __name__=="__main__":
    if len(sys.argv)==1:
        exercise()
    else:
        target=sys.argv[1]
        if not target.startswith("AnimaPromptStudio-TestOnly/"):
            raise ValueError("Expected a disposable record")
        record=CivitaiCredential()
        record.target=target
        assert record.saved() and record.load()=="only_a_synthetic_test_value"
        record.save("replacement_for_test_only")
