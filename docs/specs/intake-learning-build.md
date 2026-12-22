# Order intake that learns: build spec (CTO, 26.11.2026)

Owner, 26.11: "תתקדם, תקים את המערכת, עם חוקים, למידה, מערכת יעילה מבחינת זמן התגובה, חסכונית, האפקטיבית."

The design is `docs/intake-learning-loop.md` (22.11). This file is the build order on top of it: what each stage adds, the decisions the
design left open, who builds what, and the order things go live. Where the two disagree, this file wins and the design is updated in the
same PR.

## 1. What the system does when it is finished

1. A mail with a customer order arrives. A deterministic template reads it when there is one; otherwise the cheapest model that is good
   enough for that format reads it.
2. What the plant already learned is applied to the read, with no model call: approved field rules for that customer and format, and the
   customer's item memory (their code or description → our item code).
3. **Every new customer order opens as a draft** (owner, the owner, 26.11.2026: "קליטת ההזמנות היא לטיוטות, תהליך הלמידה הוא ההבדל בין
   הטיוטה לבין מה שנפתח בפועל. אתה לא צריך צל, אתה צריך לשים בטיוטות כל הזמנה"). There is no score to pass and nothing to earn. It
   stays a proposal only when a draft cannot be right, with the reason on it (section 6). A draft is not an order: nothing ever opens
   a real order, approves one, or sends anything outside without a person.
4. The office fixes what is wrong and saves. Every field is compared with what was read (exists: `order_field_audit`).
5. **It learns from the first correction** (owner 26.11: "זה צריך להיות מנגנון משתפר מהפעם הראשונה"). One correction is already a
   rule, on trial: the next order of that customer and format arrives with it applied and marked, and the office confirms it by saving
   it as it is. Three orders saved that way make it established.
6. A rule on trial that the office corrects is dropped at once, and the new correction takes its place. An established rule or memory
   entry is flagged on the first correction and turns itself off on the second.
7. One screen shows, per customer, format and week: orders read, share read with no correction, the fields corrected most, cost and
   time per order, and what each rule did.

## 2. Hard limits (they hold in every stage)

- **A person's correction is the only truth.** An order saved untouched counts as "same" for its reader and never raises a rule.
- **Quantity and price are never set by a rule or by the item memory.** They are read, or typed by a person.
- **Never silent.** A field changed by a rule or filled from memory is marked on the draft, by name ("לפי כלל 12", "מהזיכרון"), and
  recorded in the audit with its own reader id, so its accuracy is measured apart from the reader's. A value from a rule still on
  trial is marked more strongly ("נלמד מההזמנה הקודמת") and shows the value that was read, one press away.
- **Fast learning is safe because nothing it produces is final.** A rule or a memory entry only changes a proposal or a draft, which a
  person reads before it becomes an order. That is why one correction may act; it would not be allowed if drafts opened orders.
- **One plant, one customer, one format.** A rule and a memory entry belong to a plant and a customer; a rule also to a format key.
  Every query is filtered by `plant_id`.
- **Off, shadow, on: on by default** (owner 26.11.2026, the sentence quoted in section 1.3: "אתה לא צריך צל"). Every stage that
  changes what a draft holds keeps its per-plant switch on the screen (drafts from mail, rules, item memory, model choice, recording of
  hand-typed orders), and the owner can turn any of them down to shadow or off. Shadow still computes and records what it would have
  done and changes nothing, but it is no longer a step every stage must pass. Why this is safe: everything these stages produce is a
  draft, and the measure of their quality is the difference between the draft and what the office saved. Trial plants stay off.
- **No new model call on the read path.** Rules and memory are lookups. Learning runs at save time and in the nightly job, not while a
  mail waits.
- No customer mail, file or order data in git, in PR text or in chat. Tests use synthetic data.

## 3. Stage A: measure (INTAKE-A, in work)

Format key on `order_field_audit`; the owner's switch for capturing hand-typed orders; the accuracy screen per customer, format and
week. Migration **0308**. Nothing changes how a mail is read.

## 4. Stage B: rules from corrections

**Tables** (migration **0310**, additive):
- `intake_rules`: plant, customer, format key, field, kind, pattern, value, version, state (`proposed` / `on` / `shadow` / `off` /
  `rejected`), author (system or a person), evidence (how many corrections, over how many orders, first and last), hits, misses,
  timestamps. Append-only `intake_rule_events` for every change of state and every miss.

**Rule kinds, deterministic only:**
- `constant`: for this customer and format the field always ends up with one value (delivery place, agent, payment terms, packing
  text, and the like).
- `map`: the read value X always becomes Y (a unit, a delivery method, a contact name).
- `source`: the field's value is the one the reader put in another field (the order number that the reader keeps putting in the
  reference field).
