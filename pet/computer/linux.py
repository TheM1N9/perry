"""Opt-in desktop adapter. A Wayland session never falls back to XWayland."""
import base64
import io
import json
import os
import sys
import time
import uuid


def window(name=None, active=False):
    import pyatspi as ax
    for app in ax.Registry.getDesktop(0):
        if name and app.name.casefold() != name.casefold():
            continue
        for item in app:
            if item.getState().contains(ax.STATE_ACTIVE) or (name and not active):
                return app, item
    raise ValueError("No matching active accessible window.")


def tree(name):
    import pyatspi as ax
    app, root = window(name)
    nodes = []

    def walk(item, depth):
        role = item.getRoleName()
        private = item.getRole() == ax.ROLE_PASSWORD_TEXT
        node = dict(depth=depth, role=role, name="" if private else item.name[:160])
        if item.getState().contains(ax.STATE_FOCUSED):
            node["focused"] = True
        if "Component" in item.get_interfaces():
            x, y, w, h = item.queryComponent().getExtents(ax.DESKTOP_COORDS)
            node["bounds"] = dict(x=x, y=y, width=w, height=h)
        nodes.append(node)
        if depth < 12 and not private:
            for child in item:
                if len(nodes) >= 200:
                    break
                if child:
                    walk(child, depth + 1)

    walk(root, 0)
    return dict(app=app.name, nodes=nodes)


def strokes(r):
    from gi.repository import Gdk
    if r["action"] == "type":
        return [[Gdk.unicode_to_keyval(ord(c))] for c in r["text"]]
    names = {"cmd": "Super_L", "ctrl": "Control_L", "alt": "Alt_L", "shift": "Shift_L",
             "enter": "Return", "backspace": "BackSpace", "pageup": "Page_Up",
             "pagedown": "Page_Down", "space": "space"}
    return [[Gdk.keyval_from_name(names.get(k, k.title() if len(k) > 1 else k))
             for k in r["key"].lower().split("+")]]


def check_target(r):
    import pyatspi as ax
    _, target = window(r["app"], active=True)
    if "x" in r and not target.queryComponent().contains(r["x"], r["y"], ax.DESKTOP_COORDS):
        raise ValueError("Point is outside the requested window.")


def watch(hint=None):
    # XI2.1 supplies the physical source id on raw events, including those
    # delivered while another window owns a grab. Ignore the XTest slaves.
    import select
    import struct

    from Xlib import display
    from Xlib.ext import ge
    from Xlib.ext import xinput as xi
    d = display.Display()
    try:
        if hint:
            import pyatspi as ax
            try:
                _, target = window(hint["app"], active=True)
                component = target.queryComponent()
                initial = tuple(component.getExtents(ax.DESKTOP_COORDS))
                if not component.contains(int(hint["x"] + hint["width"] / 2),
                                          int(hint["y"] + hint["height"] / 2), ax.DESKTOP_COORDS):
                    raise ValueError("Wrong window")
            except Exception:
                print("W", end="", flush=True)
                return

            def current():
                return (target.getState().contains(ax.STATE_ACTIVE)
                        and tuple(component.getExtents(ax.DESKTOP_COORDS)) == initial)

        opcode = d.query_extension(xi.extname).major_opcode
        version = xi.XIQueryVersion(display=d.display, opcode=opcode, major_version=2, minor_version=1)
        if (version.major_version, version.minor_version) < (2, 1):
            raise ValueError("Owner input detection requires XInput 2.1.")
        synthetic = {dev.deviceid for dev in d.xinput_query_device(xi.AllDevices).devices
                     if "XTEST" in dev.name.upper()}
        escape = d.keysym_to_keycode(0xff1b)
        mask = xi.RawButtonPressMask | xi.RawKeyPressMask
        if not hint:
            mask |= xi.RawMotionMask
        d.screen().root.xinput_select_events([(xi.AllMasterDevices, mask)])
        d.sync()
        print("R", end="", flush=True)
        while True:
            if not d.pending_events():
                ready = select.select([d, sys.stdin], [], [], .25 if hint else None)[0]
                if sys.stdin in ready or (not ready and hint and not current()):
                    return
                if not ready:
                    continue
            event = d.next_event()
            if event.type != ge.GenericEventCode or event.extension != opcode:
                continue
            # python-xlib leaves the raw event body (after the GE header) as bytes.
            detail, source, flags = struct.unpack_from("=6xIH2xI", event.data)
            if source not in synthetic:
                if hint:
                    if event.evtype == xi.RawMotion:
                        continue
                    if event.evtype != xi.RawButtonPress or detail != 1 or not current():
                        return
                    pos = d.screen().root.query_pointer()
                    hit = (0 <= pos.root_x - hint["x"] < hint["width"]
                           and 0 <= pos.root_y - hint["y"] < hint["height"]
                           and component.contains(pos.root_x, pos.root_y, ax.DESKTOP_COORDS))
                    print("C" if hit else "X", end="", flush=True)
                    continue
                esc = event.evtype == xi.RawKeyPress and detail == escape and not flags & xi.KeyRepeat
                print("E" if esc else "M" if event.evtype == xi.RawMotion else "I", end="", flush=True)
    finally:
        d.close()


