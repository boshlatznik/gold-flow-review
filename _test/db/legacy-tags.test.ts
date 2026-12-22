// מאפייני הפקע מהישנה (tbl_d_PO): כל תג לתחנה ולמאפיין שקיים בה, בלי לזרוק ובלי להמציא.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CENTER_TRAITS } from "@/lib/mes/traits";
import { mapTags, NOT_IMPORTED, parseTagString, TAG_MAP } from "@/modules/legacy/rules/tags";

test("every mapped tag lands on a station attribute that exists (or a station note)", () => {
  for (const [tag, target] of Object.entries(TAG_MAP)) {
    assert.ok(CENTER_TRAITS[target.center], `${tag}: station ${target.center}`);
    if (!target.note && !target.hidden) assert.ok(CENTER_TRAITS[target.center]!.some((f) => f.key === target.key), `${tag}: ${target.center}.${target.key}`);
  }
  // 78 התגים שבשימוש בישנה: ממופים, לקריאה בלבד, או לא מיובאים — אף אחד לא נעלם בשקט
  const used = ["ST_LCT", "PO_Type", "OrderPriority", "Remark", "Customer_Order_Number", "CU_SIZE", "CU_SPLIT_GILION", "CU_PLN", "CU_SIZ", "FO_GLL", "FO_JUM", "FO_NOTE", "FO_WID", "FO_PRM", "FO_CLR", "FO_RWK", "FO_GLU", "FO_COLOR", "GL_FOL", "GL_MGR", "GL_SYR", "GL_PLN", "GL_TYP", "GL_SUR", "JO_TYP", "JO_SIZ", "JO_TWO", "JO_NOTE", "JO_HEG", "JO_GAL", "PT_REPT", "LM_TYP", "LM_WID", "PK_OTH", "PK_CNM", "PK_SUR", "PK_HEG", "PK_NUM", "PK_PNM", "PP_GRM", "PP_SAPAK", "PP_NOTE", "PP_DIR", "PP_SZ", "PP_SIZE", "PP_BUL", "PR_DOU", "PR_SUR", "PR_CLR", "PR_HEG", "PR_PRC", "PR_DRY", "PR_LAC", "PR_NOTE", "ST_SUR", "ST_KNF", "ST_PRM", "ST_DIS", "ST_RWK", "ST_DOT", "ST_LCT_PI", "ST_HEG", "ST_NOTE", "ST_LCT_SH", "UV_TYP", "UV_HEG", "UV_GLU", "UV_URG", "WI_TYP", "PR_LAC2", "WI_WID", "WI_STC", "PO_PRE_PRS_PRODUCE", "PO_PRE_PRESS_CHILDS", "PO_PRE_PRESS", "PO_ORIGINAL_QTY", "PO_ITEMS_IN_SHEET", "PO_REL"];
  assert.equal(used.length, 78);
  const handled = new Set([...Object.keys(TAG_MAP), ...NOT_IMPORTED, "PO_Type", "OrderPriority", "PO_ITEMS_IN_SHEET", "CU_SPLIT_GILION", "PO_ORIGINAL_QTY"]);
  assert.deepEqual(used.filter((t) => !handled.has(t)), []);
});

test("values as written, defaults out, free text to the station, unknown tags reported", () => {
  const raw = ["FO_CLR⇒זהב", "FO_COLOR⇒זהב מט", "FO_RWK⇒לא", "FO_NOTE⇒ריצה ראשונה הטבעה נחושת", "LM_TYP⇒מט", "PR_LAC⇒Soft touch", "XX_NEW⇒משהו", "UV_URG⇒", ""].join("‖");
  const m = mapTags(parseTagString(raw));
  assert.deepEqual(m.traits.foil, { type: "זהב", shade: "זהב מט" });
  assert.deepEqual(m.traits.lam, { type: "מט" });
  assert.deepEqual(m.traits.print, { varnish: "Soft touch" });
  assert.equal(m.spec.foil, "זהב");
  assert.equal(m.spec.lamination, "מט");
  assert.deepEqual(m.notes, [{ centerId: "foil", text: "ריצה ראשונה הטבעה נחושת" }]);
  assert.deepEqual(m.unknown, ["XX_NEW"]);
  assert.ok(!("uv" in m.traits), "empty value not imported");
});

test("פ.גיליון (CU_SPLIT_GILION) is the cut; יח.לגיליון (PO_ITEMS_IN_SHEET) the units per sheet", () => {
  const m = mapTags({ PO_ITEMS_IN_SHEET: "6", CU_SPLIT_GILION: "1" });
  assert.deepEqual([m.perSheet, m.cut, m.unknown], [6, 1, []]);
  assert.equal(mapTags({ CU_SPLIT_GILION: "2" }).cut, 2);
  assert.equal(mapTags({ CU_SPLIT_GILION: "לא" }).cut, null);
});
