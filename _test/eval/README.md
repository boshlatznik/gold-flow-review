# Intake evaluation (`npm run eval:intake`)

Measures the mail order intake on a fixed list of real mails, with the same code the site runs:
the class of each mail (`routeMail` → `catalogMail`) and, for orders, the fields that were read
(`mailOrders`: file choice, templates, reader, AI). Run it before merging any change to the intake
and compare with the previous numbers.

## What goes where

| What | Where | In git? |
|---|---|---|
| The runner | `_test/eval/` | yes |
| Invented examples for the self-test | `_test/eval/synthetic/` | yes (no real data) |
| The seed list of logged failures, expected values only | `_test/eval/manifest.seed.json` | yes |
| **The real mails and PDFs** | a private directory, `INTAKE_EVAL_DIR` | **never** |

The runner refuses a mail directory inside the repository unless git ignores it.

## The private directory

```
<INTAKE_EVAL_DIR>/
  manifest.json            optional; if present it is the list (otherwise the seed list is used)
  partners.json            optional; customers and suppliers of the run, so senders resolve as on the site
  <id>.eml                 a mail saved from Gmail ("Download message") or Outlook
  <id>/mail.json           or: a folder per mail, { "from", "fromName", "subject", "body", "refs": [] }
  <id>/<attachments>       every other file in the folder is an attachment of that mail
```

`<id>` is the `id` of the case in the manifest. A case whose mail is not there is reported as
"no fixture yet" and not measured.

`partners.json`: `[{ "name": "...", "role": "customer" | "supplier", "taxId": "...", "email": "..." }]`.

## The manifest

```json
{
  "version": 1,
  "cases": [
    {
      "id": "doron-5067",
      "customer": "Doron Tools Ltd",
      "note": "why this case is here",
      "expected": {
        "class": "customer_order",
        "orderNo": "5067",
        "taxId": "519000111",
        "lines": [{ "itemCode": "1776", "qty": 1000, "unitPrice": 3.2, "due": "2026-11-30" }]
      }
    }
  ]
}
```

- `class` is a mail-catalog category: `customer_order`, `order_update`, `supplier_po`,
  `supplier_confirmation`, `graphics`, `die`, `invoice`, `delivery_note`, `quote`, `customer_quote`,
  `open_orders_report`, `system`, `other`.
- A field that is `null` or absent is not measured. `lines: null` means the lines are unknown.
- `"fixture": "missing"` marks a case whose mail has not been supplied yet.

## Exporting the mails (once, on the plant machine)

1. Create the private directory outside the repository (recommended: on the plant machine, next
   to `_test/fixtures/orders/`), and set `INTAKE_EVAL_DIR` to it.
2. For each audited mail (the ~150 order mails, 50+ non-orders covering every category, and every
   logged failure): in Gmail open the mail → ⋮ → "Download message", and save it as `<id>.eml`.
   A mail that exists only as files: make a folder `<id>/` with `mail.json` and the attachments.
3. Add a case per mail to `manifest.json` in that directory with what a person verified:
   the class, and for orders the order number, company ID and lines.
4. Add the customers and suppliers involved to `partners.json`.

## Exporting the not-order rejections (read only)

The manual "not an order" rejections are already in the database (`mail_proposals` rejected by a
person, with the reason; `mail_messages` for subject, sender and file names; `mail_catalog` for the
category). The audit counted 243 manual rejections: 192 duplicates and 51 not-orders. To turn the
51 into evaluation cases:

```bash
DATABASE_URL=<a READ-ONLY connection> INTAKE_EVAL_DIR=/path/to/private npm run export:eval-rejections -- --since 2026-10-01
```

- Use a database role that can only `select` (recommended). The script also opens `BEGIN READ ONLY`
  and refuses any statement that is not a single `select`. `DATABASE_URL` is never printed or
  written, not even in an error.
- It writes into `INTAKE_EVAL_DIR` (outside the repository, or ignored by git, otherwise it stops):
  `rejections.json` (subject, sender, file names, reason, suggested category; the input of the mail
  rules test: `MAIL_RULES_FIXTURES=$INTAKE_EVAL_DIR/rejections.json`), `manifest.rejections.json`
  (one case per rejection, expected class by category, `"fixture": "subject-only"`), and a folder per
  mail with `mail.json` and empty files named like the real attachments. Mail bodies and attachment
  contents are never read. Merge the cases into your `manifest.json`.
- Duplicates (reason contains "כפילות", or the proposal was "already opened") are only counted. So
  are mails a manager marked "this is an order", and proposals of other kinds. Closings by the system
  itself are not manual rejections and are left out.
- On screen: a table of counts per category and per reason prefix, to compare with the audit
  (16 graphics / prepress, 10 our own POs or supplier documents, 7 delivery notes / invoices / PKL,
  7 open-order reports / status mails, 4 quotes, 3 internal mails, 1 cancelled order, 3 other).
- Flags: `--since YYYY-MM-DD`, `--limit N`, `--plant <id>`.

## Running

```bash
npm run eval:intake
```

runs the invented examples (no `INTAKE_EVAL_DIR`), AI off.

```bash
INTAKE_EVAL_DIR=/path/to/private npm run eval:intake -- --verbose
```

the real set, AI off: only the fixed rules and readers are measured; a mail that needed the model
is listed as "needed AI" and counts as not classified.

```bash
KEEP_XAI=1 INTAKE_EVAL_DIR=/path/to/private npm run eval:intake -- --ai on
```

the real set with the configured model (costs money per mail). The key comes from the environment
and is never printed or written.

As a gate before a merge:

```bash
INTAKE_EVAL_DIR=/path/to/private npm run eval:intake -- --min-class 0.95 --min-fields 0.9 --max-missing 0
```

exits with code 1 when a number is below its threshold (2 on a usage error).

Other flags: `--manifest <file>`, `--dir <directory>`, `--only id,id`, `--out <file>`.

## Output

A table on screen: classification accuracy, precision and recall per class, accuracy per field
(`orderNo`, `taxId`, `lineCount`, `itemCode`, `qty`, `unitPrice`, `due`), a row per customer, the
mails with a wrong class, and the cases with no fixture. The full result is written as JSON to
`_test/.out/intake-eval.json` (ignored by git): ids, classes, the fields that were read and the
numbers — not the mail bodies. Keep the JSON of the last accepted run to compare against.

## Limits

- Runs on an empty plant: "update to an existing order", duplicates and thread state depend on what
  is already in the system and are not measured here.
- For a mail with several order files, the first order read is compared.
- With AI off, registry lookups and the Bank of Israel are also off (no network at all).
