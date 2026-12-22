#!/usr/bin/python3
"""Review lanes: which of Flow's reviews run, per machine and per repository, and lanes of a person's own
(lib/flowlanes.py, app/docs/design.md section 34): python3 tests/lanes_test.py

Pure: nothing runs and nothing outside memory is read or written. tests/run.py lanes_run_test runs a review and a
build with lanes turned off and one of the person's own, end to end."""
import json
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
import flowlanes as fl  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def refused(settings, patch):
    try:
        fl.apply(settings, patch)
    except ValueError as e:
        return str(e)
    return None


def with_lanes(value):
    return {"review_lanes": value}


def defaults_test():
    print("== nothing set is Standard: what breaks and what it can break elsewhere, none of one's own")
    standard = ["review-bugs", "review-bugs-codex", "gate", "review-security", "review-impact", "review-robustness",
                "review-cross-repo"]
    check(fl.DEFAULT_PRESET == "standard" and fl.DEFAULT_LANES == standard,
          "the default preset is Standard, its lanes in the order they run")
    check(fl.lanes_for({}) == standard and fl.lanes_for({}, "acme/app") == standard,
          "Standard's lanes run, for every repository")
    check(fl.BUILTIN_IDS[:2] == ["review-bugs", "review-bugs-codex"] and "gate" in fl.BUILTIN_IDS
          and len(fl.BUILTIN_IDS) == 12, "twelve built-in lanes, bugs first")
    v = fl.view({}, ["acme/app"])
    check(v["default"] == {"on": standard, "preset": "standard"}
          and v["repos"] == [{"repo": "acme/app", "own": False, "on": standard, "preset": "standard"}],
          "the page shows Standard as the default, and a repository following it")
    check(all(x["name"] and x["says"] and not x["custom"] for x in v["lanes"]), "each lane has a name and a line")
    check(fl.lanes_for(with_lanes({"default": ["nope"]})) == standard and fl.lanes_for(with_lanes("x")) == standard
          and fl.lanes_for(with_lanes({"repos": {"acme/app": ["nope"]}}), "acme/app") == standard,
          "a setting naming no lane that exists, or not a setting at all, is Standard too")
    # The engine's own tests run every lane, so each review stage is exercised: the shared test settings choose
    # Thorough, and a lane added to Flow must be added there too.
    shared = json.load(open(os.path.join(HERE, "fixtures", "config.json")))
    check(shared.get("review_lanes") == {"default": fl.BUILTIN_IDS}, "the test settings run every built-in lane")


def choose_test():
    print("== presets, the default and one repository's own choice")
    quick = fl.apply({}, {"preset": "quick"})
    check(quick == {"default": ["review-bugs"]} and fl.lanes_for(with_lanes(quick), "acme/app") == ["review-bugs"],
          "Quick for every repository is the bug review alone")
    both = fl.apply(with_lanes(quick), {"scope": "acme/app", "preset": "thorough"})
    check(fl.lanes_for(with_lanes(both), "acme/app") == fl.BUILTIN_IDS and fl.lanes_for(with_lanes(both), "acme/hack") == ["review-bugs"]
          and fl.lanes_for(with_lanes(both), "ACME/App") == fl.BUILTIN_IDS,
          "one repository can keep every lane while the rest run Quick (its name in any case)")
    v = fl.view(with_lanes(both), ["acme/hack"])
    check([(r["repo"], r["own"], r["preset"]) for r in v["repos"]] == [("acme/hack", False, "quick"), ("acme/app", True, "thorough")],
          "the page lists each repository with its own choice or the default's")
    some = fl.apply(with_lanes(both), {"scope": "acme/app", "on": ["review-security", "review-bugs", "gate"]})
    check(fl.lanes_for(with_lanes(some), "acme/app") == ["review-bugs", "gate", "review-security"]
          and fl.view(with_lanes(some), [])["repos"][0]["preset"] is None,
          "lanes picked one by one run in Flow's order, and match no preset")
    check(fl.lanes_for(with_lanes(some), [None, "app"]) == ["review-bugs", "gate", "review-security"]
          and fl.lanes_for(with_lanes(some), ["acme/app", "app-worktree"]) == ["review-bugs", "gate", "review-security"]
          and fl.lanes_for(with_lanes(fl.apply({}, {"scope": "app", "preset": "quick"})), ["acme/app", "x"]) == ["review-bugs"],
          "a repository's choice applies whether it is known by owner/name or by its folder's name")
    check(fl.lanes_for(with_lanes(some), "other/app") == ["review-bugs"] and not fl.view(with_lanes(some), ["other/app"])["repos"][0]["own"]
          and fl.apply(with_lanes(some), {"scope": "other/app", "preset": "thorough"})["repos"] == {"acme/app": ["review-bugs", "gate", "review-security"], "other/app": fl.BUILTIN_IDS},
          "never another owner's repository of the same name")
    back = fl.apply(with_lanes(some), {"scope": "acme/app", "inherit": True})
    check(back == {"default": ["review-bugs"]}, "a repository can follow the default again")
    check(fl.apply(with_lanes(quick), {"preset": "standard"}) == {},
          "Standard for every repository is kept as nothing set")
    check(fl.apply(with_lanes(quick), {"preset": "thorough"}) == {"default": fl.BUILTIN_IDS}
          and fl.lanes_for(with_lanes(fl.apply({}, {"preset": "thorough"}))) == fl.BUILTIN_IDS,
          "Thorough is kept as chosen: every built-in lane")
    check(refused({}, {"on": []}) == "keep at least one lane on", "at least one lane stays on")
    check(refused({}, {"on": ["review-nope"]}) == "no lane called review-nope", "an unknown lane is refused")
    check(refused({}, {"scope": "../x", "on": ["review-bugs"]}) is not None and refused({}, {"preset": "max"}) is not None
          and refused({}, {"inherit": True}) is not None and refused({}, {}) is not None,
          "a bad repository, preset, inherit of the default, or an empty patch is refused")


