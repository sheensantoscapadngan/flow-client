"""What a change can be checked by when there is no stack to run its app in (app/docs/design.md section 40, "With no
stack"). A change that can be checked by running something gets a test pass, and a missing manifest is no reason to
skip one. `found` looks for these in order, and answers with the first of them the repository has:

1. its manifests' own test commands (`manifests`), read the way stack-init reads a repository;
2. a test target in a Makefile, justfile or Taskfile, and a test script (scripts/test, bin/test, test.sh);
3. test files with nothing that says how they run (a tests/ folder of shell tests);
4. with no tests at all, the command the repository is for: an executable script at the top or in bin/, or one a
   manifest installs. Not in a repository with an app (`app`): that one waits to be set up, as it did.

Each is a dict. `from` is the file or folder it was found in. `command` is how it runs, only where a file here says so
or it can be run as it is; else None, and `found` says what is there, so the tester works out how it runs from the
files themselves. `product` marks the repository's own command (4).

Nothing is run while looking, and it is cheap enough for a card's status: outside the manifests it is one `git
ls-files`, asked once per status build (flowrepos.looked_up), and a few small files read. Only tracked and new files
count, never ignored ones: they are what a pass's copy of the worktree holds (bin/flow suite_copy).
"""
import json
import re
import subprocess
from pathlib import Path

# The most read of a file while looking.
READ_MAX = 256 * 1024
# Folders that hold a repository's tests, by their name in any case.
TEST_FOLDERS = ("test", "tests", "spec", "specs", "t")
# Where a test script or the repository's own commands are looked for: the top, and these.
SCRIPT_FOLDERS = ("bin", "script", "scripts")
TEST_SCRIPT = re.compile(r"^(run[-_]?)?tests?([-_](all|ci|e2e|integration|local|suite|unit))?"
                         r"(\.(sh|bash|zsh|py|rb|pl|js|mjs|cjs|ts))?$", re.I)
# A file whose name says it is a test: test_orders.py, orders-test.sh, orders.spec.ts, OrdersTest.php, orders.bats.
TEST_FILE = re.compile(r"(^|[-_.])(test|spec)[-_.].*\w\.\w+$|[-_.](tests?|spec)\.\w+$|^Test[A-Z]\w*\.\w+$"
                       r"|[a-z0-9]Tests?\.\w+$|\.(bats|t)$")
# What a file of tests is never written in: data, notes and settings kept beside them.
NOT_CODE = re.compile(r"\.(md|txt|rst|json|ya?ml|toml|ini|cfg|lock|csv|xml|html|css|snap|png|jpe?g|gif|svg|pdf|out)$", re.I)
# Scripts that look after a repository rather than being what it is for, by the first word of their name. One of them
# is never run as the change's test: it may install, publish or start something.
HELPERS = {"autogen", "bootstrap", "build", "bundle", "ci", "clean", "configure", "conftest", "console", "deploy", "dev",
           "docker", "down", "entrypoint", "fmt", "format", "gradlew", "install", "lint", "make", "mvnw", "noxfile",
           "package", "post", "pre", "publish", "release", "run", "serve", "server", "setup", "start", "stop", "teardown",
           "uninstall", "up", "worker"}
# Files only a repository with an app to start has.
APP_FILES = ("docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml", "docker-compose.dev.yml",
             "Procfile", "Procfile.dev", "manage.py", "config.ru", "artisan", "wsgi.py", "asgi.py", "index.html",
             "index.php", "public/index.php", "public/index.html", "fly.toml", "netlify.toml", "vercel.json", "app.yaml")
APP_SCRIPTS = ("start", "dev", "serve", "preview")


def found(worktree):
    """[{"command", "from", "found", "product"}] (above); [] when there is nothing to run."""
    w = Path(worktree)
    suites = manifests(w)
    if suites:
        return suites
    names = listed(w)
    runs = targets(w, names) + scripts(w, names)
    if any(s["command"] for s in runs):
        return runs
    return runs + test_files(w, names) or ([] if app(w) else products(w, names))


