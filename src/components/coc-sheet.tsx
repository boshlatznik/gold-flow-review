/**
 * דף ה־C.O.C (תעודת התאמה) — A4 אחד, בפורמט המפושט שהבעלים אישר (26.10.2026, "הפורמט שבנית עם החתימה מצוין";
 * netiv-test/תעודת-התאמה-COC-DOT167203-מפושט-חתום-2026-10-26.html): המוצר · חומר הגלם (כללי + שורת FSC) ·
 * אריזה ומשלוח עם המשקל הכולל · הצהרה · חתימה.
 * מצייר רק מה שיש: שדה בלי ערך לא מופיע, סעיף בלי נתונים לא מופיע והמספור נסגר (rules/coc.ts).
 * החתימה מובנית: שם, תפקיד ושעה של מי שהנפיק, ותמונת החתימה + חותמת המפעל באותה משבצת — בלי קווים ריקים.
 */
import { Fragment, type ReactNode } from "react";
import { LetterMark } from "@/components/delivery-docs";
import { usePlantProfile } from "@/lib/mes/plant-profile-context";
import { docLine, phonesHe, webLine } from "@/lib/mes/rules/plant-profile";
import { fmtDate, fmtTime } from "@/lib/mes/rules/dates";
import {
  cocDeclaration,
  cocIds,
  cocNum,
  cocSections,
  crossSectionCaption,
  digitalApproval,
  fscLine,
  LAYER_LABEL,
  packRows,
  packText,
  productRows,
  type CocData,
  type CocLayer,
} from "@/lib/mes/rules/coc";

