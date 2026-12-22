"""Review lanes (app design.md section 34): which of Flow's reviews run on a change, chosen per machine with an
override per repository, and lanes of a person's own, in plain words.

A lane is one review stage: the simplicity gate, review-bugs, review-security, ... A person turns lanes on and off for
every repository ("default") or for one (`repos["owner/name"]`), picks a preset (Thorough, Standard, Quick), or adds a
lane of their own: a name and what to look for, run as an open review with its own finding prefix (LNA, LNB, ...), on
the main reviewer (Code review's model) or, `runs_on: "second"`, on the Second look (another model than Code review's;
lib/flowrunners.py). Nothing set is Flow's default preset, Standard (`DEFAULT_PRESET`), with none of one's own.

Kept in machine.json under "review_lanes":

    {"default": ["gate", "review-bugs", ...],          # absent: the default preset's lanes
     "repos": {"acme/app": ["review-bugs"]},            # absent for a repository: the default
     "custom": [{"id": "rate-limits", "name": "Rate limits", "look_for": "...", "prefix": "LNA",
                 "runs_on": "second"}]}                # absent: on the main reviewer

A review keeps the lanes it started with (its state's "selected"); a change to the settings applies from the next one.
"""
import re

# Every built-in lane, in the order they run and show: its stage, its name, and what it looks at in one line.
BUILTIN = [
    {"id": "review-bugs", "name": "Bugs", "says": "What breaks: wrong results, crashes, inputs and edge cases the code mishandles."},
    {"id": "review-bugs-codex", "name": "Bugs, second look", "says": "Another model's open look for whatever the other lanes miss.",
     "runs_on": "second"},
    {"id": "gate", "name": "Simplicity", "says": "Whether it solves the problem the simplest way: helpers it re-implements, code nobody asked for."},
    {"id": "review-security", "name": "Security", "says": "Who can do what, checks on input, secrets, and data shown to the wrong people."},
    {"id": "review-impact", "name": "Impact", "says": "What it breaks outside the change: callers, other services, deploys, existing data."},
    {"id": "review-robustness", "name": "Robustness", "says": "Failures, timeouts, retries, limits and load in production."},
    {"id": "review-conventions", "name": "Conventions", "says": "Whether it follows the codebase's own rules and its nearest examples."},
    {"id": "review-maintainability", "name": "Maintainability", "says": "Whether the next change here gets easier or harder: structure, naming, coupling."},
    {"id": "review-usability", "name": "Usability", "says": "APIs, options, screens and messages that are unclear or inconsistent."},
    {"id": "review-integration", "name": "Integrations", "says": "Calls to outside services checked against how they really behave, searching the web."},
    {"id": "review-writing", "name": "Writing", "says": "Text people read: docs, screens, error messages. Only when the change has some."},
    {"id": "review-cross-repo", "name": "Across repositories", "says": "Where the repositories of a change meet. Only when it spans several."},
]
BUILTIN_IDS = [x["id"] for x in BUILTIN]
# Where a lane runs: on the main reviewer (Code review), or on the Second look.
RUNS_ON = ("main", "second")

PRESETS = [
    {"id": "thorough", "name": "Thorough", "says": "Every lane. For production code.", "lanes": BUILTIN_IDS},
    {"id": "standard", "name": "Standard", "says": "What breaks, and what it can break elsewhere.",
     "lanes": ["review-bugs", "review-bugs-codex", "gate", "review-security", "review-impact", "review-robustness",
               "review-cross-repo"]},
    {"id": "quick", "name": "Quick", "says": "Bugs only. For prototypes and hackathons.", "lanes": ["review-bugs"]},
]
# What runs for a person who never chose, and for a setting that names no lane that exists: the one place it is said.
DEFAULT_PRESET = "standard"
DEFAULT_LANES = [i for i in BUILTIN_IDS if i in next(p["lanes"] for p in PRESETS if p["id"] == DEFAULT_PRESET)]

CUSTOM_MAX = 12
# Removed lanes are kept for the reviews that ran them; past this many in all, the oldest removed ones go.
KEPT_MAX = 64
NAME_MAX = 40
LOOK_FOR_MAX = 1000
REPO = re.compile(r"^[A-Za-z0-9_.-]{1,100}(/[A-Za-z0-9_.-]{1,100})?$")


