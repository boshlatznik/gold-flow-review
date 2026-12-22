/**
 * The list of this WhatsApp's groups (the owner 15.12.2026: "כן, רשימת קבוצות במסך"): the site asks for it with a read job whose chat is
 * GROUPS_CHAT, and only from a worker that says it can (caps=groups in the jobs query; host 1.2.3 and wa.py never get it). The answer is
 * a normal read result whose messages are the groups: id = the group id (…@g.us), body = its name. Nothing is read from any group.
 */
export const GROUPS_CHAT = "groups@list";
export function groupsAsMessages(all, now = new Date()) {
  const at = now.toISOString();
  return Object.values(all ?? {})
    .filter((g) => /@g\.us$/.test(String(g?.id ?? "")))
    .map((g) => ({ id: String(g.id), fromMe: false, sender: "", senderName: "", kind: "text", body: String(g.subject ?? "").slice(0, 200), at }))
    .sort((a, b) => a.body.localeCompare(b.body, "he"));
}
