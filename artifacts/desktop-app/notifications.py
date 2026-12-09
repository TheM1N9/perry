"""A stand-in desktop notification daemon for run.ts, on a private D-Bus.

Prints one JSON line per notification shown or taken down. A line "click <id>"
on stdin clicks one, as a desktop does (ActionInvoked "default"); "action <id> <key>"
presses one of its buttons.
"""

import json
import sys

from gi.repository import Gio, GLib

NAME = "org.freedesktop.Notifications"
PATH = "/org/freedesktop/Notifications"
SPEC = """<node><interface name="org.freedesktop.Notifications">
  <method name="GetCapabilities"><arg direction="out" type="as"/></method>
  <method name="GetServerInformation"><arg direction="out" type="s"/><arg direction="out" type="s"/><arg direction="out" type="s"/><arg direction="out" type="s"/></method>
  <method name="Notify">
    <arg direction="in" type="s"/><arg direction="in" type="u"/><arg direction="in" type="s"/><arg direction="in" type="s"/>
    <arg direction="in" type="s"/><arg direction="in" type="as"/><arg direction="in" type="a{sv}"/><arg direction="in" type="i"/>
    <arg direction="out" type="u"/>
  </method>
  <method name="CloseNotification"><arg direction="in" type="u"/></method>
  <signal name="NotificationClosed"><arg type="u"/><arg type="u"/></signal>
  <signal name="ActionInvoked"><arg type="u"/><arg type="s"/></signal>
</interface></node>"""

last = 0


def say(**event):
    print(json.dumps(event), flush=True)


def on_call(connection, _sender, _path, _interface, method, parameters, invocation):
    global last
    if method == "GetCapabilities":
        invocation.return_value(GLib.Variant("(as)", (["actions", "body"],)))
    elif method == "GetServerInformation":
        invocation.return_value(GLib.Variant("(ssss)", ("perry-e2e", "perry", "1", "1.2")))
    elif method == "Notify":
        _app, replaces, _icon, title, body, actions, _hints, _timeout = parameters.unpack()
        if replaces:
            number = replaces
        else:
            last += 1
            number = last
        say(event="shown", id=number, title=title, body=body, actions=actions)
        invocation.return_value(GLib.Variant("(u)", (number,)))
    elif method == "CloseNotification":
        (number,) = parameters.unpack()
        say(event="closed", id=number)
        invocation.return_value(None)
        connection.emit_signal(None, PATH, NAME, "NotificationClosed", GLib.Variant("(uu)", (number, 3)))


def on_input(channel, condition, connection):
    line = sys.stdin.readline()
    if not line:
        loop.quit()
        return False
    words = line.split()
    if len(words) == 2 and words[0] == "click":
        connection.emit_signal(None, PATH, NAME, "ActionInvoked", GLib.Variant("(us)", (int(words[1]), "default")))
        say(event="clicked", id=int(words[1]))
    elif len(words) == 3 and words[0] == "action":
        # One of the notification's own buttons (its key, as Notify listed it), as a desktop does.
        connection.emit_signal(None, PATH, NAME, "ActionInvoked", GLib.Variant("(us)", (int(words[1]), words[2])))
        say(event="action", id=int(words[1]), key=words[2])
    return True


def on_bus(connection, _name):
    connection.register_object(PATH, Gio.DBusNodeInfo.new_for_xml(SPEC).interfaces[0], on_call, None, None)
    GLib.io_add_watch(sys.stdin.fileno(), GLib.IO_IN | GLib.IO_HUP, on_input, connection)


loop = GLib.MainLoop()
Gio.bus_own_name(Gio.BusType.SESSION, NAME, Gio.BusNameOwnerFlags.NONE, on_bus, lambda *_: say(event="ready"), lambda *_: loop.quit())
loop.run()
