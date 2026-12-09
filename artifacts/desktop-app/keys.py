"""
Real key presses on the check's own X display (XTest), and a stand-in for
another app holding a shortcut (XGrabKey). One command a line on stdin, each
answered "ok" on stdout:
  down <keysym> | up <keysym>      press or let go of a key
  grab <keysym> | ungrab <keysym>  hold, or give up, Ctrl+Alt+<keysym> as another app would
"""

import ctypes
import os
import sys

x = ctypes.CDLL("libX11.so.6")
xtst = ctypes.CDLL("libXtst.so.6")
x.XOpenDisplay.restype = ctypes.c_void_p
x.XOpenDisplay.argtypes = [ctypes.c_char_p]
x.XStringToKeysym.restype = ctypes.c_ulong
x.XStringToKeysym.argtypes = [ctypes.c_char_p]
x.XKeysymToKeycode.restype = ctypes.c_ubyte
x.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
x.XDefaultRootWindow.restype = ctypes.c_ulong
x.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
x.XGrabKey.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_uint, ctypes.c_ulong, ctypes.c_int, ctypes.c_int, ctypes.c_int]
x.XUngrabKey.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_uint, ctypes.c_ulong]
x.XSync.argtypes = [ctypes.c_void_p, ctypes.c_int]
xtst.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]

display = x.XOpenDisplay(os.environ["DISPLAY"].encode())
if not display:
    sys.exit("no display")
root = x.XDefaultRootWindow(display)
CONTROL, ALT, NUM_LOCK, CAPS_LOCK, ASYNC = 4, 8, 16, 2, 1

for line in sys.stdin:
    command, name = line.split()
    keysym = x.XStringToKeysym(name.encode())
    code = x.XKeysymToKeycode(display, keysym)
    if not code:
        print(f"no key {name}", flush=True)
        continue
    if command in ("down", "up"):
        xtst.XTestFakeKeyEvent(display, code, command == "down", 0)
    else:
        for extra in (0, NUM_LOCK, CAPS_LOCK, NUM_LOCK | CAPS_LOCK):
            if command == "grab":
                x.XGrabKey(display, code, CONTROL | ALT | extra, root, 1, ASYNC, ASYNC)
            else:
                x.XUngrabKey(display, code, CONTROL | ALT | extra, root)
    x.XSync(display, 0)
    print("ok", flush=True)
