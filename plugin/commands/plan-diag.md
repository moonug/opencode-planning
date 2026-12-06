---
description: inspect durable plan-review model state for the current session
---

# /plan-diag

Inspect the native Plan and Build model selections for the active session.
Use this when the Planning handoff did not use the expected Build model.

Usage: `/plan-diag` — print current selections
       `/plan-diag reset` — clear Plan and Build selections for this session

Output sections:

1. **Plan and Build selections** — the current session's durable model,
   variant, and pin state, if selected.
2. **Current session** — the session ID.

Selections are saved immediately and do not change the executing model or
agent. Global model preferences seed new sessions only. A reset clears this
session's selections; it does not change global preferences.

You can also use:

- `/set-build-model <provider>/<model>` before approving the plan
- Choose a model for Build in the model picker

Diagnostic log lines `plan-review: ...` are emitted to the opencode log.