def _letters(n):
    """0 -> A, 25 -> Z, 26 -> AA: a lane's finding prefix after LN."""
    out = ""
    n += 1
    while n:
        n, r = divmod(n - 1, 26)
        out = chr(65 + r) + out
    return out


def _slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:30].strip("-") or "lane"


def stored(settings):
    raw = (settings or {}).get("review_lanes")
    return raw if isinstance(raw, dict) else {}


def custom(settings, removed=False):
    """The person's own lanes, as kept: each with its stage (review-<id>), name, what to look for, prefix and where it
    runs (`runs_on`, "main" unless kept as "second"). A removed one is kept (`removed`), out of every choice, so the
    reviews that ran it still know it; `removed=True` lists them too (bin/flow's stages do), and its stage and prefix
    are never given to another."""
    out = []
    for c in stored(settings).get("custom") or []:
        if (isinstance(c, dict) and isinstance(c.get("id"), str) and isinstance(c.get("name"), str)
                and isinstance(c.get("look_for"), str) and isinstance(c.get("prefix"), str)
                and re.match(r"^LN[A-Z]{1,2}$", c["prefix"]) and re.match(r"^[a-z0-9-]{1,40}$", c["id"])
                and (removed or not c.get("removed"))):
            out.append(dict(c, stage=stage_of(c["id"]), runs_on="second" if c.get("runs_on") == "second" else "main"))
    return out


def stage_of(custom_id):
    return "review-lane-" + custom_id


def known(settings):
    """Every lane a setting may name, in order: the built-in ones, then the person's own."""
    return BUILTIN_IDS + [c["stage"] for c in custom(settings)]


def _clean(ids, settings):
    allowed = known(settings)
    return [i for i in allowed if i in (ids or [])]


def _key(repos, repo):
    """The kept repository that is `repo`: by owner/name, else by its name where one side is known only by its folder
    ("app" and "acme/app"); never another owner's repository of the same name."""
    names = [repo] if isinstance(repo, str) else [r for r in repo or [] if isinstance(r, str)]
    names = [n for n in names if n]
    for n in names:
        for k in repos:
            if k.lower() == n.lower():
                return k
    for n in names:
        for k in repos:
            if ("/" not in n and k.split("/")[-1].lower() == n.lower()) or ("/" not in k and k.lower() == n.split("/")[-1].lower()):
                return k
    return None


def lanes_for(settings, repo=None):
    """The lanes that run on a change in `repo` (owner/name, folder name, or a list of the names it goes by): its own
    choice, else the default, else the default preset's (Standard). Never empty: a list that names none that exist is
    the default preset's too."""
    s = stored(settings)
    repos = s.get("repos") if isinstance(s.get("repos"), dict) else {}
    key = _key(repos, repo)
    chosen = repos[key] if key is not None else s.get("default")
    if not isinstance(chosen, list):
        return list(DEFAULT_LANES)
    return _clean(chosen, settings) or list(DEFAULT_LANES)


def preset_of(ids):
    """The preset whose built-in lanes these are (lanes of one's own on top of it still count as it), or None."""
    builtin = {i for i in ids if i in BUILTIN_IDS}
    for p in PRESETS:
        if set(p["lanes"]) == builtin:
            return p["id"]
    return None