def custom_test():
    print("== a lane of one's own: a name and what to look for, turned on where it was added")
    one = fl.apply({}, {"add": {"name": "Rate limits", "look_for": "Every new endpoint has a rate limit."}})
    c = fl.custom(with_lanes(one))
    check([(x["id"], x["stage"], x["prefix"], x["name"]) for x in c] == [("rate-limits", "review-lane-rate-limits", "LNA", "Rate limits")],
          "it gets a stage, review-lane-<name>, and a finding prefix of its own")
    check(fl.lanes_for(with_lanes(one)) == fl.DEFAULT_LANES + ["review-lane-rate-limits"],
          "added for every repository, it runs after the lanes already on there")
    two = fl.apply(with_lanes(one), {"scope": "acme/app", "add": {"name": "Feature flags", "look_for": "New behaviour sits behind a flag."}})
    check([x["prefix"] for x in fl.custom(with_lanes(two))] == ["LNA", "LNB"]
          and fl.lanes_for(with_lanes(two), "acme/app")[-2:] == ["review-lane-rate-limits", "review-lane-feature-flags"]
          and "review-lane-feature-flags" not in fl.lanes_for(with_lanes(two), "acme/other"),
          "added for one repository, it runs only there")
    v = fl.view(with_lanes(two), [])
    check([x["name"] for x in v["lanes"] if x["custom"]] == ["Rate limits", "Feature flags"]
          and v["lanes"][-1]["look_for"] == "New behaviour sits behind a flag.", "the page lists them after Flow's own")
    before = json.dumps(two)
    edited = fl.apply(with_lanes(two), {"edit": {"id": "review-lane-rate-limits", "look_for": "Public endpoints are rate limited."}})
    check(fl.custom(with_lanes(edited))[0]["look_for"] == "Public endpoints are rate limited."
          and fl.custom(with_lanes(edited))[0]["prefix"] == "LNA" and json.dumps(two) == before,
          "editing keeps its stage and prefix, and leaves the setting it was given as it was")
    gone = fl.apply(with_lanes(edited), {"remove": "review-lane-rate-limits"})
    check([x["id"] for x in fl.custom(with_lanes(gone))] == ["feature-flags"]
          and "review-lane-rate-limits" not in fl.lanes_for(with_lanes(gone)) + fl.lanes_for(with_lanes(gone), "acme/app")
          and [x["name"] for x in fl.view(with_lanes(gone))["lanes"] if x["custom"]] == ["Feature flags"],
          "removing it takes it out of every choice and off the page")
    check([x["stage"] for x in fl.custom(with_lanes(gone), removed=True)] == ["review-lane-rate-limits", "review-lane-feature-flags"]
          and refused(with_lanes(gone), {"edit": {"id": "review-lane-rate-limits", "look_for": "y"}}) is not None,
          "it is kept, out of sight, for the reviews that ran it, and can't be edited")
    again = fl.apply(with_lanes(gone), {"add": {"name": "Rate limits", "look_for": "x"}})
    check([(x["id"], x["prefix"]) for x in fl.custom(with_lanes(again))] == [("feature-flags", "LNB"), ("rate-limits-2", "LNC")],
          "added again, it is a new lane: never the removed one's stage or prefix")
    check(refused(with_lanes(one), {"add": {"name": "rate limits", "look_for": "x"}}) == "there is already a lane called rate limits"
          and refused({}, {"add": {"name": "Security", "look_for": "x"}}) is not None,
          "a name already taken, by one's own or Flow's, is refused")
    check(refused({}, {"add": {"name": " ", "look_for": "x"}}) is not None
          and refused({}, {"add": {"name": "x" * 41, "look_for": "x"}}) is not None
          and refused({}, {"add": {"name": "A", "look_for": "x" * 1001}}) is not None,
          "an empty or overlong name, or what to look for past 1000 characters, is refused")
    full = {}
    for i in range(fl.CUSTOM_MAX):
        full = fl.apply(with_lanes(full), {"add": {"name": "Lane %d" % i, "look_for": "x"}})
    check(refused(with_lanes(full), {"add": {"name": "One more", "look_for": "x"}}) == "at most 12 lanes of your own",
          "at most twelve of one's own")
    check(fl.custom(with_lanes({"custom": [{"id": "x", "name": "X", "look_for": "y", "prefix": "BUG"}, "junk"]})) == [],
          "a kept lane with a prefix that is not its own kind, or no lane at all, is left out")


