// the owner 13.12 (code review): the purchase orders in _test/fixtures are synthetic. They keep the real layout and the real (broken) text
// layer the readers are tested on, but every name, phone, e-mail and address of a person is made up. A real customer document put back
// here fails this test: it was not written by the fixture generator.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";

for (const file of ["_test/fixtures/PO_153545.pdf", "_test/fixtures/po-660080.pdf"]) {
  test(`${file} is a synthetic fixture, not a customer document`, async () => {
    const pdf = await PDFDocument.load(fs.readFileSync(file), { updateMetadata: false });
    assert.equal(pdf.getProducer(), "GOLD FLOW test fixture");
    assert.match(pdf.getTitle() ?? "", /synthetic test fixture/);
  });
}