def view(settings, repos=()):
    """The Review lanes page: every lane with what it looks at, the presets, the default and each repository's choice
    (`own` when it has one), `repos` being the repositories to offer (owner/name or folder names)."""
    s = stored(settings)
    kept = s.get("repos") if isinstance(s.get("repos"), dict) else {}
    default = lanes_for({"review_lanes": {"default": s.get("default"), "custom": s.get("custom")}})
    asked = [r for r in repos if isinstance(r, str)]
    names = list(dict.fromkeys(asked + [k for k in sorted(kept) if not any(_key({k: 1}, r) for r in asked)]))
    return {
        "lanes": [dict(x, custom=False, runs_on=x.get("runs_on", "main")) for x in BUILTIN]
                 + [{"id": c["stage"], "name": c["name"], "says": c["look_for"], "custom": True, "look_for": c["look_for"],
                     "runs_on": c["runs_on"]} for c in custom(settings)],
        "presets": [{k: p[k] for k in ("id", "name", "says", "lanes")} for p in PRESETS],
        "default": {"on": default, "preset": preset_of(default)},
        "repos": [{"repo": r, "own": _key(kept, r) is not None,
                   "on": lanes_for(settings, r), "preset": preset_of(lanes_for(settings, r))} for r in names],
        "custom_max": CUSTOM_MAX,
        # As kept, for Settings to give every other machine the same ({"replace": stored}).
        "stored": apply(settings, {"replace": s}) if s else {},
    }


