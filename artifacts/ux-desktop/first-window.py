"""
When the desktop app's window first shows, seen from outside it: polls the X server (Xvfb, no window manager, so
every top-level window is a child of the root) every 2 ms for a viewable window at least MIN_W x MIN_H that was
not there when it started. Prints "ready" once it is watching, then that moment in epoch milliseconds (the clock
Date.now() reads), then exits. Prints "none" after TIMEOUT_S.
  python3 first-window.py
Started by run.ts just before it launches the app, so the time does not wait on the harness's own polling.
"""

import ctypes
import sys
import time

# The main window's smallest size (pet/desktop/window.js MIN_SIZE): the pet's own window (404 wide) is narrower.
MIN_W, MIN_H = 480, 400
TIMEOUT_S = 60
IS_VIEWABLE = 2

Window = ctypes.c_ulong


class Attributes(ctypes.Structure):
    _fields_ = [
        ("x", ctypes.c_int), ("y", ctypes.c_int), ("width", ctypes.c_int), ("height", ctypes.c_int),
        ("border_width", ctypes.c_int), ("depth", ctypes.c_int), ("visual", ctypes.c_void_p), ("root", Window),
        ("class_", ctypes.c_int), ("bit_gravity", ctypes.c_int), ("win_gravity", ctypes.c_int),
        ("backing_store", ctypes.c_int), ("backing_planes", ctypes.c_ulong), ("backing_pixel", ctypes.c_ulong),
        ("save_under", ctypes.c_int), ("colormap", ctypes.c_ulong), ("map_installed", ctypes.c_int),
        ("map_state", ctypes.c_int), ("all_event_masks", ctypes.c_long), ("your_event_mask", ctypes.c_long),
        ("do_not_propagate_mask", ctypes.c_long), ("override_redirect", ctypes.c_int), ("screen", ctypes.c_void_p),
    ]


x11 = ctypes.CDLL("libX11.so.6")
x11.XOpenDisplay.restype = ctypes.c_void_p
x11.XOpenDisplay.argtypes = [ctypes.c_char_p]
x11.XDefaultRootWindow.restype = Window
x11.XDefaultRootWindow.argtypes = [ctypes.c_void_p]
x11.XQueryTree.argtypes = [ctypes.c_void_p, Window, ctypes.POINTER(Window), ctypes.POINTER(Window),
                           ctypes.POINTER(ctypes.POINTER(Window)), ctypes.POINTER(ctypes.c_uint)]
x11.XGetWindowAttributes.argtypes = [ctypes.c_void_p, Window, ctypes.POINTER(Attributes)]
x11.XFree.argtypes = [ctypes.c_void_p]
# A window gone between listing and asking is an X error, which by default ends the process: ignored instead.
ERROR_HANDLER = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p)(lambda display, event: 0)
x11.XSetErrorHandler(ERROR_HANDLER)

display = x11.XOpenDisplay(None)
if not display:
    sys.exit("no X display")
root = x11.XDefaultRootWindow(display)


def shown():
    root_back, parent, children, count = Window(), Window(), ctypes.POINTER(Window)(), ctypes.c_uint()
    if not x11.XQueryTree(display, root, ctypes.byref(root_back), ctypes.byref(parent), ctypes.byref(children), ctypes.byref(count)):
        return set()
    found = set()
    attributes = Attributes()
    for i in range(count.value):
        window = children[i]
        if x11.XGetWindowAttributes(display, window, ctypes.byref(attributes)) and attributes.map_state == IS_VIEWABLE \
                and attributes.width >= MIN_W and attributes.height >= MIN_H:
            found.add(window)
    if children:
        x11.XFree(children)
    return found


before = shown()
print("ready", flush=True)
# By the clock: each look at the X server takes time of its own besides the sleep.
deadline = time.monotonic() + TIMEOUT_S
while time.monotonic() < deadline:
    if shown() - before:
        print(int(time.time() * 1000), flush=True)
        break
    time.sleep(0.002)
else:
    print("none", flush=True)
