#!/usr/bin/python3
"""The app's buttons an agent is told to click are the app's own: python3 tests/buttons_test.py

- every label in lib/flowbuttons.json (bin/flow APP_BUTTONS, what an agent in the app is told to click) is the text of
  a button the app renders: the children of a <Button> or <button> in app/src/renderer, or the `label` of an action
  the app shows as a button (app/src/shared NextAct), comments set aside;
- bin/flow names buttons only through that table: every app_button() key is in it, and every row is used;
- on a finished card (its PR open) the buttons the chat names still show: Done discussing on a chat that may edit
  (shared/chats.ts showsDone excludes no phase the engine's chat_powers gives edit powers in), and Post replies and
  push, which waits on the check Done discussing runs, is never disabled.

Pure: reads the sources, runs nothing."""
import glob
import json
import os
import re
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


BUTTONS = json.load(open(os.path.join(REPO, "lib", "flowbuttons.json"), encoding="utf-8"))
APP = os.path.join(REPO, "app", "src")
SOURCES = [p for p in sorted(glob.glob(os.path.join(APP, "renderer", "**", "*.ts*"), recursive=True)
                             + glob.glob(os.path.join(APP, "shared", "**", "*.ts"), recursive=True))
           if ".test." not in p]


def uncommented(text):
    """The source without its comments (block, JSX and line comments), strings kept."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"(?m)(^|[\s;,(){}])//[^\n]*", r"\1", text)


def tag_end(text, i):
    """Where the opening tag that starts at `i` ends (just past its `>`), skipping `{...}` and quoted attributes; -1
    when it closes itself (`/>`)."""
    depth, quote = 0, None
    while i < len(text):
        c = text[i]
        if quote:
            quote = None if c == quote else quote
        elif c in "'\"`":
            quote = c
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        elif c == ">" and depth == 0:
            return -1 if text[i - 1] == "/" else i + 1
        i += 1
    return -1


def button_texts(text):
    """The children of every <Button>/<button> element in a source file."""
    out = []
    for m in re.finditer(r"<([Bb]utton)\b", text):
        start = tag_end(text, m.end())
        if start < 0:
            continue
        end = text.find("</%s>" % m.group(1), start)
        if end > 0:
            out.append(text[start:end])
    return out


def rendered(label, children, shared):
    """Whether `label` is a button's text: JSX text in a button (an icon before it allowed), a string literal among its
    children (`{x ? 'A' : 'B'}`), or the label of an action shown as a button."""
    q = re.escape(label)
    jsx = re.compile(r"(?:^|>)\s*%s\s*(?:<|$)" % q)
    literal = re.compile(r"(['\"`])%s\1" % q)
    action = re.compile(r"\blabel:\s*(['\"`])%s\1" % q)
    return (any(jsx.search(c) or literal.search(c) for c in children)
            or any(action.search(s) for s in shared))


def labels_test():
    print("== every label an agent is told to click is a button the app renders")
    texts = {p: uncommented(open(p, encoding="utf-8").read()) for p in SOURCES}
    children = [c for t in texts.values() for c in button_texts(t)]
    shared = [t for p, t in texts.items() if os.sep + "shared" + os.sep in p]
    check(len(children) > 50, "the scan finds the app's buttons (%d)" % len(children))
    for key, label in sorted(BUTTONS.items()):
        check(isinstance(label, str) and label and rendered(label, children, shared),
              "%s: %r is a button in the app" % (key, label))
    check(not rendered("A label the app never shows", children, shared), "a label the app lacks is caught")


def engine_test():
    print("== bin/flow names the app's buttons only through the table")
    src = open(os.path.join(REPO, "bin", "flow"), encoding="utf-8").read()
    calls = [a for a in re.findall(r"\bapp_button\(([^)]*)\)", src) if a.strip() != "what"]
    loose = [a for a in calls if re.sub(r"\"\w+\"|\bif\b|\belse\b|\bPLAN_REVIEW\b|\s", "", a)]
    check(calls and not loose, "app_button() is called with literal keys only: %s" % loose)
    used = {k for a in calls for k in re.findall(r"\"(\w+)\"", a)}
    check(used <= set(BUTTONS), "every app_button() key is in lib/flowbuttons.json: %s" % sorted(used - set(BUTTONS)))
    check(set(BUTTONS) <= used, "every row of lib/flowbuttons.json is used: %s" % sorted(set(BUTTONS) - used))


def body_of(text, start):
    """The source of the function or JSX element starting at `start`, up to its next blank line."""
    end = text.find("\n\n", start)
    return text[start:end if end > 0 else len(text)]


def finished_card_test():
    print("== on a finished card, the buttons a chat names still show")
    chats = open(os.path.join(APP, "shared", "chats.ts"), encoding="utf-8").read()
    i = chats.find("export function showsDone(")
    done = body_of(chats, i) if i >= 0 else ""
    check(i >= 0 and "finished" not in uncommented(done) and "phase" not in uncommented(done).split("isChatSession")[1]
          .split("\n")[0], "Done discussing shows on a chat that may edit whatever the card's phase, a finished card's too")
    src = open(os.path.join(REPO, "bin", "flow"), encoding="utf-8").read()
    j = src.find("def chat_powers(t):")
    powers = src[j:src.find("\n\n\n", j)]
    check(j >= 0 and "phase" not in powers and "finished" not in powers,
          "the engine gives a chat edit powers on a finished card too, so the two agree")
    said = uncommented(open(os.path.join(APP, "renderer", "src", "components", "address", "ReviewComments.tsx"),
                            encoding="utf-8").read())
    posts = [said[said.rfind("<Button", 0, m.start()):m.end()] for m in re.finditer(r'data-testid="(?:post-replies|comment-post|choose-fix|choose-push-back|choose-answer|choose-skip)"', said)]
    check(posts and not any("disabled" in b for b in posts),
          "Post, and the choices on a review comment, are never disabled (%d found)" % len(posts))


for suite in (labels_test, engine_test, finished_card_test):
    suite()
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