def runs_on_test():
    print("== where a lane of one's own runs: the main reviewer, or the Second look")
    main = fl.apply({}, {"add": {"name": "Rate limits", "look_for": "x"}})
    second = fl.apply(with_lanes(main), {"add": {"name": "Feature flags", "look_for": "y", "runs_on": "second"}})
    check([x["runs_on"] for x in fl.custom(with_lanes(second))] == ["main", "second"]
          and "runs_on" not in second["custom"][0] and second["custom"][1]["runs_on"] == "second",
          "it runs on the main reviewer unless set to the Second look, and only that is stored")
    v = {x["id"]: x for x in fl.view(with_lanes(second))["lanes"]}
    check(v["review-lane-feature-flags"]["runs_on"] == "second" and v["review-lane-rate-limits"]["runs_on"] == "main"
          and v["review-bugs-codex"]["runs_on"] == "second" and v["review-security"]["runs_on"] == "main",
          "the page shows where each lane runs: Bugs, second look on the Second look, the rest on the main reviewer")
    moved = fl.apply(with_lanes(second), {"edit": {"id": "review-lane-feature-flags", "runs_on": "main"}})
    check([x["runs_on"] for x in fl.custom(with_lanes(moved))] == ["main", "main"] and "runs_on" not in moved["custom"][1],
          "editing moves it back to the main reviewer")
    check(refused({}, {"add": {"name": "A", "look_for": "x", "runs_on": "codex"}}) is not None
          and refused(with_lanes(main), {"edit": {"id": "review-lane-rate-limits", "runs_on": "both"}}) is not None,
          "a place to run that is neither is refused")
    kept = fl.apply({}, {"replace": fl.view(with_lanes(second))["stored"]})
    check(fl.custom(with_lanes(kept))[1]["runs_on"] == "second", "another machine taking This Mac's lanes keeps where each runs")


def replace_test():
    print("== another machine takes This Mac's whole setting")
    mac = fl.apply({}, {"preset": "standard"})
    mac = fl.apply(with_lanes(mac), {"scope": "acme/hack", "preset": "quick"})
    mac = fl.apply(with_lanes(mac), {"add": {"name": "Rate limits", "look_for": "Every endpoint is limited."}})
    stored = fl.view(with_lanes(mac))["stored"]
    other = fl.apply(with_lanes(fl.apply({}, {"preset": "quick"})), {"replace": stored})
    check(other == mac and fl.lanes_for(with_lanes(other), "acme/hack") == fl.lanes_for(with_lanes(mac), "acme/hack"),
          "the other machine's setting is then This Mac's, exactly")
    check(fl.apply(with_lanes(mac), {"replace": {}}) == {} and fl.view({})["stored"] == {},
          "nothing set there is nothing set here")
    junk = fl.apply({}, {"replace": {"default": ["nope", "review-bugs"], "repos": {"../x": ["review-bugs"], "a/b": ["nope"]},
                                     "custom": [{"id": "x", "name": "X", "look_for": "y", "prefix": "BUG"}]}})
    check(junk == {"default": ["review-bugs"]}, "what names no lane, a bad repository or a lane not its kind is left out")
    check(refused({}, {"replace": "x"}) is not None, "a setting that is not one is refused")


for suite in (defaults_test, choose_test, custom_test, runs_on_test, replace_test):
    suite()
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