def x11(r):
    from Xlib import X, display
    from Xlib.ext import xtest
    d = display.Display()
    root = d.screen().root
    try:
        if r["action"] == "screenshot":
            from PIL import Image
            target = root
            x = y = 0
            if r["which"] == "window":
                _, frame = window(r.get("app"))
                prop = root.get_full_property(d.intern_atom("_NET_ACTIVE_WINDOW"), X.AnyPropertyType)
                target = d.create_resource_object("window", prop.value[0])
                pid = target.get_full_property(d.intern_atom("_NET_WM_PID"), X.AnyPropertyType)
                if not pid or pid.value[0] != frame.get_process_id():
                    raise ValueError("Bring the requested window to the front.")
                pos = root.translate_coords(target, 0, 0)
                x, y = pos.x, pos.y
            rect = target.get_geometry()
            size = rect.width, rect.height
            raw = target.get_image(0, 0, *size, X.ZPixmap, 0xffffffff)
            image = Image.frombytes("RGB", size, raw.data, "raw", "BGRX")
            output = io.BytesIO()
            image.save(output, format="PNG")
            return dict(image=base64.b64encode(output.getvalue()).decode(),
                        bounds=dict(x=x, y=y, width=size[0], height=size[1]))
        check_target(r)
        if r["action"] in ("type", "key"):
            chords = []
            for stroke in strokes(r):
                chord = []
                for sym in stroke:
                    code = d.keysym_to_keycode(sym)
                    if not code or sym not in (d.keycode_to_keysym(code, 0), d.keycode_to_keysym(code, 1)):
                        raise ValueError("Character unavailable on this keyboard layout.")
                    if d.keycode_to_keysym(code, 0) != sym:
                        chord.append(d.keysym_to_keycode(0xffe1))
                    chord.append(code)
                chords.append(chord)
            for chord in chords:
                for code in chord:
                    xtest.fake_input(d, X.KeyPress, code)
                for code in reversed(chord):
                    xtest.fake_input(d, X.KeyRelease, code)
        elif r["action"] in ("click", "scroll"):
            frames = r.get("frames", 0)
            if frames:
                start = d.screen().root.query_pointer()
                for i in range(1, frames + 1):
                    xtest.fake_input(d, X.MotionNotify,
                                     x=round(start.root_x + (r["x"] - start.root_x) * i / frames),
                                     y=round(start.root_y + (r["y"] - start.root_y) * i / frames))
                    d.sync()
                    time.sleep(.016)
                check_target(r)
            else:
                xtest.fake_input(d, X.MotionNotify, x=r["x"], y=r["y"])
            lines = r.get("lines", 0)
            button = (5 if lines > 0 else 4) if lines else (3 if r["button"] == "right" else 1)
            for _ in range(abs(lines) or 1):
                xtest.fake_input(d, X.ButtonPress, button)
                xtest.fake_input(d, X.ButtonRelease, button)
        else:
            raise ValueError("Unsupported input.")
        d.sync()
        return dict(ok=True)
    finally:
        d.close()