def apply(settings, patch):
    """The new "review_lanes" value after `patch`, or ValueError with what is wrong. A patch is one of:
    {"scope": "default" | "owner/name", "on": [...]}           which lanes run there
    {"scope": ..., "preset": "quick"}                          a preset's lanes there
    {"scope": "owner/name", "inherit": true}                   that repository follows the default again
    {"add": {"name": ..., "look_for": ..., "runs_on": "main" | "second"}, "scope": ...}
                                                               a lane of one's own, turned on there ("main": absent)
    {"edit": {"id": "review-lane-x", "name": ..., "look_for": ..., "runs_on": ...}}
    {"remove": "review-lane-x"}                                gone, and from every choice
    {"replace": <another machine's "stored">}                  the whole setting, as This Mac keeps it (Settings
                                                               keeps every machine the same)
    """
    if not isinstance(patch, dict):
        raise ValueError("give one JSON object")
    s = stored(settings)
    out = {"default": s.get("default") if isinstance(s.get("default"), list) else None,
           "repos": dict(s.get("repos")) if isinstance(s.get("repos"), dict) else {},
           "custom": [dict(c) for c in s.get("custom") or [] if isinstance(c, dict)]}

    def scope_of(p):
        scope = p.get("scope", "default")
        if scope != "default" and not _repo_ok(scope):
            raise ValueError("scope is \"default\" or a repository as owner/name")
        return scope

    def current(scope):
        return lanes_for({"review_lanes": out}, None if scope == "default" else scope)

    def put(scope, ids):
        ids = _clean(ids, {"review_lanes": out})
        if not ids:
            raise ValueError("keep at least one lane on")
        if scope == "default":
            out["default"] = ids
        else:
            out["repos"][_key(out["repos"], scope) or scope] = ids

    if "replace" in patch:
        r = patch["replace"]
        if not isinstance(r, dict):
            raise ValueError("replace is a review_lanes setting")
        mine = custom({"review_lanes": {"custom": r.get("custom") if isinstance(r.get("custom"), list) else []}}, removed=True)
        out["custom"] = [dict({k: c[k] for k in ("id", "name", "look_for", "prefix")},
                              **dict(_runs_on(c["runs_on"]), **({"removed": True} if c.get("removed") else {})))
                         for c in mine][:KEPT_MAX]
        with_custom = {"review_lanes": out}
        out["default"] = _clean(r.get("default"), with_custom) or None if isinstance(r.get("default"), list) else None
        repos = r.get("repos") if isinstance(r.get("repos"), dict) else {}
        out["repos"] = {k: _clean(v, with_custom) for k, v in repos.items()
                        if _repo_ok(k) and isinstance(v, list) and _clean(v, with_custom)}
    elif "add" in patch:
        add = patch["add"]
        if not isinstance(add, dict):
            raise ValueError("add is {\"name\": ..., \"look_for\": ...}")
        name, look = _text(add.get("name"), NAME_MAX, "name"), _text(add.get("look_for"), LOOK_FOR_MAX, "look_for")
        runs_on = _runs_on(add.get("runs_on", "main"))
        live = [c for c in out["custom"] if not c.get("removed")]
        if len(live) >= CUSTOM_MAX:
            raise ValueError("at most %d lanes of your own" % CUSTOM_MAX)
        if name.lower() in {x["name"].lower() for x in BUILTIN} | {c.get("name", "").lower() for c in live}:
            raise ValueError("there is already a lane called %s" % name)
        ids = {c.get("id") for c in out["custom"]}
        base = _slug(name)
        cid = base
        n = 2
        while cid in ids:
            cid, n = "%s-%d" % (base, n), n + 1
        prefixes = {c.get("prefix") for c in out["custom"]}
        prefix = next("LN" + _letters(i) for i in range(KEPT_MAX + 1) if "LN" + _letters(i) not in prefixes)
        scope = scope_of(patch)
        was = current(scope)
        out["custom"].append(dict({"id": cid, "name": name, "look_for": look, "prefix": prefix}, **runs_on))
        while len(out["custom"]) > KEPT_MAX:
            out["custom"].remove(next(c for c in out["custom"] if c.get("removed")))
        put(scope, was + [stage_of(cid)])
    elif "edit" in patch:
        edit = patch["edit"]
        c = _find(out["custom"], edit.get("id") if isinstance(edit, dict) else None)
        if "name" in edit:
            name = _text(edit["name"], NAME_MAX, "name")
            if name.lower() in {x["name"].lower() for x in BUILTIN} | {o.get("name", "").lower() for o in out["custom"]
                                                                       if o is not c and not o.get("removed")}:
                raise ValueError("there is already a lane called %s" % name)
            c["name"] = name
        if "look_for" in edit:
            c["look_for"] = _text(edit["look_for"], LOOK_FOR_MAX, "look_for")
        if "runs_on" in edit:
            c.pop("runs_on", None)
            c.update(_runs_on(edit["runs_on"]))
    elif "remove" in patch:
        c = _find(out["custom"], patch["remove"])
        c["removed"] = True
        gone = stage_of(c["id"])
        if out["default"]:
            out["default"] = [i for i in out["default"] if i != gone] or None
        for k in list(out["repos"]):
            out["repos"][k] = [i for i in out["repos"][k] if i != gone]
            if not out["repos"][k]:
                del out["repos"][k]
    elif patch.get("inherit"):
        scope = scope_of(patch)
        if scope == "default":
            raise ValueError("only a repository follows the default")
        key = _key(out["repos"], scope)
        if key:
            del out["repos"][key]
    elif "preset" in patch:
        p = next((p for p in PRESETS if p["id"] == patch["preset"]), None)
        if not p:
            raise ValueError("preset is one of %s" % ", ".join(x["id"] for x in PRESETS))
        put(scope_of(patch), p["lanes"])
    elif "on" in patch:
        on = patch["on"]
        if not isinstance(on, list) or not all(isinstance(i, str) for i in on):
            raise ValueError("on is a list of lanes")
        unknown = [i for i in on if i not in known({"review_lanes": out})]
        if unknown:
            raise ValueError("no lane called %s" % ", ".join(unknown))
        put(scope_of(patch), on)
    else:
        raise ValueError("say what to change: on, preset, inherit, add, edit or remove")
    # The default preset for every repository is kept as nothing at all, so the file says only what the person chose.
    if out["default"] == DEFAULT_LANES:
        out["default"] = None
    return {k: v for k, v in out.items() if v}


def _repo_ok(name):
    """owner/name or a folder's name, never a path out of one ("..")."""
    return isinstance(name, str) and bool(REPO.match(name)) and not any(p.strip(".") == "" for p in name.split("/"))


def _text(value, limit, what):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("%s is some words" % what)
    value = " ".join(value.split()) if what == "name" else value.strip()
    if len(value) > limit:
        raise ValueError("%s is at most %d characters" % (what, limit))
    return value


def _runs_on(value):
    """A lane's `runs_on` as kept: {"runs_on": "second"}, or nothing for the main reviewer (the default)."""
    if value not in RUNS_ON:
        raise ValueError("runs_on is \"main\" (the main reviewer) or \"second\" (the Second look)")
    return {"runs_on": "second"} if value == "second" else {}


def _find(customs, stage):
    for c in customs:
        if isinstance(stage, str) and stage_of(c.get("id", "")) == stage and not c.get("removed"):
            return c
    raise ValueError("no lane of your own called %s" % stage)
