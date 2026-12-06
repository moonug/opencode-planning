---
description: override the model used when the session auto-switches to the build agent after plan approval
---

# /set-build-model

Override which model the session switches to when `/plan-review` (or the
`plan_review` tool) approves a plan and the session auto-exits to the
build agent.

The selection is stored in the native Session state and survives opencode
restarts. Global model preferences seed new sessions only.

Usage:

- `/set-build-model` — show a numbered list of available models pulled
  from `client.config.providers()`. Reply with `/set-build-model N` to
  pick the Nth entry, or `/set-build-model <provider>/<model-id>` to set
  directly.
- `/set-build-model 5` — pick the 5th model from the last shown list.
- `/set-build-model <provider>/<model-id>` — set directly, e.g.
  `/set-build-model ya-glm/glm`.

Resolution on plan approval:

1. The session's selected Build model and variant, if present. If unavailable,
   the handoff fails closed instead of silently choosing another model.
2. The `build` agent's configured model.
3. The configured default model.

This command pins the session's Build selection. A later explicit picker
choice replaces it; `/plan-diag reset` clears the session's Plan and Build
selections. Neither operation changes global preferences.

Picker choices are saved immediately through the native per-agent Session
selection API. Saving a choice does not switch the executing agent or model;
Planning handoff remains the point that switches to Build.
