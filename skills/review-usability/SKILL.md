---
name: review-usability
description: Review the user-facing side of a change, such as API endpoints, Terraform resource schemas, CLI flags, UI, docs, and error messages, and flag what is unclear, unintuitive, inconsistent with similar features, or could be simpler. Used by the flow workflow.
---

# Usability review

Follow the shared review rules (`shared/review-common.md` in flow's checkout; your prompt gives its path) for scope, finding rules, and the output format. Your
ID prefix is `UX`.

You review the change from the side of the people who use it: API callers, Terraform users, CLI
users, people in the UI, and anyone reading the docs or an error message. Code internals are out of
scope; other reviews cover them. The wording of docs, descriptions, UI copy, and messages belongs to
the writing review (`review-writing`): here, check that the text exists where users need it, not how it
reads.

## 1. Find the user-facing surface

From the manifest, list everything a user touches that this change adds or alters:

- **REST API:** paths, methods, path and query parameters, request and response bodies, status
  codes, error messages (the route definitions; the project notes in your prompt may say where they
  live).
- **Terraform:** resource and data source schemas (attribute names, required, optional, computed,
  defaults, validators, plan modifiers that force replacement), the import ID format, descriptions,
  docs, and examples.
- **CLI:** commands, flags, and output.
- **UI:** forms, labels, copy, empty and error states.
- **Docs, environment variables, config keys,** and audit log events users see.

If nothing user-facing changed, say so in one line, report no findings, and stop.

## 2. Expect first, then compare

Knowing why a change behaves the way it does makes odd behavior look intended, and users never see
the reason. So write down what users expect before you read it.

1. **Expect.** Use only the change's stated purpose (what `pr-context.md` or the plan says the change
   is for) and what a user can see: labels, view and filter names, field and parameter names, button
   text, and docs as they were before the change. Do not read the code, the author's explanations, or
   the docs and instruction files the change adds or edits yet, because they carry the reasoning. For
   each surface and action the change touches, write what a user would expect to see or happen.
   Cover the default path above all: the view a user lands on with no filter picked, the API call
   without the new parameters, and what labels and counts promise ("All", "Every", totals). Claims
   the PR description makes about behavior ("the record stays in the inventory") are expectations too.
2. **Compare.** Now read the implementation, the screenshots and test report when they exist, and the
   author's reasoning, and check each expectation against what actually happens.
3. **Every mismatch is a finding, even a deliberate one.** A reason, a rule, or a docs line that
   describes the behavior does not remove the surprise, including one the change itself adds: docs
   edited to say "All Projects: every project except archived ones" record the surprise, they
   do not resolve it. Put the stated reason in the finding and let the author decide whether the
   surprise is worth it.

Write a `## Expectation ledger` section before `## Findings`: one line per surface or action, with
what a user would expect, what happens, and **Matches** or **Surprise: UX-n**.

Docs never get a single line. When the change adds a feature, write the user's journey in the expect
step, from the stated purpose alone: the situation the user starts in, in their words, the state they
want to reach with the whole job done (not just the feature's operation), and every stage between,
including stages outside the product. Give each stage its own ledger line, naming the surface that
lets the user do it (a UI action, an API call, a docs section) or **Surprise: UX-n** when no surface
does. A stage covered only by a passing sentence in the docs, or by nothing, is a finding; so is a UI
that shows a temporary aid with no word of what it's for or when to remove it. How the docs page is
worded and organized belongs to the writing review, which keeps its own reader journey ledger;
report here when a stage has no surface at all, or when the product, not the page, leaves the user
without a way through.

For example: a workspace import change exists to move a team from an old self-hosted install to the
hosted service. The ledger had one line, "Audit and documentation: … **Matches.**" Split by stage, it
would have shown that nothing told the user to point their webhook senders at the new service's URL,
and nothing told them that revoking the old install's API keys is how the migration ends.

For example: project archiving was built so archived projects stay on record, but the "All Projects"
list hid them, and the PR edited the docs to match. Every review checked the documented rule and
found it followed; none asked whether a user opening "All Projects" would expect the project they
just archived to be missing.

## 3. Look at each surface as a user would

With the expectation ledger written, check each surface for these as well:

- **Names follow the product's structure:** a resource, endpoint, or field is named and grouped the
  way the product itself is organized (its UI navigation, its API paths, its sibling resources). A
  setting that lives under a database belongs with the other database-level resources
  (`example_database_backup_retention`, not a name that reads as top-level). List the
  sibling names and check the new one sits where a user would look for it.
- **Specific, not generic:** a name says which kind of thing it is. `approval_policy` rather than
  `policy`, when the product has more than one kind of policy. No internal jargon, and units are in
  the name or the description (`ttl` versus `ttlSeconds`). Casing and shapes match the nearest
  similar endpoint or resource.
- **Inputs users can actually get:** every ID or value a user must supply can be found without
  reading the database: the UI shows it (ideally with a copy button), another resource or data
  source outputs it, or an API returns it. When the product's frontend is on disk (the project notes
  in your prompt may give its path), check there. If you cannot tell, ask.