- `date-offset`: the saved date is always the read date plus a fixed number of working days (`rules/rest-days`).
Fields a rule may set: a closed list in code. Quantity, price, currency, customer and item code are not on it (item code is stage C).

**Learning, from the first correction** (at save time, for the saved order's customer and format; no nightly wait):
- **One correction** creates a rule in state `trial`. Before it is created it is replayed on the stored reads of that customer and
  format: if it would break a field that was already right there, it is not created (it stays a note on the accuracy screen).
- **The next order** of that customer and format has the trial rule applied and marked. Saved unchanged = a hit. **Three hits with no
  miss make it `on`** (established): the mark becomes the quiet one.
- **A trial rule that is corrected is dropped at once**, and the correction that replaced it becomes the new trial rule. So a wrong
  guess costs one order, and the office never has to manage a list to keep the system learning.
- Which kind a single correction becomes: `map` when the read value was not empty (X → Y); `constant` when the reader left the field
  empty and the office filled it; `source` when the saved value equals what the reader put in another field; `date-offset` only from
  the second identical offset, since one date proves nothing.
- One rule per customer + format + field (+ read value, for `map`); a newer correction replaces a trial one.

**People stay in charge without being a bottleneck:** owner or admin see every rule on the accuracy screen, by customer, with its
state, hits and misses, and can turn one off, edit its value or pin it on. No approval step is needed for a rule to start helping.
(The state `proposed` is kept for rules the system would not create by itself: one that failed the replay, or a `date-offset` seen
once.)

**Applying:** one function after the read and before the proposal or draft is written. Rules of the customer are loaded in one query
and kept with `cacheByKey` (as `requireMember` does); the function is pure and takes the read and the rules.

**Self-check:** a hit is a save that kept the rule's value; a miss is a save that changed it. Trial: one miss drops it. Established:
the first miss flags it on the screen, the second turns it off and opens one admin task.

**The reader learns too, at once:** the latest corrected order of that customer and format (what was read, and what the office saved)
goes into the model's prompt as an example on the next read of that format, the way `mail_examples` already teaches the gate. At most
two examples, the newest, trimmed to the fields that were corrected; no extra model call. A format a template reads gets no example.

## 5. Stage C: the customer's item memory, hand-typed orders, and the cheapest good model

**Item memory** (migration **0309**, additive): `customer_item_memory`: plant, customer, the customer's own item code and the
normalised description (`rules/item-key`), our item code, times seen, times contradicted, last seen. Written on every saved order line
that came from a read (the truth is what the office saved). Used after the read: a line whose item the reader left empty or got wrong
before is filled from memory **from the first time the office saved it**. Same trial rules as section 4: marked strongly until it was
kept three times, replaced at once when the office corrects it. It never sets quantity or price.

**Hand-typed orders** (design stage 6): an order typed with no proposal is matched to its mail by order number and customer, or by
content (`mail/content-match`), within a time window, and then audited like any other, so the customers whose orders are always typed
teach too. Only sure matches; one row per proposal and field.

**Model choice** (design stage 4): per format, the cheapest and then fastest model whose truth score is at or above the target over
at least **3** saved orders (`ai/compare.server.ts`, today "highest score after 3 models"), and re-checked on every saved order of
that format until 10: a model that drops below the target loses the format on that save. Re-evaluation on stored reads only, weekly or
when the owner asks, capped by a number of calls. A format a template reads and that passes its checks never calls a model. The
accuracy screen gets cost and time per order.

## 6. Stage D: every order is a draft (replaces "a draft is earned", owner 26.11.2026)

Owner, the owner, 26.11.2026: "קליטת ההזמנות היא לטיוטות, תהליך הלמידה הוא ההבדל בין הטיוטה לבין מה שנפתח בפועל. אתה לא צריך צל, אתה צריך
לשים בטיוטות כל הזמנה". The fixed score of 0.85 in `rules/intake-triage.ts` is gone, and so is the plan of a format earning drafts
after clean orders. A mail that is a new customer order opens as a draft whatever its confidence; the office corrects it there, and
that correction is what the system learns from.

**It stays a proposal only when a draft cannot be right, and the reason is shown on the proposal:**
- it is not a new order (a status question, an update, a cancel or a repeat of an order that exists): the existing update path;
- the order already exists: a sure duplicate is closed as before; a mail that differs from the order that was opened is an update for
  a person, never a second draft; a draft of the same customer and order number that is already waiting is not opened twice; a weak
  duplicate suspicion stays for a person;
- no customer was identified, or the customer is a new foreign customer that does not exist yet (the manager's approval stays);
- no line with a quantity was read (there is nothing to open);
- it may not be a customer order at all: the gate said so, the reader said so, the two disagree, or the mail looks like a supplier's
  document, graphics or an approval of artwork;
- lines of the document are missing from the read (the proposal asks for an explicit confirmation, as before);
- there is no order number and the sender is not a known customer (nothing to check a duplicate against).

A low confidence, a totals gap, or a line with a quantity and no item code no longer hold a draft back: they are what the office fixes
in it. Everything that protected against a double order is kept.

**The learning loop is the draft itself.** The draft keeps the proposal's id and the read. When the office saves the order from it,
every field is compared with the read (`order_field_audit`), a corrected field becomes a rule on trial (section 4), a corrected item
code goes to the customer's memory (section 5), and the next mail of that customer and format arrives as a draft with the correction
applied and marked. A draft the office deletes teaches nothing.

**Defaults** (migration 0313): the five switches are on for a new plant; existing plants move from off to on; one left on shadow
stays; trial plants stay off.

## 7. Time and cost targets

- Rules and memory add no model call and under 20 ms to a read (one cached query per customer).
- The accuracy screen is one server call, limited, with "עוד".
- Learning at save time is one transaction-free pass after the order is saved; it never fails or slows the save (as `auditSavedOrder`).
- The nightly sweep reads the audit grouped in SQL; no per-row loops, no model.
- Target after a month of data: the model cost per order read goes down for every converged format, and the screen shows it.

## 8. Who builds, in what order, and how it goes live

| Stage | Session | Migration | Depends on |
|---|---|---|---|
| A measure | INTAKE-A | 0308 | — |
| C item memory, hand-typed match, model choice | INTAKE-C | 0309 | — (reads the format key when the column is there) |
| B rules, learning from the first correction | INTAKE-A, after A | 0310 | A |
| D every order is a draft, modes on by default | INTAKE-D | 0313 | A, B, C (all in main) |

- Each PR works before its migration ran and after it (a missing table or column must not break reading a mail or saving an order).
- A PR with a migration is never merged by its session. The CTO brings the migrations to the owner together, runs **Migrate database** with
  `apply=false`, reads the list, and only on the owner's yes with `apply=true`; the code is merged after.
- Going live (owner 26.11.2026: no shadow as a required step): the migration turns the switches on, and the accuracy screen shows
  what the drafts cost the office from the first day. The owner can turn any switch down to shadow or off on the screen.
- The CTO reviews every PR before it counts as done: the limits in section 2, tenant isolation, the save path untouched, cost.
