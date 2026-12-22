# trial_demo — free-trial plants (`/trial`)

Moved out of the core (the owner 8.12.2026: "להעביר את זה מודול נפרד", docs/platform/17 D-6). A platform module: no `plant_modules` row, no screen in
the owner's modules list. Its switch is the server env `TRIAL_SIGNUP` (`off` / `0` / `false` / `closed` / `no` closes the creation of NEW trial plants;
anything else, or unset, is open). Existing trial plants keep working with the switch closed.

| Folder | What |
|---|---|
| `api.ts`, `api-floor.ts` | every server function of the trial (door, verify, state, price a pack, open an order, floor demo, leads board) |
| `rules/` | pure: numbers and limits (`trial.ts`), texts he/en (`trial-text.ts`), privacy notice, language, **`switch.ts`** |
| `server/` | `mail.server.ts` (verify / lock / delete / hot-lead mails through GOLD FLOW's OUT), `care.server.ts` (nightly reminders + delete), `recovery.server.ts` (password reset of a buyer) |
| `ui/` | `trial-ui.tsx` (door, frame, shared parts), `trial-docs.tsx` (PDFs), `pages/` (the screens; `routes/trial*.tsx` only name them) |

What the core keeps (the only places that may import from here, pinned by `scripts/trial-module-boundary.test.mjs`):
`lib/mes/trial-hook.ts` (lazy loads + `isTrialPlant`, `trialDoorOpen`), `lib/auth/trial-user.ts` (`isTrialUserId`, `trialLocked`, no dependencies),
the `lib/mes/api.ts` barrel (so `api.startTrial` keeps working for every caller and test), and the route files.

The signup door shared with the real-plant wizard is **not** here: `src/lib/signup/` (see its header).