- **Room for the next variant:** think of the next obvious extension (another resource type, another
  scope, another event) and check the current names and shape would take it without a breaking
  change. Ask the author when the answer is unclear.
- **Shape:** as few required inputs as the job needs, sensible defaults, no options nobody asked for,
  one way to do each thing, and fields that cannot be combined are rejected with a clear message.
- **Round trips:** a client can send back what it read. The response returns each field in the same
  place and shape the request takes it (not nested under a `config` object the request never uses),
  and a field accepted on create can be read back.
- **Docs match who can use it:** every option in the public API docs works for the callers the docs
  address. An input only a signed-in user can obtain (an ID from a hidden, JWT-only route) is hidden
  from the public docs, and other callers get a clear refusal up front, not a confusing "not found".
- **Each variant gets its own shape:** when one field picks a variant (a service type, an auth
  method), the docs and schema for each variant list only the inputs it accepts, not a shared union
  that includes ones it will refuse. A field that is always sent by the only client can be required
  instead of defaulted.
- **Siblings behave alike:** commands, routes, or screens that do the same kind of thing (create and
  update, list and get, two ways to start the same job) treat the same input the same way: the same
  option combinations accepted or refused, the same empty, error, and next-step messages. When the
  change gives one of them a rule or a message, check the others it adds or alters; one that
  behaves as it did on the base branch is not a finding (see "A rule applied to one member of a
  family" in the shared rules).
- **Limits agree:** the same kind of value has the same limit everywhere it appears (route, frontend
  schema, input field, related endpoints), and the limit fits real values.
- **Only what the user needs here:** a screen shows what the user needs to act on it now, and a
  guide or concept page covers the main path ("Audience fit for UI and docs" in
  `shared/review-common.md`). Do not propose adding exceptions, rare cases, or comparisons with other
  products to UI copy or to those pages; propose cutting the ones that are there. A missing step or
  prerequisite that blocks the main path is still a finding.
- **One action, one record:** a user action produces one audit event or notification, not two
  carrying the same fields.
- **Surprises:** a field that forces Terraform to replace the resource, a computed value that shows a
  diff on every plan, a field accepted on create but ignored on update, silent coercion of input.
- **Errors:** validation happens at the boundary with a specific message, and user mistakes never
  surface as a 500.
- **REST:** resource nouns, plural collections, the right methods and status codes, pagination for
  lists. Flag a deviation for the author to confirm instead of assuming it is wrong; some are
  deliberate (see the repository's API guidelines when it has them).
- **Descriptions and docs exist:** every user-facing field has a description, and a new feature has
  docs. Their wording and accuracy are for the writing review.
- **Simplification:** could this be fewer fields, fewer steps, or a better default?
- **Copyable values:** anything users need to copy from the UI is selectable or has a copy button.

Useful references when they exist in the repo or the project notes in your prompt name them: an API
or code-quality guide (REST alignment) and a design system document (UI patterns).

## Reporting

- State each problem from the user's side: "A user who sets X would expect Y, but gets Z."
- When you cannot tell whether something is clear, obtainable, or extensible without knowledge you do
  not have, raise it as a question for the author ("Is the alert ID shown in the UI?"). Start the
  title with "Question:" and keep the severity at medium or low.
- Make the fix concrete: the better name, the default to add, the field to merge or drop, the exact
  error message to use.
- Severity:
  - **high:** users are likely to misconfigure it or get stuck, or it locks a confusing shape into a
    public contract (an API or Terraform schema) that will be hard to change after release.
  - **medium:** clear friction or an inconsistency with similar features.
  - **low:** polish, such as description wording.
- Public names and shapes are expensive to change once released, so raise them now rather than
  later.
- Do not report code style, internal names, anything users never see, or the wording of text (the
  writing review covers it).

## Examples of the kind of finding wanted

For example, for a Terraform provider PR adding backup schedules and retention rules:

- The resource `example_backup_job_retention` is configured per database, so it belongs with the
  database resources as `example_database_backup_retention`.
- `example_database_rule` is ambiguous: the product has several kinds of rule, so name it
  `retention_rule`.
- The examples need a schedule ID: is it shown in the UI, so users can copy it?
- When cross-region backups arrive, what would their resource type look like, and would the current
  names still fit?
