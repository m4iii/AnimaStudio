"""On-demand local probes and per-prompt timings. No background sampler or subprocess."""
import ctypes as c
import os
from pathlib import Path
from threading import Lock, Thread
from time import monotonic, time


def diagnose(message):
    text = str(message).lower()
    patterns = [
        (("out of memory","cuda error: memory","cuda oom","allocation on device","显存"),"显存不足，检查其他 GPU 进程和当前尺寸"),
        (("paging file","winerror 1455","memoryerror","bad_alloc"),"系统内存或提交额度不足"),
        (("no space","disk full","winerror 112","磁盘"),"磁盘空间不足或写入失败"),
        (("timed out","timeout","超时"),"等待超时，先核对 ComfyUI 和图库，避免重复生成"),
        (("connection","refused","winerror 10061"),"连接中断，检查 ComfyUI 是否在线"),
        (("lora","safetensors","模型"),"检查模型或 LoRA 文件及兼容性"),
        (("workflow","工作流","node_type"),"检查工作流绑定和缺失节点"),
    ]
    return next((hint for words,hint in patterns if any(w in text for w in words)),
                "任务异常，请查看本地运行日志")


class Memory(c.Structure):
    _fields_=[("length",c.c_uint32),("load",c.c_uint32),("total",c.c_uint64),
              ("free",c.c_uint64),("rest",c.c_uint64*5)]


def ram():
    if os.name=="nt":
        m=Memory()
        m.length=c.sizeof(m)
        if c.windll.kernel32.GlobalMemoryStatusEx(c.byref(m)):
            return m.total,m.free
    elif Path("/proc/meminfo").is_file():
        fields=dict(line.split(":") for line in Path("/proc/meminfo").read_text().splitlines())
        return tuple(int(fields[k].split()[0])*1024 for k in ("MemTotal","MemAvailable"))
    return None,None


class Monitor:
    def __init__(self):
        self.lock=Lock()
        self.next=0
        self.driver=None
        self.windows=None
        self.warming=False
        self.data={}

    def gpu(self):
        if self.driver is None:
            self.driver=False
            paths=["libnvidia-ml.so.1"]
            if os.name=="nt":
                paths=[str(Path(os.environ.get("SystemRoot","C:/Windows"))/"System32"/"nvml.dll"),
                       str(Path(os.environ.get("ProgramFiles","C:/Program Files"))/"NVIDIA Corporation"/"NVSMI"/"nvml.dll")]
            for path in paths:
                try:
                    lib=c.CDLL(path)
                    if lib.nvmlInit_v2()==0:
                        self.driver=lib
                        break
                except (OSError,AttributeError):
                    continue
        if not self.driver and os.name=="nt":
            if self.windows is None:
                import atexit
                from .windows_gpu import Gpu
                self.windows=Gpu()
                atexit.register(self.windows.close)
            return self.windows.read()
        if not self.driver:
            return {}
        lib=self.driver
        dev=c.c_void_p()
        if lib.nvmlDeviceGetHandleByIndex_v2(0,c.byref(dev)):
            return {}
        mem=(c.c_uint64*3)()
        util=(c.c_uint*2)()
        data={}
        if not lib.nvmlDeviceGetMemoryInfo(dev,c.byref(mem)):
            data.update(vram_total=mem[0],vram_free=mem[1],source="NVML GPU 0")
        if not lib.nvmlDeviceGetUtilizationRates(dev,c.byref(util)):
            data.update(gpu_percent=util[0])
        return data

    def for_dispatch(self):
        # Windows can take hundreds of milliseconds to open its first counter.
        # Don't block a submission on it. Subsequent reads share the same handle.
        if os.name=="nt" and not self.data:
            if not self.warming:
                self.warming=True
                Thread(target=self.read,daemon=True,name="studio-first-sample").start()
            return {}
        return self.read()

    def read(self):
        with self.lock:
            if monotonic()>=self.next:
                data={"time":time()}
                try:
                    data["ram_total"],data["ram_free"]=ram()
                    data.update(self.gpu())
                except (AttributeError,OSError,ValueError,KeyError,TypeError,RuntimeError,c.ArgumentError):
                    pass
                self.data=data
                self.next=monotonic()+2
            return dict(self.data)


