"""One Windows Credential Manager record for this user's Civitai downloads."""
import ctypes as ct
from ctypes import wintypes as win
from functools import lru_cache
import os

from .civitai_direct import checked_api_key


class CredentialError(RuntimeError):
    pass


class _Credential(ct.Structure):
    _fields_ = [
        ("Flags", win.DWORD), ("Type", win.DWORD), ("TargetName", win.LPWSTR),
        ("Comment", win.LPWSTR), ("LastWritten", win.FILETIME),
        ("CredentialBlobSize", win.DWORD), ("CredentialBlob", ct.c_void_p),
        ("Persist", win.DWORD), ("AttributeCount", win.DWORD),
        ("Attributes", ct.c_void_p), ("TargetAlias", win.LPWSTR), ("UserName", win.LPWSTR),
    ]


_Pointer = ct.POINTER(_Credential)
_GENERIC = 1
_PERSIST_LOCAL_MACHINE = 2   # The same Windows user, on this PC, across logins.
_NOT_FOUND = 1168


@lru_cache(maxsize=1)
def _wincred():
    if os.name != "nt":
        raise CredentialError("本机不支持 Windows 凭据管理器，可取消勾选后仅用一次。")
    try:
        api = ct.WinDLL("Advapi32.dll", use_last_error=True)
        api.CredReadW.argtypes = [win.LPCWSTR, win.DWORD, win.DWORD, ct.POINTER(_Pointer)]
        api.CredWriteW.argtypes = [_Pointer, win.DWORD]
        api.CredDeleteW.argtypes = [win.LPCWSTR, win.DWORD, win.DWORD]
        api.CredReadW.restype = api.CredWriteW.restype = api.CredDeleteW.restype = win.BOOL
        api.CredFree.argtypes = [ct.c_void_p]
        api.CredFree.restype = None
        return api
    except (OSError, AttributeError):
        raise CredentialError("无法使用 Windows 凭据管理器。") from None


class CivitaiCredential:
    # This name is never taken from a request. No enumeration or plaintext fallback.
    target = "AnimaPromptStudio/Civitai"

    def _read(self, *, status_only):
        api = _wincred()
        record = _Pointer()
        if not api.CredReadW(self.target, _GENERIC, 0, ct.byref(record)):
            if ct.get_last_error() == _NOT_FOUND:
                return False if status_only else None
            raise CredentialError("无法读取 Windows 凭据管理器，请检查当前 Windows 账户。")
        try:
            if status_only:
                return True
            data = record.contents
            if data.CredentialBlob and 16 <= data.CredentialBlobSize <= 2048:
                try:
                    raw = ct.string_at(data.CredentialBlob, data.CredentialBlobSize)
                    return checked_api_key(raw.decode("utf-16-le"))
                except ValueError:
                    pass
            raise CredentialError("已保存的密钥无法读取，请在密钥管理中更换或删除。")
        finally:
            api.CredFree(record)

    def saved(self):
        return self._read(status_only=True)

    def load(self):
        return self._read(status_only=False)

    def save(self, value):
        key = checked_api_key(value)
        api = _wincred()
        buf = ct.create_unicode_buffer(key)
        try:
            record = _Credential(Type=_GENERIC, TargetName=self.target, UserName="Civitai",
                                 Persist=_PERSIST_LOCAL_MACHINE, CredentialBlob=ct.addressof(buf),
                                 CredentialBlobSize=ct.sizeof(buf)-ct.sizeof(ct.c_wchar))
            if not api.CredWriteW(ct.byref(record), 0):
                raise CredentialError("Windows 无法保存密钥。请检查凭据管理器，或取消勾选后仅用一次。")
        finally:
            ct.memset(ct.addressof(buf), 0, ct.sizeof(buf))

    def delete(self):
        api = _wincred()
        if not api.CredDeleteW(self.target, _GENERIC, 0) and ct.get_last_error() != _NOT_FOUND:
            raise CredentialError("Windows 未能删除密钥，请在凭据管理器中检查。")
