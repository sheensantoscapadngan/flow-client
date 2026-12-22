#!/usr/bin/env python3
"""Stand-in for `docker`, put first on PATH by tests/storage_test.py, so nothing there ever reaches a real Docker.

$FAKE_DOCKER is its folder. `state.json` holds what there is:
  images      {"repo:tag": {"labels": {...}, "bytes": n, "created": "2026-12-01 10:00:00", "size": "1GB"}}
  containers  [{"image", "volumes": [names], "running": bool}]
  volumes     {name: {"labels": {...}, "bytes": n}}
  cache       [{"bytes": n, "unused_h": hours since it was last used}]
  host        the endpoint `docker context inspect` gives; `down`: true, the daemon does not answer
  flags       the space options `docker builder prune --help` lists
  slow        {"<first words>": seconds}: how long a command takes
Every call goes to `calls.jsonl`. It removes only what is named, refuses what a container uses, and prunes the build
cache as documented: least recently used first, nothing used within `until`, down to the size to keep.
"""
import json
import os
import re
import sys
import time
from pathlib import Path

D = Path(os.environ["FAKE_DOCKER"])
STATE = D / "state.json"


def human(n):
    for unit, size in (("GB", 1000 ** 3), ("MB", 1000 ** 2), ("kB", 1000)):
        if n >= size:
            return "%.4g%s" % (n / float(size), unit)
    return "%dB" % n


def option(args, name):
    return args[args.index(name) + 1] if name in args else None


def main(args):
    with open(str(D / "calls.jsonl"), "a") as f:
        f.write(json.dumps(args) + "\n")
    st = json.loads(STATE.read_text())
    words = " ".join(args)
    for start, seconds in (st.get("slow") or {}).items():
        if words.startswith(start) and "--help" not in args:
            (D / "slow-started").write_text("")
            time.sleep(seconds)
    if args[:2] == ["context", "inspect"]:
        print(st.get("host", "unix:///var/run/docker.sock"))
        return 0
    if st.get("down"):
        print("Cannot connect to the Docker daemon. Is the docker daemon running?", file=sys.stderr)
        return 1
    images, volumes, containers, cache = st["images"], st["volumes"], st["containers"], st["cache"]
    used_images = {c["image"] for c in containers}
    used_volumes = {v for c in containers for v in c.get("volumes") or []}
    if args[:1] == ["version"]:
        print("99.0")
    elif args[:2] == ["image", "ls"]:
        labelled = option(args, "--filter") == "label=flow.build-key"
        for name, i in images.items():
            repo, _, tag = name.rpartition(":")
            if labelled and "flow.build-key" not in i["labels"]:
                continue
            print("%s\t%s\t%s" % (name, i.get("created", ""), i.get("size", "1GB")) if labelled else "%s\t%s" % (repo, tag))
    elif args[:2] == ["image", "inspect"]:
        if args[-1] not in images:
            return 1
        print(json.dumps(images[args[-1]]["labels"] or None))
    elif args[:2] == ["image", "rm"]:
        if len(args) != 3 or args[2] not in images or args[2] in used_images:
            print("Error: conflict", file=sys.stderr)
            return 1
        del images[args[2]]
    elif args[:1] == ["ps"]:
        wanted = option(args, "--filter")
        if wanted:
            rows = [c for c in containers if wanted[len("volume="):] in (c.get("volumes") or [])]
            print("\n".join("c%d" % n for n, _ in enumerate(rows)))
        else:
            print("\n".join(c["image"] for c in containers if "-a" in args or c.get("running")))
    elif args[:2] == ["volume", "ls"]:
        for name, v in volumes.items():
            print("%s\t%s" % (name, v["labels"].get("com.docker.compose.project", "")))
    elif args[:2] == ["volume", "rm"]:
        if len(args) != 3 or args[2] not in volumes or args[2] in used_volumes:
            print("Error: volume is in use", file=sys.stderr)
            return 1
        del volumes[args[2]]
    elif args[:3] == ["system", "df", "-v"]:
        print(json.dumps({"Images": [], "Containers": [], "BuildCache": [], "Volumes": [
            {"Name": n, "Labels": "", "Links": "1" if n in used_volumes else "0", "Size": human(v["bytes"])}
            for n, v in volumes.items()]}))
    elif args[:2] == ["system", "df"]:
        for kind, n in (("Images", sum(i["bytes"] for i in images.values())), ("Containers", 0),
                        ("Local Volumes", sum(v["bytes"] for v in volumes.values())),
                        ("Build Cache", sum(c["bytes"] for c in cache))):
            print(json.dumps({"Type": kind, "Size": human(n), "TotalCount": "1", "Active": "0", "Reclaimable": "0B"}))
    elif args[:3] == ["builder", "prune", "--help"]:
        print("\nUsage:  docker builder prune [OPTIONS]\n\nRemove build cache\n\nOptions:\n"
              "  -a, --all                  Remove all unused build cache\n"
              "      --filter filter        Provide filter values (e.g. \"until=24h\")\n"
              "  -f, --force                Do not prompt for confirmation")
        for flag in st.get("flags", ["max-used-space", "min-free-space", "reserved-space"]):
            print("      --%s bytes    Disk space" % flag)
    elif args[:2] == ["builder", "prune"]:
        flag = next((f for f in st.get("flags", ["max-used-space"]) if "--" + f in args), None)
        until = re.match(r"until=(\d+)h$", option(args, "--filter") or "")
        if "--force" not in args or not flag or not until or "-a" in args:
            print("Error: refused", file=sys.stderr)
            return 1
        keep, freed = int(option(args, "--" + flag)), 0
        for c in sorted(cache, key=lambda c: -c["unused_h"]):
            if sum(x["bytes"] for x in cache) <= keep or c["unused_h"] < int(until.group(1)):
                break
            cache.remove(c)
            freed += c["bytes"]
        print("ID\tRECLAIMABLE\tSIZE\nTotal:\t%s" % human(freed))
    else:
        print("the stand-in docker has no %r" % (args,), file=sys.stderr)
        return 1
    STATE.write_text(json.dumps(st))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
