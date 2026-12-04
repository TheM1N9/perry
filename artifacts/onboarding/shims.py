#!/usr/bin/python3 -I
"""
systemd's user manager, as far as `perry start` and `perry stop` use it (scripts/service.ts), for the onboarding
check (run.ts): its room has no session manager to talk to, and the owner's own must never be touched. Linked as
`systemctl` and `journalctl`. A unit runs as systemd would run it: its ExecStart, in its WorkingDirectory, with a
manager's bare environment plus the unit's Environment= lines, in a session of its own, its output in a log.
"""
import os
import shlex
import signal
import subprocess
import sys
import time

STATE = os.path.join(os.environ.get("XDG_RUNTIME_DIR") or "/tmp", "fake-systemd")
UNITS = os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.environ["HOME"], ".config"), "systemd", "user")
os.makedirs(STATE, exist_ok=True)


def pid_of(unit):
    try:
        pid = int(open(os.path.join(STATE, unit + ".pid")).read())
        os.kill(pid, 0)
        return pid
    except (OSError, ValueError):
        return None


def words(value):
    """A unit's quoted words (service.ts, unitWord): %% is %, $$ is $."""
    return [word.replace("%%", "%").replace("$$", "$") for word in shlex.split(value)]


def parse(unit):
    command, cwd, env = None, None, {}
    for line in open(os.path.join(UNITS, unit)):
        line = line.rstrip("\n")
        if line.startswith("ExecStart="):
            command = words(line[len("ExecStart="):])
        elif line.startswith("WorkingDirectory="):
            cwd = line[len("WorkingDirectory="):].replace("%%", "%")
        elif line.startswith("Environment="):
            for pair in words(line[len("Environment="):]):
                key, _, value = pair.partition("=")
                env[key] = value
    return command, cwd, env


def start(unit):
    if pid_of(unit):
        return 0
    command, cwd, extra = parse(unit)
    env = {name: os.environ[name] for name in ("HOME", "USER", "LOGNAME", "LANG", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME") if name in os.environ}
    env["PATH"] = "/usr/local/bin:/usr/bin:/bin"
    env.update(extra)
    log = open(os.path.join(STATE, unit + ".log"), "ab")
    child = subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    open(os.path.join(STATE, unit + ".pid"), "w").write(str(child.pid))
    return 0


def stop(unit):
    pid = pid_of(unit)
    if not pid:
        return 0
    os.killpg(pid, signal.SIGTERM)
    for _ in range(100):
        if not pid_of(unit):
            break
        time.sleep(0.1)
    else:
        os.killpg(pid, signal.SIGKILL)
    try:
        os.remove(os.path.join(STATE, unit + ".pid"))
    except OSError:
        pass
    return 0


def main():
    name = os.path.basename(sys.argv[0])
    args = [arg for arg in sys.argv[1:] if arg not in ("--user", "--no-pager")]
    if name == "journalctl":
        unit = args[args.index("-u") + 1] if "-u" in args else "perry-runner.service"
        try:
            sys.stdout.write("".join(open(os.path.join(STATE, unit + ".log"), errors="replace").readlines()[-200:]))
        except OSError:
            pass
        return 0
    verb, rest = args[0], args[1:]
    units = [arg for arg in rest if arg.endswith(".service")]
    if verb in ("daemon-reload", "enable"):
        return 0
    if verb == "start":
        return start(units[0])
    if verb == "restart":
        stop(units[0])
        return start(units[0])
    if verb == "stop":
        return stop(units[0])
    if verb == "disable":
        return stop(units[0]) if "--now" in rest else 0
    if verb == "show":
        unit = units[0]
        pid = pid_of(unit)
        loaded = os.path.exists(os.path.join(UNITS, unit))
        print(f"LoadState={'loaded' if loaded else 'not-found'}\nActiveState={'active' if pid else 'inactive'}\nSubState={'running' if pid else 'dead'}\nMainPID={pid or 0}")
        return 0
    if verb == "is-active":
        active = bool(pid_of(units[0]))
        print("active" if active else "inactive")
        return 0 if active else 3
    print(f"fake systemctl: {verb} is not something Perry asks", file=sys.stderr)
    return 1


sys.exit(main())
