#!/usr/bin/env python3
"""A stand-in for the Secure Enclave signer, for tests only.

It keeps the signer's contract: `available`, `create`, and `sign --key <base64>`
with the message on standard input; exit codes 0 ok, 1 failed, 2 cancelled,
3 unavailable, 64 usage, with one line on standard error. The "key" it hands
out is the secret itself, in base64, which the real signer never does.

What it does on `sign` is chosen by a file named `mode` beside it:
  ok           sign and print the signature (the default)
  cancel       the person said no: exit 2
  unavailable  exit 3
  fail         exit 1
  garbage      print something that is not a signature
  other-key    sign with a different key
  hang         wait until told to stop, then exit 2 like the real one
  hang-hard    ignore being told to stop
Every message it is asked to sign is written to `last-message` beside it.
"""
import base64
import hashlib
import json
import os
import signal
import sys
import time

P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
A = P - 3
GX = 0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296
GY = 0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5


def add(p, q):
    if p is None:
        return q
    if q is None:
        return p
    (x1, y1), (x2, y2) = p, q
    if x1 == x2 and (y1 + y2) % P == 0:
        return None
    if p == q:
        m = (3 * x1 * x1 + A) * pow(2 * y1, -1, P) % P
    else:
        m = (y2 - y1) * pow(x2 - x1, -1, P) % P
    x3 = (m * m - x1 - x2) % P
    return x3, (m * (x1 - x3) - y1) % P


def mul(k, p):
    out = None
    while k:
        if k & 1:
            out = add(out, p)
        p = add(p, p)
        k >>= 1
    return out


def public_hex(d):
    x, y = mul(d, (GX, GY))
    return ("03" if y & 1 else "02") + format(x, "064x")


def sign(d, message):
    z = int.from_bytes(hashlib.sha256(message).digest(), "big")
    counter = 0
    while True:
        seed = d.to_bytes(32, "big") + message + counter.to_bytes(4, "big")
        k = int.from_bytes(hashlib.sha256(seed).digest(), "big") % N
        counter += 1
        if k == 0:
            continue
        r = mul(k, (GX, GY))[0] % N
        s = pow(k, -1, N) * (z + r * d) % N
        if r == 0 or s == 0:
            continue
        if s > N // 2:
            s = N - s
        return r.to_bytes(32, "big") + s.to_bytes(32, "big")


def stop(code, word):
    sys.stderr.write(word + "\n")
    sys.exit(code)


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    args = sys.argv[1:]
    try:
        with open(os.path.join(here, "mode")) as f:
            mode = f.read().strip() or "ok"
    except OSError:
        mode = "ok"

    if args == ["available"]:
        if mode == "no-enclave":
            stop(3, "unavailable")
        return
    if args == ["create"]:
        d = int.from_bytes(os.urandom(32), "big") % (N - 1) + 1
        key = base64.b64encode(d.to_bytes(32, "big")).decode()
        print(json.dumps({"key": key, "pub": public_hex(d)}))
        return
    if len(args) == 3 and args[0] == "sign" and args[1] == "--key":
        message = sys.stdin.buffer.read()
        with open(os.path.join(here, "last-message"), "wb") as f:
            f.write(message)
        if mode == "cancel":
            stop(2, "cancelled")
        if mode == "unavailable":
            stop(3, "unavailable")
        if mode == "fail":
            stop(1, "failed: the stand-in was told to fail")
        if mode == "garbage":
            print("this is not a signature!")
            return
        if mode in ("hang", "hang-hard"):
            if mode == "hang":
                signal.signal(signal.SIGTERM, lambda *_: stop(2, "cancelled"))
            else:
                signal.signal(signal.SIGTERM, signal.SIG_IGN)
            with open(os.path.join(here, "pid"), "w") as f:
                f.write(str(os.getpid()))
            while True:
                time.sleep(0.05)
        d = int.from_bytes(base64.b64decode(args[2]), "big")
        if mode == "other-key":
            d = d % (N - 2) + 1
        print(base64.b64encode(sign(d, message)).decode())
        return
    stop(64, "usage")


if __name__ == "__main__":
    main()
