# Mail: one intake, one rules engine, modules that subscribe

Owner, 18.11.2026: every email is taken in once; one rules engine says what it is and extracts the base data once; each
part of the system (order intake, purchasing, prepress, accounting, logistics) receives only its own kinds of mail,
already analysed, and never re-reads the raw mail. Fixed rules first, AI only for what no rule knows, and a person's
correction feeds back.

## What exists and how it maps

| Idea | Where it lives |
|---|---|
| One store, each mail once | `mail_messages`: one row per Message-ID per plant. The same mail forwarded from several boxes is caught by `contentKey` (`mail/same-mail.ts`). The 365 boxes (tom@, office@, gil@…) forward to the Gmail box; the Microsoft 365 pull was removed (`/api/graph` answers 410), so the Gmail pull (`mail/gmail.server.ts`) is the single way in. |
| One rules engine | `mail/catalog/engine.server.ts` `catalogMail`: an ordered list of fixed rules (`RULES`); the first that matches decides. It never asks the AI: what the AI already answered while routing is one more input, used only when no fixed rule matched. The checks themselves are the existing functions (`route.server.ts`, `pre-rules.ts`, `po-read.ts`), so intake and the catalog cannot disagree about the same mail. |
| The catalog | `mail_catalog` (migration 0255): one row per Message-ID with the category, the rule that decided, the reason, the partner, and `facts`. A person's correction is kept beside the engine's decision (`corrected`) and wins. |
| Base extraction, once | `facts`: the real sender (of a mail forwarded from our own box), company IDs in the documents, document numbers, the files and their kind (pdf / image / graphic / signature), and after the order files are read, one summary per file (`orders`: customer, company ID, order number, lines, date). |
| Modules subscribe | `mail/catalog/categories.ts` `CONSUMER_DEF` says who gets which category. `onMail(consumer, handler)` registers; `publish` delivers the catalog row. A module sold separately (purchasing) gets mail only while it is on for the plant. A handler that fails stops neither the others nor intake. |

## Categories and who receives them

| Category | Receives it |
|---|---|
| `customer_order`, `order_update`, `open_orders_report` | order intake |
| `supplier_po` (our PO to a supplier), `supplier_confirmation`, `quote` (a supplier's quote / price list) | purchasing (module) |
| `customer_quote` (a quote we sent, or a customer's request for one) | quotes |
| `graphics`, `die` | prepress |
| `invoice` | accounting |
| `delivery_note` (delivery note / PKL) | logistics |
| `system`, `other` | nobody |

## Stages

1. **Shadow (this change).** Intake decides and opens proposals exactly as before; the catalog is written beside it for
   every mail that reaches routing, and nothing reads it yet. A failure in the catalog never stops a mail. The point:
   compare on real mail what the engine says with what happened, before anything depends on it
   (`listMailCatalog`: rows and counts per category). Known cost of this stage: the PDF text is extracted a second
   time for the catalog; it goes away in stage 2, when routing itself runs from the engine.
2. **Order intake reads the catalog.** The routing rules move into `RULES`, the gate's AI question is asked from the
   engine (once), and the approvals queue is fed by the `order_intake` subscription.
3. **The other parts subscribe.** Prepress: the die-supplier flow (`die-mail.server.ts`) and graphics. Purchasing:
   supplier confirmations against its purchase orders. Accounting and logistics: invoices, delivery notes.
4. **Other ways in.** A WhatsApp photo of a supplier order or an uploaded file enters through the same
   `catalogIncoming`, with its own source.
5. **Feedback.** A correction or a rejection becomes a rule: today they already teach the gate (`mail_examples`) and
   the partner list (customer / supplier); the catalog adds the corrected category per mail.

## Subscribers so far

- **Prepress — graphics approvals** (`mail/catalog/prepress-tasks.server.ts`, 18.11): a customer's approval ("מאושרת להדפסה",
  GRAPHIC APPROVAL) opens one task for prepress per mail, with who approved and the job when it was found by the thread or
  the die. It is the first part of the system that receives mail from the catalog; the mail itself never enters the order queue.

- **Quotes — customer requests** (`mail/catalog/quote-tasks.server.ts`, 18.11): a customer's request for a quote opens one task for
  sales per mail. A quote our own staff sent is recorded in the catalog (`facts.outgoing`) with no task.

## One item per conversation

A later reply in a thread does not open an item of its own and is not dropped as "a reply": it changes the state of the
item that thread already has (`mail/thread-state.server.ts`, 18.11, Custc PO262710). A cancellation rejects the waiting
item with "לא רלוונטי – בוטלה (…)"; a request to cancel, to hold or to change blocks it with a note; an order that was
already opened gets one `update` item for the manager. A Hashavshevet order document that is still open after a
cancellation becomes an owner task; nothing is closed automatically. Known limit: only mail that reaches the Gmail box
is seen, so a reply that stayed in another mailbox and was not forwarded is not scanned.

## Adding things

- A rule: one entry in `RULES`, in its place in the order, with a case in `_test/db/intake/mail-catalog.test.ts`.
- A category: `MAIL_CATEGORIES` + its label, and a consumer in `CONSUMER_DEF` if someone should receive it.
- A consumer: `CONSUMER_DEF`, and `onMail` where the part starts. It gets the row and the facts; if it needs the file
  itself it reads `mail_files` by the message, it does not parse the mail again.