def pipewire(fd, stream):
    import gi
    gi.require_version("Gst", "1.0")
    from gi.repository import Gst
    Gst.init(None)
    pipeline = Gst.parse_launch(f"pipewiresrc fd={int(fd)} path={int(stream)} ! videoconvert ! pngenc ! appsink name=out max-buffers=1 drop=true")
    try:
        pipeline.set_state(Gst.State.PLAYING)
        sample = pipeline.get_by_name("out").emit("try-pull-sample", 4 * Gst.SECOND)
        if not sample:
            raise ValueError("No PipeWire frame.")
        buf = sample.get_buffer()
        return base64.b64encode(buf.extract_dup(0, buf.get_size())).decode()
    finally:
        pipeline.set_state(Gst.State.NULL)
        os.close(fd)


def wayland(r):
    import dbus
    from dbus.mainloop.glib import DBusGMainLoop
    from gi.repository import GLib
    DBusGMainLoop(set_as_default=True)
    bus = dbus.SessionBus()
    service = "org.freedesktop.portal.Desktop"
    obj = bus.get_object(service, "/org/freedesktop/portal/desktop")
    remote = dbus.Interface(obj, "org.freedesktop.portal.RemoteDesktop")
    cast = dbus.Interface(obj, "org.freedesktop.portal.ScreenCast")

    def ask(method, *args, **options):
        loop = GLib.MainLoop()
        answer = []
        token = "perry" + uuid.uuid4().hex
        sender = bus.get_unique_name()[1:].replace(".", "_")
        path = f"/org/freedesktop/portal/desktop/request/{sender}/{token}"

        def receive(code, result):
            answer.extend((code, result))
            loop.quit()

        match = bus.add_signal_receiver(receive, "Response", "org.freedesktop.portal.Request",
                                        bus_name=service, path=path)
        try:
            method(*args, dbus.Dictionary(dict(options, handle_token=token), signature="sv"))
            loop.run()
            if answer[0]:
                raise ValueError("Desktop portal declined.")
            return answer[1]
        finally:
            match.remove()

    capture = r["action"] == "screenshot"
    portal = cast if capture else remote
    session = dbus.ObjectPath(ask(portal.CreateSession, session_handle_token="perry" + uuid.uuid4().hex)["session_handle"])
    try:
        keyboard = r["action"] in ("type", "key")
        if not capture:
            ask(remote.SelectDevices, session, types=dbus.UInt32(1 if keyboard else 2))
        if capture or not keyboard:
            ask(cast.SelectSources, session, types=dbus.UInt32(2 if capture and r["which"] == "window" else 1))
        result = ask(portal.Start, session, "")
        if capture:
            stream, props = result["streams"][0]
            fd = cast.OpenPipeWireRemote(session, {}).take()
            return dict(image=pipewire(fd, stream), size=props.get("size"), position=props.get("position"))
        check_target(r)
        if keyboard:
            for chord in strokes(r):
                for sym in chord:
                    remote.NotifyKeyboardKeysym(session, {}, sym, 1)
                for sym in reversed(chord):
                    remote.NotifyKeyboardKeysym(session, {}, sym, 0)
        else:
            stream, props = result["streams"][0]
            x, y = props.get("position", (0, 0))
            remote.NotifyPointerMotionAbsolute(session, {}, stream, float(r["x"]-x), float(r["y"]-y))
            if r["action"] == "click":
                for state in (1, 0):
                    remote.NotifyPointerButton(session, {}, 273 if r["button"] == "right" else 272, state)
            elif r["action"] == "scroll":
                remote.NotifyPointerAxisDiscrete(session, {}, 0, r["lines"])
        return dict(ok=True)
    finally:
        dbus.Interface(bus.get_object(service, session), "org.freedesktop.portal.Session").Close()


def perform(r):
    import gi
    gi.require_version("Gdk", "3.0")
    if r["action"] == "read_ui":
        return tree(r.get("app"))
    if r["action"] == "open_app":
        from gi.repository import Gio
        for info in Gio.AppInfo.get_all():
            if r["app"] in (info.get_name(), info.get_id()):
                return dict(ok=info.launch([], None))
        raise ValueError("Desktop app not found.")
    if os.getenv("WAYLAND_DISPLAY") or os.getenv("XDG_SESSION_TYPE") == "wayland":
        return wayland(r)
    return x11(r)


if __name__ == "__main__":
    if sys.argv[1:] in (["--watch"], ["--point"]):
        watch(json.loads(sys.stdin.readline()) if sys.argv[1] == "--point" else None)
        sys.exit()
    try:
        print(json.dumps(perform(json.load(sys.stdin))))
    except Exception as error:
        print(json.dumps(dict(error=str(error))))