const COC_CSS = `
.coc-sheet{--ink:#1d2a44;--text:#1f2328;--gold:#c9a227;--gold-ink:#8a6716;--soft:#f6f4ee;--soft2:#fbfaf6;--line:#d9d3c2;--muted:#6b7280;
  position:relative;width:210mm;height:297mm;margin:0 auto;background:#fff;padding:8mm 13mm 0;overflow:hidden;box-shadow:0 2px 10px #0002;display:flex;flex-direction:column;
  font-family:Heebo,Arial,sans-serif;color:var(--text);-webkit-print-color-adjust:exact;print-color-adjust:exact;box-sizing:border-box;line-height:1.3}
.coc-sheet *{box-sizing:border-box}
.coc-sheet>*{flex-shrink:0}
.coc-sheet bdi,.coc-sheet .ltr{direction:ltr;unicode-bidi:isolate}
.coc-sheet .head{display:flex;justify-content:space-between;align-items:flex-end;gap:8mm;border-bottom:.7mm solid var(--gold);padding-bottom:2.4mm}
.coc-sheet .head img{height:11mm;width:auto}
.coc-sheet .head .co{font-size:14pt;font-weight:800;color:var(--ink);line-height:1.15}
.coc-sheet .head .addr{font-size:7.5pt;color:var(--muted);margin-top:.8mm}
.coc-sheet .title{display:flex;justify-content:space-between;align-items:center;gap:6mm;margin-top:3.2mm}
.coc-sheet .title h1{margin:0;font-size:17pt;line-height:1.05;color:var(--ink);font-weight:800}
.coc-sheet .title .sub{margin-top:1.4mm;font-size:9.5pt;color:var(--muted);letter-spacing:.2px}
.coc-sheet .meta{display:flex;align-items:stretch;gap:2.5mm}
.coc-sheet .tag{display:grid;place-items:center;border:.55mm solid var(--ink);border-radius:1.6mm;padding:0 3.5mm;font-size:12pt;font-weight:800;color:var(--ink);letter-spacing:.5px}
.coc-sheet .metabox{display:grid;grid-template-columns:auto auto;gap:.2mm 3mm;font-size:7.6pt;background:var(--soft);border-radius:1.6mm;padding:1.2mm 3mm;margin:0;align-content:center}
.coc-sheet .metabox dt{color:var(--muted)}.coc-sheet .metabox dd{margin:0;font-weight:700}
.coc-sheet .ids{margin-top:5mm;display:grid;grid-template-columns:1.35fr 1fr 1.15fr;border:.3mm solid var(--line);border-radius:2mm;overflow:hidden}
.coc-sheet .ids>div{padding:1.6mm 3.5mm 1.8mm;border-inline-start:.3mm solid var(--line);border-top:.3mm solid var(--line);min-width:0}
.coc-sheet .ids>div:nth-child(3n+1){border-inline-start:0}
.coc-sheet .ids>div:nth-child(-n+3){border-top:0}
.coc-sheet .ids .k{font-size:7.6pt;font-weight:700;color:var(--gold-ink);letter-spacing:.3px}
.coc-sheet .ids .v{font-size:11pt;font-weight:700;color:var(--ink);margin-top:.3mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.coc-sheet .ids .v small{font-weight:400;color:var(--muted);font-size:7.5pt}
.coc-sheet h2{display:flex;align-items:baseline;gap:2mm;margin:7mm 0 3mm;font-size:11.5pt;font-weight:800;color:var(--ink)}
.coc-sheet h2 .n{display:inline-grid;place-items:center;width:5.4mm;height:5.4mm;border-radius:50%;background:var(--ink);color:#fff;font-size:8pt;font-weight:700;transform:translateY(-.3mm)}
.coc-sheet h2 .en{font-weight:400;color:var(--muted);font-size:8.5pt}
.coc-sheet .product{display:grid;grid-template-columns:80mm 1fr;gap:7mm;align-items:center}
.coc-sheet .product.only{grid-template-columns:1fr}
.coc-sheet .iso{background:var(--soft);border-radius:2mm;padding:4mm 5mm}
.coc-sheet .iso svg{width:100%;height:auto;display:block}
.coc-sheet .kv{display:grid;grid-template-columns:27mm 1fr;gap:2.4mm 3mm;font-size:10.5pt;line-height:1.25;margin:0}
.coc-sheet .kv dt{color:var(--muted)}.coc-sheet .kv dd{margin:0}
.coc-sheet .kv dd b{color:var(--ink)}
.coc-sheet .kv .mut{color:var(--muted);font-size:8.6pt}
.coc-sheet .big{font-size:12.5pt;font-weight:800;color:var(--ink)}
.coc-sheet .layers{display:grid;grid-template-columns:34mm 1fr;gap:4mm;align-items:stretch}
.coc-sheet .xsec{border:.3mm solid var(--line);border-radius:2mm;padding:1.5mm 2mm;display:flex;flex-direction:column;justify-content:center}
.coc-sheet .xsec svg{width:100%;height:auto;display:block}
.coc-sheet .xsec p{margin:.6mm 0 0;font-size:6.5pt;color:var(--muted);text-align:center}
.coc-sheet table{width:100%;border-collapse:collapse}
.coc-sheet .mat th{background:var(--ink);color:#fff;font-size:8.4pt;font-weight:700;text-align:start;padding:1.6mm 3mm}
.coc-sheet .mat td{font-size:10pt;line-height:1.3;padding:2.4mm 3mm;border-bottom:.25mm solid var(--line);vertical-align:top}
.coc-sheet .mat td:first-child{white-space:nowrap}
.coc-sheet .mat tr:nth-child(odd) td{background:var(--soft2)}
.coc-sheet .mat td b{color:var(--ink)}
.coc-sheet .sw{display:inline-block;width:2.4mm;height:2.4mm;border-radius:.5mm;vertical-align:-.3mm;margin-inline-end:1mm;border:.2mm solid #0003}
.coc-sheet .fscline{font-size:8.6pt;color:var(--muted);margin:2.4mm 0 0;line-height:1.45}
.coc-sheet .pack{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2.5mm}
.coc-sheet .pack>div{background:var(--soft2);border:.25mm solid var(--line);border-radius:1.8mm;padding:2.4mm 3mm;min-width:0}
.coc-sheet .pack .k{font-size:7.8pt;color:var(--muted);font-weight:700}
.coc-sheet .pack .v{font-size:13pt;font-weight:800;color:var(--ink);margin-top:1mm;white-space:nowrap}
.coc-sheet .pack .v small{font-size:8pt;font-weight:400;color:var(--muted)}
.coc-sheet .pack .total{background:#fbf3d5;border:.5mm solid var(--gold);grid-column:span 1}
.coc-sheet .pack .total .k{color:var(--gold-ink)}
.coc-sheet .pack .total .v{font-size:18pt}
.coc-sheet .calc{font-size:7.4pt;color:var(--muted);margin-top:.8mm}
.coc-sheet .packdesc{margin:3mm 0 0;font-size:10pt;line-height:1.5}
.coc-sheet .decl{margin-top:7mm;border-inline-start:1.4mm solid var(--gold);background:#fbf3d5;border-radius:1.5mm;padding:2.6mm 4mm;font-size:9.6pt;line-height:1.4;color:var(--ink)}
.coc-sheet .sign{margin-top:16mm;display:grid;grid-template-columns:1.2fr 1fr 1fr 1.3fr;gap:6mm;font-size:9pt}
.coc-sheet .sign .k{font-size:7.8pt;font-weight:700;color:var(--gold-ink);margin-bottom:6mm}
.coc-sheet .sign .line{position:relative;border-bottom:.25mm solid #1f2328;min-height:5mm;font-weight:700;color:var(--ink)}
.coc-sheet .sign .stamp{position:absolute;bottom:0;left:2mm;height:26mm;width:auto;max-width:100%}
.coc-sheet .sign .stamp+.stamp{left:auto;right:0;height:20mm;opacity:.95}
.coc-sheet .sign .digital{font-size:7.6pt;font-weight:400;color:var(--ink)}
.coc-sheet .foot{margin-top:auto;border-top:.3mm solid var(--line);padding:1.6mm 0 6mm;font-size:6.8pt;color:var(--muted)}
.coc-sheet .foot .row{display:flex;justify-content:space-between;gap:4mm}
.coc-sheet .foot p{margin:.8mm 0 0;text-align:center;font-size:6.2pt}
@media print{.coc-sheet{margin:0;box-shadow:none}}
`;

