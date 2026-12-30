# -*- coding: utf-8 -*-
"""Agent 用量监控 · 独立窗口（基于系统 WebView2，不打开浏览器）

启动流程：
1. 双击启动先弹一个「正在加载中，请稍后…」的小窗；
2. 后台完成采集与本地服务启动后再显示主窗口；
3. 单实例：如果已经有一个在运行，直接把已有窗口还原/置前，不再重复开窗。
"""
import ctypes
import os
import sys
import time
import shutil
import subprocess
import urllib.request

APP_DIR = os.path.dirname(os.path.abspath(__file__))
BASE_DIR = os.path.dirname(APP_DIR)
sys.path.insert(0, os.path.join(APP_DIR, "pydeps"))

def _resolve_skill_dir():
    cands = []
    env_dir = os.environ.get("USAGE_SKILL_DIR")
    if env_dir:
        cands.append(env_dir)
    cands.extend([
        os.path.abspath(os.path.join(BASE_DIR, "..", "skill")),
        os.path.abspath(os.path.join(BASE_DIR, "skill")),
        os.path.expandvars(r"%USERPROFILE%\.workbuddy\skills\agent-usage-monitor"),
        os.path.expandvars(r"%USERPROFILE%\.workbuddy\skills\token-2026-12-28__skillhub"),
    ])
    for p in cands:
        p = os.path.abspath(os.path.expandvars(p))
        if os.path.isfile(os.path.join(p, "collect.mjs")) and os.path.isfile(os.path.join(p, "server.mjs")):
            return p
    skills_root = os.path.expandvars(r"%USERPROFILE%\.workbuddy\skills")
    if os.path.isdir(skills_root):
        for name in os.listdir(skills_root):
            p = os.path.join(skills_root, name)
            if os.path.isfile(os.path.join(p, "collect.mjs")) and os.path.isfile(os.path.join(p, "server.mjs")):
                return p
    return os.path.abspath(os.path.expandvars(cands[0]))


SKILL_DIR = _resolve_skill_dir()
COLLECT = os.path.join(SKILL_DIR, "collect.mjs")
SERVER = os.path.join(SKILL_DIR, "server.mjs")
NODE_CANDIDATES = [
    os.path.expandvars(r"%USERPROFILE%\.workbuddy\binaries\node\versions\22.23.4-6\node.exe"),
    shutil.which("node") or "",
]
PORTS = list(range(51873, 51894))
CREATE_NO_WINDOW = 0x08000000
LOG = os.path.join(BASE_DIR, "last_run.log")

WINDOW_TITLE = "Agent 用量监控"
MUTEX_NAME = "Local\\DoubaoUsageMonitorApp"

SPLASH_HTML = """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Agent 用量监控</title><style>
html,body{margin:0;height:100%;overflow:hidden;}
body{display:flex;align-items:center;justify-content:center;background:#f5f6f8;
  font-family:"Microsoft YaHei","Segoe UI",sans-serif;color:#1f2329;user-select:none;}
.box{display:flex;align-items:center;gap:14px;padding:0 18px;}
.spin{width:26px;height:26px;flex:0 0 26px;border:3px solid rgba(0,102,255,.18);border-top-color:#0066ff;
  border-radius:50%;animation:r .9s linear infinite;}
@keyframes r{to{transform:rotate(360deg)}}
.t1{font-size:15px;font-weight:600;line-height:22px;}
.t2{font-size:12px;color:rgba(0,0,0,.45);margin-top:3px;}
</style></head><body>
<div class="box"><div class="spin"></div>
<div><div class="t1">正在加载中，请稍后…</div><div class="t2">正在采集用量数据并启动本地服务</div></div></div>
</body></html>"""


def log(msg):
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + str(msg) + "\n")
    except Exception:
        pass


def find_node():
    for p in NODE_CANDIDATES:
        if p and os.path.exists(p):
            return p
    return "node"


def check_port(port, timeout=0.6):
    try:
        with urllib.request.urlopen("http://127.0.0.1:%d/" % port, timeout=timeout) as r:
            return r.status == 200
    except Exception:
        return False


def find_server():
    for p in PORTS:
        if check_port(p):
            return "http://127.0.0.1:%d/" % p
    return ""


