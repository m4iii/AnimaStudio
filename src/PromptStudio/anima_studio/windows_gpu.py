"""Read Windows WDDM counters for the adapter with the most dedicated memory.
No child process. Sample on demand, using the adapter LUID to exclude other devices.
"""
import ctypes as c
from uuid import UUID


class Adapter(c.Structure):
    _fields_ = [("name", c.c_wchar*128), ("ids", c.c_uint32*4),
                ("dedicated", c.c_size_t), ("system", c.c_size_t), ("shared", c.c_size_t),
                ("low", c.c_uint32), ("high", c.c_uint32)]


class CounterValue(c.Structure):
    _fields_ = [("status", c.c_uint32), ("value", c.c_double)]


class CounterItem(c.Structure):
    _fields_ = [("instance", c.c_wchar_p), ("data", CounterValue)]


def adapters():
    # IDXGIFactory.EnumAdapters + IDXGIAdapter.GetDesc. Release each COM reference.
    def call(obj, index, *types):
        table = c.cast(obj, c.POINTER(c.POINTER(c.c_void_p))).contents
        return c.WINFUNCTYPE(c.c_long, c.c_void_p, *types)(table[index])
    factory = c.c_void_p()
    iid = UUID("7b7166ec-21c7-44ae-b21a-c9ae321ae369").bytes_le
    dxgi = c.WinDLL("dxgi.dll", winmode=0x800)
    if dxgi.CreateDXGIFactory(iid, c.byref(factory)):
        return
    try:
        enum = call(factory, 7, c.c_uint, c.POINTER(c.c_void_p))
        for i in range(32):
            adapter = c.c_void_p()
            if enum(factory, i, c.byref(adapter)):
                break
            try:
                info = Adapter()
                if call(adapter, 8, c.POINTER(Adapter))(adapter, c.byref(info)) == 0 and info.dedicated:
                    yield info
            finally:
                call(adapter, 2)(adapter)
    finally:
        call(factory, 2)(factory)


def counters(api, handle):
    size, count = c.c_uint32(), c.c_uint32()
    read = api.PdhGetFormattedCounterArrayW
    # PDH_FMT_DOUBLE. The instance list can grow between the two calls.
    read(handle, 0x200, c.byref(size), c.byref(count), None)
    if not 0 < size.value < 8*1024**2:
        return
    size.value += 4096
    buf = c.create_string_buffer(size.value)
    if read(handle, 0x200, c.byref(size), c.byref(count), buf):
        return
    rows = c.cast(buf, c.POINTER(CounterItem))
    for i in range(count.value):
        row = rows[i]
        if row.data.status in (0, 1) and row.instance:
            yield row.instance.lower(), row.data.value


class Gpu:
    def __init__(self):
        self.query = c.c_void_p()
        self.card = max(adapters(), key=lambda info: info.dedicated, default=None)
        if not self.card:
            return
        self.key = f"luid_0x{self.card.high:08x}_0x{self.card.low:08x}_phys_0"
        self.api = c.WinDLL("pdh.dll", winmode=0x800)
        self.mem, self.engines = c.c_void_p(), c.c_void_p()
        if self.api.PdhOpenQueryW(None, None, c.byref(self.query)):
            return
        for handle, path in ((self.mem, r"\GPU Adapter Memory(*)\Dedicated Usage"),
                             (self.engines, r"\GPU Engine(*)\Utilization Percentage")):
            if self.api.PdhAddEnglishCounterW(self.query, path, None, c.byref(handle)):
                handle.value = None

    def close(self):
        if self.query:
            self.api.PdhCloseQuery(self.query)
            self.query.value = None

    def read(self):
        if not self.query or self.api.PdhCollectQueryData(self.query):
            return {}
        result = {"source": self.card.name}
        if self.mem:
            for key, used in counters(self.api, self.mem):
                if key == self.key and used >= 0:
                    result.update(vram_total=self.card.dedicated, vram_free=max(0, self.card.dedicated-int(used)))
        if self.engines:
            totals = {}
            for key, percent in counters(self.api, self.engines):
                _, matched, engine = key.partition(self.key+"_eng_")
                if matched and percent >= 0:
                    totals[engine] = totals.get(engine, 0) + percent
            if totals:
                result["gpu_percent"] = round(min(100,max(totals.values())),1)
        return result