const ARROW = "#1d2a44";

/**
 * מספרים בתוך טקסט עברי — משמאל לימין: "גיליון 1015 × 715", "≈270", "205±6". בלי בידוד, בשורה עברית
 * "1015 × 715" מתהפך ל־715 × 1015 ו־"≥100" נראה "100≤"
 */
// רצף בלי עברית ובלי סוגריים (הסוגריים נשארים בחוץ, כדי שיתהפכו נכון בשורה עברית): "4,000 · M00001/26", "1015 × 715 · 0.1963"
const LTR_RUN = /[^֐-׿()[\]]+/g;
function nums(text: string): ReactNode {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(LTR_RUN)) {
    // רק החלק שיש בו ספרה / אות לטינית, בלי רווחים ומפרידים בקצוות
    const core = /[0-9A-Za-z≈≥≤][\s\S]*[0-9A-Za-z²%µ]|[0-9A-Za-z]/.exec(m[0]);
    if (!core) continue;
    const i = (m.index ?? 0) + core.index;
    if (i > at) parts.push(text.slice(at, i));
    // כל חלק בין " · " בבידוד משלו — "0.1963" נשאר ליד "ק״ג" ולא עובר לצד של "גיליון"
    core[0].split(/(\s·\s)/).forEach((piece, n) =>
      parts.push(
        n % 2 ? (
          piece
        ) : (
          <bdi key={`${i}-${n}`} dir="ltr" className="ltr">
            {piece}
          </bdi>
        ),
      ),
    );
    at = i + core[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts.length === 1 ? parts[0] : <>{parts}</>;
}

/** טקסט עם מספר המבלט בתוכו — המספר בכיוון שמאל לימין */
function withLtr(text: string, part: string): ReactNode {
  if (!part || !text.includes(part)) return text;
  const at = text.indexOf(part);
  return (
    <>
      {text.slice(0, at)}
      <bdi dir="ltr" className="ltr">{part}</bdi>
      {text.slice(at + part.length)}
    </>
  );
}

/** היחידה סגורה: חזית L × H, עומק W באלכסון. בלי שלוש מידות — לא מצויר */
function IsoBox({ l, w, h }: { l: number; w: number; h: number }) {
  if (!(l > 0 && w > 0 && h > 0)) return null;
  const kx = 0.78;
  const ky = 0.45;
  const s = Math.min(170 / (l + w * kx), 44 / (h + w * ky));
  const [L, W, H] = [l * s, w * s, h * s];
  const x0 = (200 - (L + W * kx)) / 2;
  const yTop = 12 + W * ky;
  const yBot = yTop + H;
  const dx = W * kx;
  const dy = W * ky;
  return (
    <svg viewBox={`0 0 200 ${yBot + 14}`} xmlns="http://www.w3.org/2000/svg" aria-label="היחידה סגורה">
      <defs>
        <marker id="coc-b" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
          <path d="M0 1 9 5 0 9z" fill={ARROW} />
        </marker>
      </defs>
      <g stroke={ARROW} strokeWidth={0.8} strokeLinejoin="round">
        <path d={`M${x0} ${yTop} H${x0 + L} L${x0 + L + dx} ${yTop - dy} H${x0 + dx} Z`} fill="#ffffff" />
        <path d={`M${x0 + L} ${yTop} L${x0 + L + dx} ${yTop - dy} V${yBot - dy} L${x0 + L} ${yBot} Z`} fill="#e9e1cf" />
        <path d={`M${x0} ${yTop} H${x0 + L} V${yBot} H${x0} Z`} fill="#f6f4ee" />
      </g>
      <g fontFamily="Heebo,Arial" fontSize={8.6} fontWeight={700} fill={ARROW} textAnchor="middle">
        <path d={`M${x0} ${yBot + 5} H${x0 + L}`} stroke={ARROW} strokeWidth={0.5} markerStart="url(#coc-b)" markerEnd="url(#coc-b)" />
        <text x={x0 + L / 2} y={yBot + 13}>
          {cocNum(l)}
        </text>
        <text x={x0 + L + dx + 2} y={(yTop + yBot) / 2 - dy / 2 + 3} textAnchor="start">
          {cocNum(h)}
        </text>
        <text x={x0 + L / 2 + dx / 2 + 8} y={yTop - dy - 2}>
          {cocNum(w)}
        </text>
      </g>
    </svg>
  );
}

/** חתך החומר: רק השכבות שיש (קרטון מודפס; דבק, גל וליינר כשיש גלי מוצמד) */
function CrossSection({ layers }: { layers: CocLayer[] }) {
  const liner = layers.find((l) => l.kind === "liner");
  const fluted = liner ? /גל\s*[EB]/i.test(`${liner.material} ${liner.detail}`) : false;
  const h = liner ? 46 : 22;
  return (
    <svg viewBox={`0 -1 120 ${h}`} xmlns="http://www.w3.org/2000/svg" aria-label="חתך החומר">
      <rect x="2" y="6" width="116" height="2.2" fill="#c9a227" />
      <rect x="2" y="8.2" width="116" height="7" fill="#fbfaf6" stroke="#9aa3b2" strokeWidth="0.5" />
      {liner ? (
        <>
          <rect x="2" y="15.2" width="116" height="1.6" fill="#e8ecf3" />
          {fluted ? (
            <path d={`M2 23 q3 -12 6 0${" t6 0".repeat(18)}`} fill="none" stroke="#a7783f" strokeWidth="1.4" />
          ) : (
            <rect x="2" y="17" width="116" height="11" fill="#d8c09a" />
          )}
          <rect x="2" y="29" width="116" height="3.4" fill={/לבן/.test(liner.material) ? "#f3f1ea" : "#b98b54"} stroke={/לבן/.test(liner.material) ? "#9aa3b2" : "none"} strokeWidth="0.4" />
        </>
      ) : null}
      <g fontFamily="Heebo,Arial" fontSize="7.5" fill="#1d2a44" textAnchor="middle">
        <text x="60" y="4.2">
          צד מודפס
        </text>
        {liner ? (
          <text x="60" y="42">
            {/לבן/.test(liner.material) ? "צד פנימי (לבן)" : "צד פנימי (חום)"}
          </text>
        ) : (
          <text x="60" y="20.5">
            צד פנימי
          </text>
        )}
      </g>
    </svg>
  );
}

function SectionTitle({ n, title, en }: { n: number; title: string; en: string }) {
  return (
    <h2>
      <span className="n">{n}</span>
      {title} <span className="en">{en}</span>
    </h2>
  );
}

/** דף C.O.C אחד. data — מה שהשרת בנה (טיוטה) או מה שנשמר בהנפקה */
export function CocSheet({ data }: { data: CocData }) {
  const plant = usePlantProfile();
  const sections = cocSections(data);
  const section = (key: string) => sections.find((s) => s.key === key);
  const ids = cocIds(data);
  const rows = productRows(data);
  const pack = packRows(data);
  const packLine = packText(data);
  const fsc = fscLine(data);
  const p = data.product;
  const reference = data.die.no || data.itemCode;
  const signer = data.signer;
  const productSec = section("product");
  const materialSec = section("material");
  const packSec = section("pack");
  const images = [data.signature, data.stamp].filter(Boolean);
  const when = signer ? (signer.at ? `${fmtDate(signer.at)} ${fmtTime(signer.at)}` : fmtDate(data.date)) : "";
  return (
    <article className="coc-sheet" dir="rtl" lang="he">
      <style>{COC_CSS}</style>
      <header className="head" dir="ltr">
        <LetterMark />
        <div dir="rtl" style={{ textAlign: "right" }}>
          <div className="co">{docLine(plant, "delivery.name")}</div>
          <div className="addr">
            {plant.addressHe && plant.nameEn ? `${plant.addressHe} · ` : plant.addressHe}
            {plant.nameEn ? <span className="ltr">{plant.nameEn}</span> : null}
          </div>
        </div>
      </header>

      <div className="title">
        <div>
          <h1>תעודת התאמה</h1>
          <div className="sub">Certificate of Conformance</div>
        </div>
        <div className="meta">
          <dl className="metabox">
            {data.date ? (
              <>
                <dt>תאריך</dt>
                <dd>{fmtDate(data.date)}</dd>
              </>
            ) : null}
            <dt>מהדורה</dt>
            <dd>{data.edition}</dd>
            {reference ? (
              <>
                <dt>אסמכתא</dt>
                <dd>
                  <bdi dir="ltr" className="ltr">{reference}</bdi>
                </dd>
              </>
            ) : null}
          </dl>
          <div className="tag">C.O.C</div>
        </div>
      </div>

      {ids.length ? (
        <section className="ids" aria-label="זיהוי">
          {ids.map((row) => (
            <div key={row.label}>
              <div className="k">{row.label}</div>
              <div className="v">
                {/^[\x20-\x7e]+$/.test(row.value) ? <bdi dir="ltr" className="ltr">{row.value}</bdi> : nums(row.value)}
                {row.note ? <small> · {nums(row.note)}</small> : null}
              </div>
            </div>
          ))}
        </section>
      ) : null}

      {productSec ? (
        <>
          <SectionTitle {...productSec} />
          <div className={`product${p.l > 0 && p.w > 0 && p.h > 0 ? "" : " only"}`}>
            {p.l > 0 && p.w > 0 && p.h > 0 ? (
              <div className="iso">
                <IsoBox l={p.l} w={p.w} h={p.h} />
              </div>
            ) : null}
            <dl className="kv">
              {rows.map((row) => (
                <Fragment key={row.label}>
                  <dt>{row.label}</dt>
                  <dd>
                    {row.label === "מידות" ? (
                      <>
                        <span className="big">
                          <bdi dir="ltr" className="ltr">{row.value}</bdi>
                        </span>{" "}
                        מ״מ
                        {row.note ? (
                          <>
                            <br />
                            <span className="mut">{row.note}</span>
                          </>
                        ) : null}
                      </>
                    ) : row.label === "משקל יחידה" ? (
                      <>
                        <span className="big">{nums(row.value)}</span> {row.note}
                      </>
                    ) : row.label === "סוג" ? (
                      <>
                        <b>{nums(row.value)}</b>
                        {row.note ? <> — {nums(row.note)}</> : null}
                      </>
                    ) : (
                      nums(row.value)
                    )}
                  </dd>
                </Fragment>
              ))}
            </dl>
          </div>
        </>
      ) : null}

      {materialSec ? (
        <>
          <SectionTitle {...materialSec} />
          <div className="layers">
            <div className="xsec">
              <CrossSection layers={data.layers} />
              <p>{crossSectionCaption(data.layers)}</p>
            </div>
            <table className="mat">
              <thead>
                <tr>
                  <th style={{ width: "20%" }}>שכבה</th>
                  <th>חומר</th>
                  {data.layers.some((l) => l.maker) ? <th style={{ width: "27%" }}>יצרן / ספק</th> : null}
                </tr>
              </thead>
              <tbody>
                {data.layers.map((layer) => (
                  <tr key={layer.kind}>
                    <td>
                      <span className="sw" style={{ background: layer.kind === "printed" ? "#fbfaf6" : /לבן/.test(layer.material) ? "#f3f1ea" : "#b98b54" }} />
                      <b>{LAYER_LABEL[layer.kind]}</b>
                    </td>
                    <td>
                      {layer.material ? <b>{nums(layer.material)}</b> : null}
                      {layer.material && layer.detail ? " " : null}
                      {nums(layer.detail)}
                    </td>
                    {data.layers.some((l) => l.maker) ? (
                      <td>
                        {nums(layer.maker)}
                        {layer.maker && layer.makerNote ? " · " : null}
                        {nums(layer.makerNote)}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {fsc ? <p className="fscline">{nums(fsc)}</p> : null}
        </>
      ) : null}

      {packSec ? (
        <>
          <SectionTitle {...packSec} />
          <div className="pack">
            {pack.map((row) => (
              <div key={row.label} className={row.label.startsWith("משקל כולל") ? "total" : undefined}>
                <div className="k">{row.label}</div>
                <div className="v">
                  <bdi dir="ltr" className="ltr">{row.value}</bdi>
                  {row.label.startsWith("משקל כולל") ? <small> ק״ג</small> : null}
                </div>
                {row.note ? <div className="calc">{nums(row.note)}</div> : null}
              </div>
            ))}
          </div>
          {packLine ? <p className="packdesc">{nums(packLine)}</p> : null}
        </>
      ) : null}

      <div className="decl">{withLtr(cocDeclaration(data, sections), data.die.no)}</div>

      {signer ? (
        <div className="sign" aria-label="חתימה">
          <div>
            <div className="k">אישור איכות · שם</div>
            <div className="line">{signer.name}</div>
          </div>
          <div>
            <div className="k">תפקיד</div>
            <div className="line">{signer.role || "אישור איכות"}</div>
          </div>
          <div>
            <div className="k">תאריך</div>
            <div className="line">
              <bdi dir="ltr" className="ltr">{when}</bdi>
            </div>
          </div>
          <div>
            <div className="k">חתימה וחותמת</div>
            <div className="line">
              {images.length ? (
                images.map((src, i) => <img key={i} className="stamp" src={src} alt={i === 0 && data.signature ? `חתימה · ${signer.name}` : "חותמת המפעל"} />)
              ) : (
                <span className="digital">{digitalApproval(signer.at ? signer : { ...signer, at: data.date })}</span>
              )}
            </div>
          </div>
        </div>
      ) : null}

      <footer className="foot">
        <div className="row">
          <span>{phonesHe(plant)}</span>
          <span className="ltr">{webLine(plant)}</span>
          {plant.taxId ? (
            <span>
              ח.פ. <bdi dir="ltr" className="ltr">{plant.taxId}</bdi>
            </span>
          ) : (
            <span />
          )}
        </div>
        <p>{plant.footerHe || "מסמך ממוחשב · הופק ע״י GOLD FLOW"}</p>
      </footer>
    </article>
  );
}
