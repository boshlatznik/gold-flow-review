/**
 * Timeouts for every connection to Gmail (SMTP in send.server.ts, IMAP in send.server.ts and gmail.server.ts), audit 10.12 #11.
 * Without them nodemailer waits up to 10 minutes on a silent socket (its default socketTimeout), longer than the request lives on
 * Vercel: an auto mail on issue was left "being sent" with no answer. 15 s to connect and to get the server's greeting, 30 s of a
 * socket with no traffic. A slow but live transfer is not cut: the socket timeout counts silence, not the whole send.
 */
export const MAIL_TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000 } as const;