def manifests(worktree):
    """The repository's own test commands, read from its manifests."""
    w = Path(worktree)
    has = lambda *names: next((n for n in names if (w / n).exists()), None)  # noqa: E731
    suites = []
    python = has("pyproject.toml", "setup.py", "setup.cfg", "requirements.txt")
    if python and (has("pytest.ini", "tox.ini", "conftest.py", "tests", "test")
                   or "pytest" in ((w / python).read_text(errors="replace") if (w / python).is_file() else "")):
        suites.append({"command": "pytest", "from": python})
    npm = package(w).get("scripts")
    # `npm init` writes a test script that only fails, which is no suite.
    if isinstance(npm, dict) and npm.get("test") and "no test specified" not in str(npm["test"]):
        tool = "pnpm" if has("pnpm-lock.yaml") else "yarn" if has("yarn.lock") else "npm"
        suites.append({"command": "%s test" % tool, "from": "package.json"})
    for marker, command in (("go.mod", "go test ./..."), ("Cargo.toml", "cargo test"), ("mix.exs", "mix test"),
                            ("pom.xml", "mvn test")):
        if has(marker):
            suites.append({"command": command, "from": marker})
    gradle = has("build.gradle", "build.gradle.kts")
    if gradle:
        suites.append({"command": "./gradlew test" if has("gradlew") else "gradle test", "from": gradle})
    if has("Gemfile") and has("spec", "test"):
        suites.append({"command": "bundle exec rspec" if has("spec") else "bundle exec rake test", "from": "Gemfile"})
    return suites


