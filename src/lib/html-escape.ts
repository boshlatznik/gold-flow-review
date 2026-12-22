/** Escape text for HTML (body and attribute values): & < > " '. The one copy; code review 13.12 (D3) replaced 11 local ones. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
