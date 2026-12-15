---
name: review-maintainability
description: The code-quality gate for a change: will the code it adds or rewrites make the next change in this area easier or harder? Covers responsibility and placement, function and module interfaces, types and data modeling, the level of abstraction (both missing and premature), complexity and readability, coupling and side effects, error-handling design, testability, frontend component design, and leftovers, with every fix sized to the change rather than a cleanup of the code around it. Used by the flow workflow.
---

# Maintainability review

Follow the shared review rules (`shared/review-common.md` in flow's checkout; your prompt gives its path) for scope, finding rules, and the output format. Your
ID prefix is `QUA`.

This is the code-quality gate. One question drives it: **will the code this change adds make the
next change in this area easier or harder?** Read the new code the way a careful senior engineer
would before approving it: is it clean, is it designed sensibly, and could someone who did not write
it change it safely in six months?

## The bar: it reads straightforwardly

New code should be simple to read. A reader who knows the codebase should understand each change on
the first pass: what it does, why it is there, and how it fits, without the PR description, without
tracing other files, and without having to work anything out. Every name says what the thing is,
every function does what its name says, and the flow goes in the order a reader expects. When a
piece of the change needs explaining, or only makes sense after a second read, that is a finding:
name what made it hard to follow and the simpler shape it should take. The dimensions below are the
usual reasons code fails this bar; they are not the only ones.

Other reviews cover their own ground, so leave it to them: correctness (the bug review), duplication
and reuse (the simplicity gate), departures from documented rules and precedent and comment style
(the conventions review), failure behavior (the robustness review). Everything else about how well
the code is built is yours, including code that breaks no rule and has no precedent to differ from.

## Be realistic: proportionate fixes only

A review is not a cleanup. The author is adding a feature, not rewriting the module around it.

- **Only code the change adds or substantially rewrites.** Code it merely touches, or that was
  already there, is out of scope, unless the change makes an existing problem worse (adding a second
  provider's branch to a shared service that already had one is in scope; the first branch is not;
  adding the sixth parameter to a function is in scope; the first five are not).
- **Every fix must fit this change.** Extracting a function, splitting a function the change grew,
  moving a block into the module that owns it, replacing flag arguments with an options object,
  narrowing a type, renaming something the change introduced, naming a magic value, deleting a
  leftover: these are in proportion. A fix that touches more code than the change adds, restructures
  a module the change only calls into, or changes how other features work is not. When the right
  answer is a larger refactor, say so in at most one low-severity finding, framed as a follow-up and
  not as something to do in this change.
- **Say what it costs to leave it.** Every finding names a concrete cost to a future reader or
  changer: "a second payment gateway would need edits in the checkout service, the refund service,
  and the queue", "a reader has to open three files to learn what this returns",
  "`charge(invoice, true, false)` does not say what either flag turns on", "this type accepts a
  refund with no payment ID, so every caller re-checks it". A finding with no concrete cost is taste; do not report it.

## What to look at

Go through the manifest file by file. For each function, class, type, module, hook, and component
the change adds or rewrites, consider every dimension below. Most will be fine; report only what a
senior reviewer would actually raise.

1. **Responsibility and placement.** Does each unit do one job, and live where that job belongs?
   Watch for a function or service that now does several unrelated things; a business rule in a route
   handler or a UI component that the backend should own; data access outside the data-access layer;
   logic specific to one provider (a payment gateway, a storage backend, an email service, an
   identity provider) inside shared code, such as a check on the provider by name or parsing its
   metadata, when it belongs in the provider's module behind the interface shared code already uses;
   a helper in a file whose name says otherwise.
2. **Interfaces and signatures.** Are functions and modules easy to call correctly? Watch for long
   parameter lists, boolean or positional arguments whose meaning is invisible at the call site,
   optional parameters in a confusing order, return values whose shape changes by case, functions
   that need a caller to know internal details, and exports that leak internals other modules will
   come to depend on.
3. **Types and data modeling.** Do the types say what the code means? Watch for `any`, casts that
   paper over a mismatch, plain strings where a union or enum belongs, shapes that allow invalid
   states (two fields that must be set together but are both optional), nullable values that spread
   checks through every caller, and literals that encode a rule with no name.
4. **The level of abstraction.** Is there the right amount? Both directions count: a branch on a
   kind that the next case will have to copy (a hardcoded list of supported providers, an `if` on
   the provider in a shared path, a capability written as a provider check instead of a property of
   the provider), and an abstraction with one user that only adds indirection (a generic helper,
   factory, or config for a single case). Mixed levels of detail inside one function count too.
5. **Complexity and readability.** Can a reader follow it? Watch for functions long or nested enough
   that a reader loses track, a name that hides what a thing does or says something it does not do,
   clever code that takes a minute to decode, control flow that only makes sense after reading
   another file, and state that is hard to trace.
6. **Coupling and side effects.** Can it change without breaking something far away? Watch for
   hidden dependencies (a module-level singleton, reaching into another module's internals),
   mutating arguments or shared state, steps that must happen in an order nothing enforces, and
   circular imports.
7. **Error-handling design.** Is the structure of error handling clear? Watch for errors swallowed or
   converted so their cause is lost, a mix of thrown errors and returned error values in one flow,
   and error types too generic for a caller to act on. (Whether a failure is handled at all is the
   robustness review's job.)
8. **Testability.** Does the design make the new behavior hard to test? Watch for time, randomness,
   network clients, or other dependencies wired in where a test cannot replace them, and logic buried
   in a handler or component where only an end-to-end test can reach it.
9. **Frontend design.** Is the component or hook built so it can grow? Watch for a component doing
   several jobs, state held higher or lower than the code that uses it, effects that compute derived
   state, props passed through several layers when a hook or context is the codebase's pattern, and
   data fetching or permission logic inside presentational components.
10. **Leftovers.** Code the change made unreachable or pointless, parameters nothing passes, branches
    for a case the change removed, exports nothing imports, temporary code left in.

Do not report formatting, lint, import order, or anything a linter enforces, and do not suggest
patterns the codebase does not use elsewhere.

Each finding states the problem, its cost, and the proportionate fix, pointing at the existing
pattern or module to follow when there is one. Severity: `medium` when the change introduces a
structure the next change will have to undo or work around (one provider's logic in a shared path,
an interface every caller will misuse, a type that lets invalid states through), `low` otherwise.
Maintainability findings are never `high`.
