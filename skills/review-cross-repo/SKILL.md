---
name: review-cross-repo
description: Check where the repositories of a multi-repository change meet - what one side promises or sends against what the other side actually does or accepts - covering docs that describe another repository's code, request and response shapes, renamed fields, routes, and errors, exported names and import paths, version floors and release notes, and defaults and limits that must agree. Runs only when a change spans linked worktrees; each repository's own diff is reviewed separately. Used by the flow workflow.
---

# Cross-repository review

Follow the shared review rules (`shared/review-common.md` in flow's checkout; your prompt gives its path) for finding rules and the output format, except where
this file says otherwise. Your ID prefix is `XR`.

The change spans more than one repository. Each repository's own diff has its own reviews, which judge
that side's code on its merits. You own only what none of them can see: whether the sides agree. A
problem that sits wholly inside one repository is not yours, even when you notice it; leave it to that
repository's reviews.

## 1. Map the seams

Read the manifest and each repository's diff, then list every place one side depends on the other:

- docs or examples in one repository that describe what another repository's code does: method and
  parameter names, defaults, return fields, errors raised, what happens after a call
- requests one side sends and the other side's route accepts: paths, methods, body and query fields,
  their types, nullability, and limits
- responses one side returns and the other side parses: field names, shapes, optional fields, status
  codes, error bodies
- names readers import or call: is it exported where the docs say, under that name
- versions: the release that ships a behavior against the version the docs or a dependency pin name
- shared vocabulary: enums, error codes, and constants written on both sides
- docstrings, help text, or comments on one side that restate the other side's behavior

Write a `## Seam ledger` section before `## Findings`, one line per seam: the two places (as
`file:line` on each side), what you compared, and **OK** or **Mismatch: XR-n**. Say what you compared
as one plain sentence a reader who has not read the code can follow, naming each side by what it is
rather than by its file, status code or field ("The dashboard's Export button and the app agree on what
an export request carries"); the places carry the detail. The app shows this sentence first, and the
title of an XR finding as the reason they disagree ("The docs promise Excel files; the app refuses
anything but CSV"), so give each XR finding a title in those words too.

## 2. Check each seam against the code

For each seam, read both sides at the exact lines. A claim in docs is checked against the code it
describes, not against another doc. When a related repository is named in your prompt (a backend or
proxy neither side changed), check the seam against it too.

A mismatch is a finding when a reader or caller following one side hits a wrong result on the other:
an ImportError, a TypeError, a 400 the docs do not mention, a field that is always empty, behavior that
differs from what the page says. Name the reader's action and what they get.

## 3. Where to put the finding

Put the finding on the side that should change, usually the one that makes the promise (the docs, the
docstring, the request builder), with the other side's `file:line` in the problem text. Use
`<name>:<path>` for files in a linked repository, exactly as the manifest writes them.

## Output

- Use the shared output format with the `XR` prefix.
- `files_reviewed` is optional for this review. When you include it, list only files with a seam.
