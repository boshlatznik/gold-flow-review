# Order intake: the learning loop

Owner, 22.11.2026: use the cheapest and fastest model that gives a good result; keep an index of rules; for every order that was read in a new format, check how it was then entered manually (or approved by the automation) and learn from it for next time. After a few hundred examples the mechanism should be almost perfect.

This is a design with a first data-capture step (stage 1 below). Nothing here changes how a mail or a file is classified or read.

## 1. What already exists, and what is missing

| Part of the loop | Exists | Where | Missing |
|---|---|---|---|
| Snapshot of what was read | Yes, in three places | Mail: `mail_proposals.payload.order`. Dropped file: `order_read_snapshots` (90 days). Every model output of a new format: `order_model_reads` (output, score, ms, chosen, truth). `readBy` on the read (source, template, confidence). | One place and one key. No cost per read (only `ms`). Snapshots are deleted after 90 days (files). |
| Format key | Yes | `formatKeyOf` / `formatKeyFromResult` (`ai/order-score.ts`): `tax:<id>` or `domain:<d>` or `name:<n>`, plus `text` / `scan` | Done 26.11 (stage 2): `order_field_audit.format_key`, written from `readBy.formatKey` of the read. Reads from before that have no key. |
| Field-level diff, read vs saved | Yes, for an order saved from the document | `auditFields` (`rules/order-audit.ts`), `auditSavedOrder` at the end of `createPurchaseOrder`, table `order_field_audit` (same / changed / filled / empty per field and line), report `fieldAudit` in the intake digest | An order the office entered by hand **without** the proposal's screen is never compared. That is the owner's main case: 192 of the 243 manual rejections (79%) were "already opened". |
| Truth for model choice | Yes | `learnFromSaved` (`ai/compare.server.ts`): when any order is saved, model reads with the same order number get a truth score, and `order_formats.best_model` becomes the model with the best average | Chooses the highest score, not the cheapest that is good enough. Needs 3 models to have answered (`LEARN_MIN_MODELS`). No cost cap. Matches only by exact order number within 30 days. |
| Gate learning | Yes | `mail_examples`, `loadExamples`, `learnRejected`, `learnMissedOrder` (a missed order teaches the gate) | Only classification (order or not), not fields. |
| Deterministic per-customer rules | Yes, written by hand | `po-templates/` (Custa, Custc, Custe, Custb, MES, Brody), `mail/customer-rules.ts`, `rules/po-complete.ts` checks | Nothing turns repeated corrections into a rule. |
| Rule index with versions | For mail rules only | `mail_rules` (open PR #58) | Not for field corrections. |
| Convergence report | Partly | `fieldAudit`: per customer and field, how often the reader was right | Done 26.11 (stage 2): `intakeAccuracy`, per customer and format by week, on a screen. |

## 2. The loop

1. **Read.** Whoever reads (template, text reader, a model) leaves a snapshot with the format key, customer, reader, template or model, confidence, time and, when known, cost. The format key is the one that exists today.
2. **Decide.** Unchanged: proposal, approval, or automatic closing.
3. **Compare, whichever way the order reached the system.**
   - Opened from the proposal or from a dropped file: `order_field_audit` (exists).
   - Opened by hand and the proposal then closed as "already opened", by a person or by the system: the read is compared with the jobs that were opened. **This is the stage 1 spike** (`intake_learning`, `captureManualMatch`).
   - Opened by hand and never matched to a proposal: out of scope until matching exists (#59 reconciles the queue with opened orders).
4. **Aggregate.** Per customer + format key + field: how often the read was `same`, `changed` (both values kept) or `filled`.
5. **Propose a rule.** When the same correction repeats (see section 4) the system proposes an override for that customer and format. It is shown to the owner; it is never applied silently.
6. **Choose the model.** Per format key, the cheapest and fastest model that reaches the accuracy target on the examples of that format (section 5).
7. **Report.** Per customer and week: how many reads needed no correction.

## 3. What is stored per read

| Field | Source today | Note |
|---|---|---|
| format key, customer, tax id | read result | exists |
| reader (`template`, `layout`, `text`, `ai`), template id, confidence | `readBy` | exists |
| model name | `order_model_reads.model` | only for new formats that were compared |
| duration | `order_model_reads.ms` | |
| cost | not stored | add token counts from the provider answer when it is available; price lookup is a separate table kept by the owner, not in code |
| the read fields | proposal payload / snapshot | keep with the example, not for 90 days only |
| the saved fields and who saved | `order_field_audit` / `intake_learning` | |

## 4. How corrections become rules

- A correction is one row with outcome `changed` or `filled` for a field, keyed by customer + format key.
- A candidate rule needs **the same correction at least N times**, for example the same label mapped to the same field, or the same fixed offset on a date. N starts at 5 and is the owner's setting; no rule from a single case.
- A rule is deterministic and narrow: it applies to one customer and one format key, to one field, with a pattern. It never touches other customers. It has a version, an author (`system proposal` or a person), a hit count, and a switch.
- **Never silent.** A proposal waits in a list. The owner accepts, edits or rejects it. An accepted rule is shown on every order it touched ("changed by rule v3").
- **Measured before it goes live.** A proposed rule is run on the stored examples of that customer. It is offered only if it fixes the corrections and breaks none of the cases that were already right.
- **Self-checking after it goes live.** If an order that a rule touched is later corrected on that field, the rule is flagged; a second time it switches itself off (the owner may prefer the first time, as with mail rules).

## 5. Choosing the model per format

- Candidates come from the compare list. A format starts with the models that are allowed for new formats.
- For each format, the examples that have a truth (a saved order) are scored with the existing `truthScore`. The chosen model is the cheapest and then fastest candidate whose score is at or above the target (for example 95 of 100) over at least a minimum number of examples (for example 10).
- Re-evaluated as examples grow, and when a new model is added to the list. A model that times out is not a candidate (13.10: one model timed out on 36 of 63 reads).
- A cap on the cost of re-evaluation: a re-evaluation runs on stored examples only when the owner asks or once a week, and on a limited sample. Without prices in the system the cap is a number of model calls, not money.
- A format that a deterministic template reads and that passes its checks never needs a model.

## 6. Convergence report

Per customer and week: reads, reads with no correction, share clean, and the fields that were corrected most. A customer is "converged" when the share stays above the target for several weeks. `fieldAudit` is the base; it needs the week axis and the format key. Stage 1 adds `intakeLearningReport`, a list per customer, format and week of reads and clean reads for the new capture. Stage 2 (section 12) puts both on a screen.

## 7. Privacy

Examples hold order data (customer, tax id, prices, quantities). They stay in the database. They are never committed, never put in PR text, and a copy for evaluation goes to the plant machine's private fixtures folder (see the evaluation runner, PR #56). Deleting a customer must delete or anonymise their examples (add `intake_learning` to the customer-merge guard when it goes beyond a spike).

## 8. Risks and guards

| Risk | Guard |
|---|---|
| A wrong learned rule silently corrupts orders | No silent rules; N repeats; test on stored examples first; visible "changed by rule"; self-switch-off; one-click revert |
| Feedback loop: the system learns from its own output (an order approved by the automation without a human check) | Only human corrections count as truth. An order approved untouched counts as "same" only for the reader that produced it, and never raises a rule |
| Staff enter an order differently on purpose (a price agreed by phone, a different quantity) | A correction becomes a candidate only after N identical ones, and quantities and prices are never auto-ruled: only label mapping, date offsets and field choice |
| Duplicates or wrong matches skew the data | Capture only when the order was matched by number and customer or by content; one row per proposal and field |
| Format key too coarse (one tax id with two layouts) | Add the layout (reader plus template) to the key if one customer has two layouts |
| Cost grows with examples | Re-evaluation capped by a number of calls, on request or weekly |

## 9. Plan and build effort

| Stage | What | Effort |
|---|---|---|
| 1 (this PR) | Capture how a hand-entered order differs from the read, behind an owner-only switch, off by default: `intake_learning`, two hooks (a person's "already opened" and the system's sure-duplicate closing), a weekly report function | done, small |
| 2 (done 26.11) | The format key on the field audit, the week axis, a screen for both reports, and a control for the stage 1 switch (section 12) | done, small |
| 3 | Cost per read (token counts); a table of model prices owned by the owner | small |
| 4 | The model chooser: cheapest model meeting the target, re-evaluation job with a call cap | medium |
| 5 | Rule proposals from repeated corrections, a list for the owner, versions, test on stored examples, self-switch-off | large |
| 6 | Match hand-entered orders that never had a proposal (builds on #59) | medium |

Stages 1 to 3 give data and visibility only. Stages 4 and 5 change behaviour and each needs the owner's approval and the evaluation set (#56) with real fixtures first.

## 10. Stage 1, what the code does

- `plants.intake_learning_capture` (migration 0264, additive): off by default. Owner-only server function `intakeLearningCapture`.
- When a proposal is closed as a duplicate (`rejectProposal` with the one-click "already opened", or `closeAsDuplicate` for a sure duplicate) and the switch is on, `captureManualMatch` compares the proposal's read with the jobs that were opened (`auditFields`, the same comparison as `order_field_audit`) and stores one row per field in `intake_learning` with the format key, customer, reader, template and confidence. One row per proposal and field; a repeat adds nothing.
- It records only, after the decision. It does not change a classification, a read, a closing or any other decision, and it never throws.
- `intakeLearningReport` (owner only): per customer, format and week, how many proposals were checked and how many were read without a correction.
- Not done in stage 1: a screen (done in stage 2, section 12), cost (done, section 11), the model chooser, rule proposals, a purge of old examples.

## 11. Cost per read (22.11, built)

- **Where prices come from:** the public Vercel AI Gateway model catalog (`https://ai-gateway.vercel.sh/v1/models`, the same base as the calls): per token in dollars, as strings, with `input`, `output`, `input_cache_read`, and optional tiers by prompt size. Nothing is written in code. A missing or unreadable price is unknown, never zero (`ai/model-prices.server.ts`, memory cache 24 h, a failed fetch is not retried for 10 minutes and keeps yesterday's prices).
- **Where usage comes from:** the `usage` object of the Chat Completions answer. It is read for the comparison reads (`readWithModel`). The streaming main read (`streamOrder`) does not ask for usage today; adding `stream_options: { include_usage: true }` needs a live check with the gateway and with the direct xAI route first.
- **What is stored:** `order_model_reads.prompt_tokens`, `completion_tokens`, `cached_tokens`, `cost_usd` (migration 0266; NULL = unknown). The cost is computed once, when the read is saved, so later price changes do not rewrite history.
- **Report:** owner-only `intakeCostReport` (per model and per format: reads, priced reads, average tokens, average and total cost, average time, average score). There is no screen for it yet.
- **Assumptions to verify live:** `prompt_tokens` includes cached tokens; the tier is chosen by the prompt size of the request and applies to the whole request.
- **The choice (26.11, built, stage 4; build spec `docs/specs/intake-learning-build.md` §5):** per format, the cheapest and then the fastest model at or above the target (95) over at least 3 saved orders (checked again on every saved order until 10: a model that falls under the target loses the format on that save), a model that timed out left out (`ai/model-choice.ts`). Per-plant mode off / shadow / on, off by default; shadow writes the choice and its cost on `order_formats.cheap_*` and changes nothing. Until a format has such a model, `pickAndRemember` and `learnFromSaved` keep the highest score as before. Re-evaluation on stored orders once a week or on the owner's request, capped by model calls (`ai/model-reeval.server.ts`).

## 12. Stage 2: the loop is measurable (26.11, built)

Nothing in this stage changes how a mail or a file is read, or what the queue does with it.

- **Format key on the audit.** The read itself now carries its format key (`readBy.formatKey`): `readOrderEvents` writes it on the read it emits, with the key that read used for `order_formats`, or the key from the file text, or the key from the result. `auditSavedOrder` copies it to `order_field_audit.format_key` (migration 0308, additive, nullable). A read with no key (a proposal read before this, a mail body with no file) leaves NULL. Old rows are not backfilled: the key depends on the file text and on scan or text, and neither is kept on the proposal, so it cannot be derived exactly. The migration updates 0 rows.
- **Live before the migration.** Without the column the audit is written as before (no key) and the screen shows every row with no format. Saving an order never depends on it.
- **The switch of stage 1 has a control.** Owner only, in the approvals screen under the automatic triage switch, with one line saying what it records. Still off by default.
- **The accuracy screen** (manage, orders mailbox tab, under the intake summary; owner and admin; `intakeAccuracy`, one call, 10 rows per part with "more"):
  - Fields corrected most, per customer + format + field, with the latest 3 read and saved values side by side.
  - Per customer and format: orders, orders with no correction, and the share read correctly, corrected and filled by the office; opened, the same by week and by field.
  - The hand-typed orders report of stage 1 (`learningReport`), or a line saying the recording is off.
  - Worst first: most corrections (changed + filled), then the lowest share read correctly. `empty` (nobody had a value) is not counted.
- **What the data cannot say yet.** A correction is known by field, not by cause: a date changed because the reader took the wrong label looks the same as a date the customer changed by phone. Rule proposals (stage 5 in section 9) must handle that with the repeat threshold of section 4.

What was left after stage 2: rules from corrections (now section 13), the model chooser (section 5), a purge of old examples, and matching hand-entered orders that never had a proposal.

## 13. Stage B: rules from the first correction (26.11, built; replaces section 4's "N repeats" and "never without approval")

The build spec is `docs/specs/intake-learning-build.md` (CTO, 26.11). The owner asked for a mechanism that improves from the first time, so section 4 above is replaced where it says a rule needs N identical corrections and an approval. What holds instead:

- **Why one correction may act:** a rule only changes a proposal or a draft, which a person reads before it becomes an order. Nothing a rule does is final.
- **One correction is a rule on trial** for that customer and format. The next order arrives with it applied and marked "נלמד מההזמנה הקודמת", with the value that was read one press away. Saved unchanged three times, it is established and the mark becomes the quiet "לפי כלל".
- **A trial rule that the office corrects is dropped at once** and the correction is the new trial rule. An established rule is flagged on the first miss and turns itself off on the second, with one admin task.
- **Replay before a rule starts:** on the stored audit of that customer and format. A rule that would have changed a field that was right is kept as a proposal on the screen and is not applied.
- **Kinds:** constant (the reader left it empty), map (X was read, Y was saved), source (the value sits in another field), date-offset (a fixed number of working days, only from the second identical offset).
- **Closed list of fields:** order number (source only), the customer's own PO, reference, delivery date. Quantity, price, currency, customer, tax id and item code are never set by a rule. Fields the field audit does not compare yet (delivery place, payment terms, packing text) cannot have a rule until they are audited.
- **Mode per plant:** off by default; shadow creates and measures rules and changes no read; on applies. The owner changes it on the accuracy screen, where owner and admin see every rule with its state, hits and misses, and can turn it off, pin it on, edit its value or reject a proposal.
- **The reader learns too:** when the mode is on, the latest corrections of a format (two orders at most, head fields only, no quantities or prices) join the model's prompt on the next read of that format. No extra call; never for a format a template reads.
- **Measured on the accuracy screen:** a field a rule set is recorded in the audit with the rule as its reader, and each rule shows how often its value was kept and how often it was corrected.
- **Not built:** rules for a dropped file's read (only mail drafts are changed), rules on line fields, the nightly sweep (learning is at save time, so nothing waits for it), the item memory and the model chooser (stage C).

## 14. Every order is a draft; the switches are on (26.11, built)

Owner, the owner, 26.11.2026: "קליטת ההזמנות היא לטיוטות, תהליך הלמידה הוא ההבדל בין הטיוטה לבין מה שנפתח בפועל. אתה לא צריך צל, אתה צריך לשים בטיוטות כל הזמנה".

- A mail that is a new customer order opens as a draft with no confidence threshold. It stays a proposal only when a draft cannot be right, with the reason on it. The list is in `docs/specs/intake-learning-build.md` section 6.
- The learning is the difference between the draft and what the office saved from it. A deleted draft teaches nothing.
- The switches (drafts from mail, rules, item memory, model choice, recording of hand-typed orders) are on by default; shadow is a choice, not a stage. Where section 9 and section 13 say "off by default" or "the owner turns it on", this replaces them.

## 15. A delete and reopen with another customer is a correction (8.12.2026, built)

Section 14 says a deleted draft teaches nothing. An order that was opened with the wrong customer, deleted, and opened again with the right one is a deliberate correction, and it teaches the sender: `mail/customer-correction.server.ts` runs when the order is saved (after the order exists, before the proposal is closed), finds the earlier opening of the same order number (a cancelled line, or a mail proposal whose opened order is gone), and when its customer is not the new one (`rules/customer-correction.ts`, same-customer match by tax id or name) adds the exact sender address as a contact of the new customer's partner. That is the memory `resolveCustomer` reads for the next mail from that sender; there is no table of its own. Keyed by the exact address, never the domain. Not learned: our own addresses, a contact a manager placed, the same customer, a stock build, a trial plant. Customer is still outside the closed list of `intake_rules` (section 13).
