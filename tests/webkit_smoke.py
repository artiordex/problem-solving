# 파일명: webkit_smoke.py
# 경로: tests/webkit_smoke.py
# 목적: 임시 WebKitGTK 프로필에서 합성 연구 저장·지도·검토·확정·인계 버튼을 실제 실행함
# 작성자: AI전략팀
# 작성일: 2026-12-27
# 수정일: 2026-12-27

import atexit
import os
import resource
import sys
import tempfile
from ctypes import (
    CDLL,
    CFUNCTYPE,
    POINTER,
    byref,
    c_char_p,
    c_long,
    c_void_p,
    string_at,
)

resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
# 별도 임시 프로필과 Gtk 오프스크린 창만 사용함
profile = tempfile.TemporaryDirectory(prefix="ksolve-webkit-")
atexit.register(profile.cleanup)
os.environ.update(
    HOME=profile.name,
    XDG_CONFIG_HOME=profile.name + "/config",
    XDG_CACHE_HOME=profile.name + "/cache",
    XDG_DATA_HOME=profile.name + "/data",
    GDK_BACKEND="x11",
    LIBGL_ALWAYS_SOFTWARE="1",
    WEBKIT_DISABLE_COMPOSITING_MODE="1",
    NO_PROXY="127.0.0.1",
    no_proxy="127.0.0.1",
    http_proxy="http://127.0.0.1:1",
    https_proxy="http://127.0.0.1:1",
)
import gi

gi.require_version("Gtk", "3.0")
from pathlib import Path

from gi.repository import GLib, Gtk

sys.path.insert(0, str(Path(__file__).resolve().parent))
from acceptance import ServerCase

# 시스템 이미지에 WebKit2 introspection 바인딩이 없어 배포판에 설치된 WebKitGTK 4.1 C ABI를 호출함
w = CDLL("libwebkit2gtk-4.1.so.0")
ptr = c_void_p
string = c_char_p


def native(name, restype, *args):
    fn = getattr(w, name)
    fn.argtypes = list(args)
    fn.restype = restype
    return fn


create = native("webkit_web_context_new_ephemeral", ptr)
webview = native("webkit_web_view_new_with_context", ptr, ptr)
load = native("webkit_web_view_load_uri", None, ptr, string)
evaluate = native(
    "webkit_web_view_evaluate_javascript", None, ptr, string, c_long, string, string, ptr, ptr, ptr
)
finish = native("webkit_web_view_evaluate_javascript_finish", ptr, ptr, ptr, POINTER(ptr))
value_text = native("jsc_value_to_string", ptr, ptr)
release = native("g_object_unref", None, ptr)
free = native("g_free", None, ptr)


class Browser(ServerCase):
    def runTest(self):
        print(
            "WebKitGTK %s.%s.%s"
            % (w.webkit_get_major_version(), w.webkit_get_minor_version(), w.webkit_get_micro_version()),
            flush=True,
        )
        session = self.api("POST", "/api/launch", role="editor")["ticket"]
        context = create()
        view = webview(context)
        window = Gtk.OffscreenWindow()
        window.set_default_size(1360, 900)
        widget = gi._gi.pygobject_new_full(view, False)
        window.add(widget)
        window.show_all()
        loop = GLib.MainLoop()
        script = """(()=>{
        const visible = el=>el.getBoundingClientRect().width>0
        const find = label=>[...document.querySelectorAll('button')].find(el=>visible(el)&&el.textContent.trim()===label)
        if(!document.querySelector('.workspace h1'))return document.querySelector('[role=alert]')?'FAIL_OPEN':'waiting'
        if(location.hash)return 'FAIL_HASH'
        if(document.querySelector('[role=alert]'))return 'FAIL_ALERT'
        const go=label=>[...document.querySelectorAll('nav button')].find(el=>visible(el)&&el.textContent.includes(label))?.click()
        const step=window.checkStep||0
        if(step===0&&find('연구 저장')){
            find('연구 저장').click(); window.checkStep=1; return 'create'
        }
        if(step===1&&document.querySelector('.version')?.textContent==='v1'){
            go('지역 진단');window.checkStep=2;return 'saved'
        }
        if(step===2&&find('합성 경계 예시 보기')){
            find('합성 경계 예시 보기').click();window.checkStep=3;return 'map'
        }
        if(step===3&&document.querySelector('.boundary-view')?.textContent.includes('325명')){
            go('실행안');window.checkStep=4;return 'mapped'
        }
        if(step===4&&find('실행안 확정')){
            find('실행안 확정').click();window.checkStep=5;return 'review'
        }
        if(step===5&&document.querySelector('dialog[open] input[type=checkbox]')){
            document.querySelector('dialog[open] input[type=checkbox]').click();window.checkStep=6;return 'checked'
        }
        if(step===6&&find('확정 기록')&&!find('확정 기록').disabled){
            find('확정 기록').click();window.checkStep=7;return 'confirming'
        }
        if(step===7&&document.querySelector('.version')?.textContent==='v2'&&find('Kdoc 초안 받기')&&find('열람 링크 만들기'))return 'passed'
        return 'phase'+step
        })()""".encode()
        last = []

        @CFUNCTYPE(None, ptr, ptr, ptr)
        def callback(source, res, params):
            error = ptr()
            value = finish(source, res, byref(error))
            if value:
                contents = value_text(value)
                outcome = string_at(contents).decode()
                free(contents)
                release(value)
                if not last or last[-1] != outcome:
                    last.append(outcome)
                    print(outcome, flush=True)
                if outcome.startswith("FAIL") or outcome == "passed":
                    loop.quit()
                    return
            GLib.timeout_add(200, check)

        def check():
            evaluate(view, script, -1, None, None, None, callback, None)
            return False

        uri = "http://127.0.0.1:%s/#ticket=%s" % (self.port, session)
        load(view, uri.encode())
        GLib.timeout_add(300, check)
        GLib.timeout_add_seconds(35, lambda: loop.quit())
        loop.run()
        window.destroy()
        self.assertEqual(last[-1:] or [], ["passed"])


if __name__ == "__main__":
    result = Browser().run()
    for _, error in result.failures + result.errors:
        print(error[-520:])
    sys.exit(0 if result.wasSuccessful() else 1)