monitor=Monitor()


def schedule(data, pixels=0):
    alerts=[]
    if data.get("ram_total") and data.get("ram_free") is not None:
        if data["ram_free"] < max(1536*1024**2, data["ram_total"]*0.075):
            alerts.append("系统可用内存较少")
    if data.get("vram_total") and data.get("vram_free") is not None:
        if data["vram_free"] < max(512*1024**2, data["vram_total"]*0.05):
            alerts.append("显存余量较小，可能包含可复用缓存")
    return dict(window=1 if alerts else 2 if pixels>=2048**2 else 3,
                rest_ms=250 if alerts else 0,alerts=alerts)


def policy(report, settings):
    size=settings["image_size"]
    # A detached test application must never depend on its host GPU.
    active=getattr(getattr(report,"control",None),"adaptive",False) is True
    data=monitor.for_dispatch() if active else {}
    decision=schedule(data,size["width"]*size["height"] if active else 0)
    if active:
        report.control.last_sample=data
        report.control.window=decision["window"]
    return decision


def snapshot(config):
    data=monitor.read()
    if not data.get("vram_total"):
        # Query ComfyUI only when the user requests a report and only on loopback.
        from http.client import HTTPConnection, HTTPException
        import json
        from urllib.parse import urlsplit
        address=urlsplit(config.get("comfyui",{}).get("base_url","http://127.0.0.1:8188"))
        if address.scheme=="http" and address.hostname in ("127.0.0.1","localhost","::1"):
            conn=None
            try:
                conn=HTTPConnection(address.hostname,address.port or 80,timeout=.65)
                conn.request("GET","/system_stats")
                stats=json.loads(conn.getresponse().read(131072))
                dev=next((d for d in stats["devices"] if d.get("type")!="cpu" and d.get("vram_total")),None)
                if dev:
                    data.update(vram_total=dev["vram_total"],vram_free=dev["vram_free"],source="ComfyUI")
            except (HTTPException,OSError,ValueError,KeyError,TypeError,AttributeError):
                pass
            finally:
                if conn:
                    conn.close()
    return data


def stage_name(kind):
    kind=kind.lower()
    if "sampler" in kind: return "sampling"
    if "vaedecode" in kind: return "vae_decode"
    if "loader" in kind: return "loaders"
    if "textencode" in kind: return "text_encode"
    if "saveimage" in kind: return "comfy_save"
    return "other"


class NodeTimes:
    """Only count intervals with observed boundaries for this prompt."""
    def __init__(self,graph):
        self.nodes={str(key):stage_name(str(node.get("class_type","")))
                    for key,node in graph.items() if isinstance(node,dict)}
        self.last=None
        self.times={}

    def enter(self,node,now):
        if self.last:
            previous,then=self.last
            if now>=then:
                self.times[previous]=round(self.times.get(previous,0)+now-then,4)
        self.last=(self.nodes.get(str(node),"other"),now) if node is not None else None


def report_status(records,config,limit=12):
    data=snapshot(config)
    decisions=schedule(data)
    recent=records.feed(newest=True,limit=limit)["items"]
    notes=list(decisions["alerts"])
    latest=next((r for r in recent if not r["saving_only"] and not r["reused"]),None)
    if latest:
        t=latest["timing"]
        if t.get("queue_s",0)>max(2,t.get("execution_s",0)):
            notes.append("最近一张的 ComfyUI 排队时间超过执行时间")
        if t.get("stages_s",{}).get("vae_decode",0)>max(1,t.get("execution_s",0)*.3):
            notes.append("最近一张的解码耗时占比较高")
        if t.get("gallery_save_s",0)>2:
            notes.append("本地保存较慢，请检查输出盘")
    return dict(hardware=data,policy=decisions,notes=notes,recent=recent,failures=records.failed(limit=limit))