def run_collect(node):
    try:
        subprocess.run(
            [node, COLLECT],
            cwd=SKILL_DIR,
            timeout=30,
            creationflags=CREATE_NO_WINDOW,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except Exception as e:
        log("collect failed: %r" % (e,))


def ensure_server(node):
    url = find_server()
    if url:
        return url, None
    try:
        flags = CREATE_NO_WINDOW | 0x00000008 | 0x01000000  # DETACHED_PROCESS | CREATE_BREAKAWAY_FROM_JOB
        try:
            proc = subprocess.Popen(
                [node, SERVER],
                cwd=SKILL_DIR,
                creationflags=flags,
                close_fds=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except Exception:
            proc = subprocess.Popen(
                [node, SERVER],
                cwd=SKILL_DIR,
                creationflags=CREATE_NO_WINDOW,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
    except Exception as e:
        log("start server failed: %r" % (e,))
        return "", None
    for _ in range(40):
        time.sleep(0.25)
        url = find_server()
        if url:
            return url, None  # 本地服务交由后台独立常驻，窗口关闭时不终止
        if proc.poll() is not None:
            log("server exited early code=%s" % proc.returncode)
            return "", None
    return "", None


def focus_existing_window():
    """把已经运行的那个实例窗口还原并置前；找不到窗口时返回 False"""
    user32 = ctypes.windll.user32
    hwnd = user32.FindWindowW(None, WINDOW_TITLE)
    if not hwnd:
        # 另一个实例可能还在「加载中」阶段，稍等重试几次
        for _ in range(15):
            time.sleep(0.3)
            hwnd = user32.FindWindowW(None, WINDOW_TITLE)
            if hwnd:
                break
    if not hwnd:
        return False
    SW_SHOW = 5
    SW_RESTORE = 9
    SW_MINIMIZE = 6
    try:
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, SW_RESTORE)
        else:
            # 先最小化再还原：既能让被遮挡的窗口回到前台，也能让任务栏闪烁提示
            user32.ShowWindow(hwnd, SW_MINIMIZE)
            user32.ShowWindow(hwnd, SW_RESTORE)
        user32.ShowWindow(hwnd, SW_SHOW)
        # 发一次 Alt 键解除前台锁，SetForegroundWindow 才更稳
        try:
            user32.keybd_event(0x12, 0, 0, 0)
            user32.keybd_event(0x12, 0, 2, 0)
        except Exception:
            pass
        user32.SetForegroundWindow(hwnd)
        user32.BringWindowToTop(hwnd)
        return True
    except Exception:
        return False


def acquire_single_instance():
    """拿到单实例互斥体返回 (True, handle)；已有实例则尝试置前并返回 (False, handle)"""
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.restype = ctypes.c_void_p
    kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_bool, ctypes.c_wchar_p]
    handle = kernel32.CreateMutexW(None, False, MUTEX_NAME)
    err = ctypes.get_last_error()
    ERROR_ALREADY_EXISTS = 183
    if handle and err == ERROR_ALREADY_EXISTS:
        return False, handle
    return True, handle


def main():
    ok, _mutex_handle = acquire_single_instance()
    if not ok:
        focused = focus_existing_window()
        log("already running -> %s" % ("focus existing window" if focused else "existing window not found"))
        return

    import webview

    state = {"proc": None}

    splash = webview.create_window(
        WINDOW_TITLE,
        html=SPLASH_HTML,
        width=360,
        height=132,
        frameless=True,
        easy_drag=True,
        on_top=True,
        resizable=False,
        background_color="#f5f6f8",
    )

    def boot():
        node = find_node()
        run_collect(node)
        url, proc = ensure_server(node)
        if not url:
            url = "http://127.0.0.1:51873/"
        state["proc"] = proc
        log("launch %s node=%s" % (url, node))
        webview.create_window(
            WINDOW_TITLE,
            url,
            width=1440,
            height=920,
            min_size=(1080, 700),
            background_color="#f5f6f8",
        )
        try:
            splash.destroy()
        except Exception:
            pass

    try:
        icon_path = os.path.join(APP_DIR, "icon.ico")
        # 固定持久化 WebView2 配置目录 + 关闭 GPU 加速，避免临时配置损坏或 GPU 内存耗尽导致页面「Out of Memory」
        storage_dir = os.path.join(
            os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"),
            "UsageMonitor", "WebView2",
        )
        try:
            os.makedirs(storage_dir, exist_ok=True)
        except Exception:
            storage_dir = None
        os.environ.setdefault(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--disable-gpu --js-flags=--max-old-space-size=4096",
        )
        webview.start(
            boot,
            gui="edgechromium",
            debug=False,
            icon=icon_path if os.path.isfile(icon_path) else None,
            private_mode=False,
            storage_path=storage_dir,
        )
    finally:
        proc = state.get("proc")
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
            except Exception:
                pass
        log("exit")


if __name__ == "__main__":
    main()