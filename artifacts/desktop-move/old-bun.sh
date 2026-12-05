#!/bin/sh
# The Bun an earlier desktop setup left in <home>/runtime/bun/bin, standing in for Perry's checkout run on it
# (run.mjs): `run` holds the service up, as `perry run` does; `stop` stops it, as `perry stop` does. What it was
# asked is noted in <home>/old-perry.log.
echo "$*" >> "$(dirname "$0")/../../../old-perry.log"
case " $* " in
  *" stop "*) exec systemctl --user stop perry-runner.service ;;
  *" run "*) exec sleep 3600 ;;
esac
exit 0