def package(w):
    try:
        data = json.loads((w / "package.json").read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def listed(w):
    """The files a test or a command is looked for in, tracked and new: the top's, SCRIPT_FOLDERS', and everything
    under TEST_FOLDERS. [] outside a git repository."""
    import flowrepos
    where = [":(glob)*"] + [":(glob)%s/*" % d for d in SCRIPT_FOLDERS] \
        + [":(glob,icase)%s/**" % d for d in TEST_FOLDERS]
    try:
        r = flowrepos.looked_up(["git", "ls-files", "-z", "-co", "--exclude-standard", "--"] + where, cwd=str(w),
                                capture_output=True, text=True, errors="replace", timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        return []
    # A name with a line break or another control character in it could pass for a line of the tester's prompt.
    return sorted({n for n in r.stdout.split("\0") if n and n.isprintable() and (w / n).is_file()}) \
        if r.returncode == 0 else []


def text(w, name):
    try:
        with open(str(w / name), errors="replace") as f:
            return f.read(READ_MAX)
    except OSError:
        return ""


def executable(w, name):
    try:
        return bool((w / name).stat().st_mode & 0o111)
    except OSError:
        return False


def script(w, name):
    """Whether the file is a script that can be run as it is: marked executable, its first line naming what runs it."""
    if not executable(w, name):
        return False
    try:
        with open(str(w / name), "rb") as f:
            return f.read(2) == b"#!"
    except OSError:
        return False


def targets(w, names):
    """A test target in a Makefile, justfile or Taskfile at the top."""
    out = []
    for name in names:
        low = name.lower()
        if low in ("makefile", "gnumakefile"):
            defined = {t for m in re.finditer(r"^([\w./-][^\n:=#]*)::?(?!=)", text(w, name), re.M)
                       for t in m.group(1).split()}
            tool = "make"
        elif low in ("justfile", ".justfile"):
            defined = set(re.findall(r"^@?([\w-]+)(?:[ \t][^:\n]*)?:(?!=)", text(w, name), re.M))
            tool = "just"
        elif re.match(r"^taskfile(\.dist)?\.ya?ml$", low):
            defined = tasks(text(w, name))
            tool = "task"
        else:
            continue
        target = next((t for t in ("test", "tests", "check") if t in defined), None)
        if target:
            out.append({"command": "%s %s" % (tool, target), "from": name})
    return out


def tasks(body):
    """The names under a Taskfile's `tasks:`, read by their indentation (Python has no YAML of its own)."""
    m = re.search(r"^tasks:[ \t]*(?:#.*)?\n((?:[ \t]+.*\n|[ \t]*#.*\n|[ \t]*\n)*)", body + "\n", re.M)
    lines = [l for l in (m.group(1) if m else "").splitlines() if l.strip() and not l.lstrip().startswith("#")]
    indent = re.match(r"[ \t]*", lines[0]).group(0) if lines else ""
    keys = (re.match(re.escape(indent) + r"(['\"]?)([\w:.-]+)\1:(?:\s|$)", l) for l in lines)
    return {k.group(2) for k in keys if k}


def scripts(w, names):
    """A script that runs the tests by its name: scripts/test, bin/test, test.sh, run-tests."""
    out = []
    for name in names:
        folder, _, last = name.rpartition("/")
        if folder in ("",) + SCRIPT_FOLDERS and TEST_SCRIPT.match(last):
            out.append({"command": "./" + name, "from": name} if script(w, name) else
                       {"command": None, "from": name, "found": "%s, a test script that isn't marked executable or "
                                                                "doesn't say what runs it" % name})
    return out


def is_test(path):
    """Whether a file is part of a repository's automated tests, by its path: named as a test, or code in a folder of them."""
    folders, file = path.split("/")[:-1], path.rsplit("/", 1)[-1]
    return not NOT_CODE.search(file) and bool(
        TEST_FILE.search(file) or any(f.lower() in TEST_FOLDERS[:4] + ("__tests__",) for f in folders))


def test_files(w, names):
    """Test files with nothing beside them that says how they run: by their names at the top, and in a test folder
    the ones that can be run as they are too."""
    folders = {}
    for name in names:
        folder = name.split("/", 1)[0] if "/" in name else ""
        file = name.rsplit("/", 1)[-1]
        if folder and folder.lower() not in TEST_FOLDERS or NOT_CODE.search(name) or file.startswith("."):
            continue
        if TEST_FILE.search(file) or folder and script(w, name):
            folders.setdefault(folder, []).append(name)
    return [{"command": None, "from": folder + "/" if folder else files[0],
             "found": "%s (%s%s)" % ("%d test file%s %s" % (len(files), "" if len(files) == 1 else "s",
                                                             "in %s/" % folder if folder else "at the top"),
                                     ", ".join(files[:3]), ", ..." if len(files) > 3 else "")}
            for folder, files in sorted(folders.items())]


def app(w):
    """Whether the repository has an app to start, as its files say."""
    if any((w / n).is_file() for n in APP_FILES):
        return True
    pkg = package(w)
    npm = pkg.get("scripts")
    if isinstance(npm, dict) and not pkg.get("bin") and any(npm.get(s) for s in APP_SCRIPTS):
        return True
    return any(re.search(r"^[ \t]*EXPOSE[ \t]", text(w, n), re.M | re.I) for n in ("Dockerfile", "Containerfile")
               if (w / n).is_file())


def products(w, names):
    """The commands the repository is for: the executable scripts at the top and in bin/ that are no helper of its own
    (HELPERS), and the ones package.json or pyproject.toml install."""
    out = [{"command": "./" + n, "from": n, "product": True} for n in names
           if (n.startswith("bin/") or "/" not in n) and script(w, n)
           and re.split(r"[-_.]", n.rsplit("/", 1)[-1].lower())[0] not in HELPERS | {""}]
    pkg = package(w)
    given = pkg.get("bin")
    installs = [("package.json", str(pkg.get("name") or "").split("/")[-1])] if isinstance(given, str) else \
        [("package.json", n) for n in given] if isinstance(given, dict) else []
    m = re.search(r"^\[(?:project|tool\.poetry)\.scripts\][ \t]*\n((?:(?!\[).*\n)*)", text(w, "pyproject.toml") + "\n", re.M)
    installs += [("pyproject.toml", n) for n in re.findall(r"^[\"']?([\w.-]+)[\"']?[ \t]*=", m.group(1) if m else "", re.M)]
    return out + [{"command": None, "from": f, "found": "the command `%s`, which %s installs" % (n, f), "product": True}
                  for f, n in installs if re.fullmatch(r"[\w@.-]+", n)]
