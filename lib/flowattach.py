"""Files the user attaches to a conversation turn, kept in the task folder (attachments/<time>-<name>).

Images (png, jpeg, gif, webp, up to 5 MB) reach Claude as image content blocks; other files of a known kind (text,
code, data, PDF; up to 10 MB) are named by path in the message so Claude reads them. Anything else is refused with
the reason, before it is stored. A file pasted into a card's terminal (`any_kind`) is kept whatever its kind, up to
10 MB, since the program in the terminal reads it by its path; an image keeps the same rules either way.
"""
import base64
import os
import re
import secrets
import time
from pathlib import Path

FOLDER = "attachments"
IMAGE_MAX = 5 * 1024 * 1024
FILE_MAX = 10 * 1024 * 1024
UPLOAD_MAX = max(IMAGE_MAX, FILE_MAX)
# The most pictures one entry of the person's (a finding of their own) keeps.
PICTURES_MAX = 6
IMAGE_TYPES = {"png": "image/png", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp"}
IMAGE_SUFFIXES = {".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".gif": "gif", ".webp": "webp"}
FILE_SUFFIXES = {
    ".txt", ".md", ".markdown", ".rst", ".log", ".csv", ".tsv", ".json", ".jsonl", ".ndjson", ".yaml", ".yml",
    ".toml", ".ini", ".cfg", ".conf", ".xml", ".html", ".htm", ".css", ".scss", ".js", ".mjs", ".cjs",
    ".jsx", ".ts", ".tsx", ".vue", ".svelte", ".py", ".rb", ".go", ".rs", ".java", ".kt", ".swift", ".c", ".h", ".cc",
    ".cpp", ".hpp", ".cs", ".php", ".sql", ".sh", ".zsh", ".bash", ".graphql", ".gql", ".proto", ".tf", ".hcl",
    ".diff", ".patch", ".pdf", ".svg",
}


class AttachError(Exception):
    """An attachment flow will not take: `reason` is too_large, unknown_type, empty, not_found, or too_many."""

    def __init__(self, reason, message):
        Exception.__init__(self, message)
        self.reason = reason


def image_type(data):
    """png, jpeg, gif or webp from the file's first bytes, else None."""
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:3] == b"\xff\xd8\xff":
        return "jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def safe_name(name):
    name = os.path.basename((name or "").replace("\\", "/")).strip()
    name = re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("._") or "file"
    stem, dot, ext = name.rpartition(".")
    return (stem[:80] + dot + ext[:12]) if dot and stem else name[:90]


def classify(name, data, any_kind=False):
    """'image' or 'file', or raises AttachError: an image is known by its bytes, a file by its name (any name with
    `any_kind`)."""
    size = len(data)
    if not size:
        raise AttachError("empty", "%s is empty" % name)
    found = image_type(data)
    suffix = Path(name).suffix.lower()
    if found:
        if size > IMAGE_MAX:
            raise AttachError("too_large", "%s is %.1f MB; an image can be up to %d MB" % (name, size / 2 ** 20,
                                                                                         IMAGE_MAX // 2 ** 20))
        return "image"
    if suffix in IMAGE_SUFFIXES:
        raise AttachError("unknown_type", "%s is named like an image but is not a png, jpeg, gif or webp" % name)
    if suffix not in FILE_SUFFIXES and not any_kind:
        raise AttachError("unknown_type", "flow does not attach %s files (%s); attach images, text, code, data or PDF"
                          % (suffix or "extensionless", name))
    if size > FILE_MAX:
        raise AttachError("too_large", "%s is %.1f MB; a file can be up to %d MB" % (name, size / 2 ** 20,
                                                                                   FILE_MAX // 2 ** 20))
    return "file"


def info(path):
    """{id, name, kind, size, path} of a stored attachment."""
    path = Path(path)
    data = path.read_bytes()
    kind = "image" if image_type(data) else "file"
    name = path.name.split("-", 3)[-1] if re.match(r"^\d{8}-\d{6}-[0-9a-f]{4}-", path.name) else path.name
    out = {"id": path.name, "name": name, "kind": kind, "size": len(data), "path": str(path)}
    if kind == "image":
        out["media_type"] = IMAGE_TYPES[image_type(data)]
    return out


def store(task_dir, name, data, any_kind=False):
    """Checks and keeps one file in the task's attachments folder; returns its info."""
    name = safe_name(name)
    if classify(name, data, any_kind) == "image" and Path(name).suffix.lower() not in IMAGE_SUFFIXES:
        # The card's files route serves a file by its suffix (lib/flowhome.py task_file): an image named without one
        # of an image's (a paste named "screen") is kept under its own, or the app could never show it.
        name += "." + image_type(data)
    folder = Path(task_dir) / FOLDER
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / ("%s-%s-%s" % (time.strftime("%Y%m%d-%H%M%S"), secrets.token_hex(2), name))
    path.write_bytes(data)
    return info(path)


def find(task_dir, attachment_id):
    """The stored attachment with this id, or raises AttachError."""
    folder = (Path(task_dir) / FOLDER).resolve()
    if not isinstance(attachment_id, str) or "/" in attachment_id or attachment_id.startswith("."):
        raise AttachError("not_found", "no attachment %r" % attachment_id)
    path = folder / attachment_id
    if not path.is_file():
        raise AttachError("not_found", "no attachment %s in this task" % attachment_id)
    return info(path)


def pictures(task_dir, ids):
    """The stored pictures with these attachment ids, as an entry of the person's keeps them ({id, name, file}), or
    raises AttachError: one that is not there, one that is not a picture, or more than an entry takes."""
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        raise AttachError("not_found", "pictures is a list of attachment ids")
    ids = list(dict.fromkeys(ids))
    if len(ids) > PICTURES_MAX:
        raise AttachError("too_many", "a finding takes up to %d pictures; this has %d" % (PICTURES_MAX, len(ids)))
    out = []
    for i in ids:
        found = find(task_dir, i)
        if found["kind"] != "image":
            raise AttachError("unknown_type", "%s is not a picture; attach a png, jpeg, gif or webp" % found["name"])
        out.append({"id": found["id"], "name": found["name"], "file": found["path"]})
    return out


def kept(pictures):
    """The pictures of an entry that are still on disk, as attachments a turn takes (info)."""
    return [info(p["file"]) for p in pictures or [] if isinstance(p, dict) and p.get("file") and Path(p["file"]).is_file()]


def picture_note(pictures, whose="The reviewer"):
    """What a prompt says of an entry's pictures, for an agent that reads files by path: "" with none."""
    paths = [p["file"] for p in pictures or [] if isinstance(p, dict) and p.get("file") and Path(p["file"]).is_file()]
    if not paths:
        return ""
    return "%s attached %s of what they saw. Read %s before you answer (it is part of what they are saying): %s" % (
        whose, "a picture" if len(paths) == 1 else "%d pictures" % len(paths), "it" if len(paths) == 1 else "each",
        ", ".join(paths))


def adopt(task_dir, path):
    """An attachment from a path on disk: one already in the task's folder as it is, anything else checked and copied
    in."""
    path = Path(path).expanduser()
    if not path.is_file():
        raise AttachError("not_found", "%s is not a file" % path)
    folder = (Path(task_dir) / FOLDER).resolve()
    if path.resolve().parent == folder:
        found = info(path.resolve())
        classify(found["name"], path.read_bytes())
        return found
    if path.stat().st_size > UPLOAD_MAX:
        raise AttachError("too_large", "%s is %.1f MB; flow attaches up to %d MB" % (path.name, path.stat().st_size / 2 ** 20,
                                                                                    UPLOAD_MAX // 2 ** 20))
    # One stored elsewhere (the service's uploads for a new card) keeps its own name, not its stored file's.
    return store(task_dir, info(path)["name"], path.read_bytes())


def public(found):
    """What the app and the transcript see of an attachment (no local path)."""
    return {k: found[k] for k in ("id", "name", "kind", "size")}


def uploaded(found):
    """The upload's answer: what the app sees of it, and where it was kept on this machine (`path`, absolute), so a
    terminal there can be given the file (API level 29)."""
    return dict(public(found), path=str(Path(found["path"]).resolve()))


def message(text, attachments):
    """(prompt text, content blocks or None): files are named by path in the text; images become image blocks, in
    which case the whole message goes as content blocks, the images first and the text after them (as Anthropic's
    guidance on vision prompts advises)."""
    files = [a for a in attachments if a["kind"] == "file"]
    images = [a for a in attachments if a["kind"] == "image"]
    if files:
        text += "\n\nThe user attached %s; read %s from %s:\n%s" % (
            "a file" if len(files) == 1 else "%d files" % len(files), "it" if len(files) == 1 else "them",
            "its path" if len(files) == 1 else "these paths", "\n".join("- %s (%s)" % (a["path"], a["name"]) for a in files))
    if not images:
        return text, None
    blocks = [{"type": "image", "source": {"type": "base64", "media_type": a["media_type"],
                                           "data": base64.b64encode(Path(a["path"]).read_bytes()).decode()}}
              for a in images]
    return text, blocks + [{"type": "text", "text": text}]
