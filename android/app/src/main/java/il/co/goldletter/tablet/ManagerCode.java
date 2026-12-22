package il.co.goldletter.tablet;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;

/**
 * קוד המנהל של הטאבלט: 6 ספרות, נשמר רק כ־hash עם מלח. 5 טעויות נועלות ל־5 דקות (כמו ה־PIN בתכנית, Grok).
 * את הקוד קובע הבעלים בטאבלט עצמו בהפעלה הראשונה — לא עובר דרך האתר ולא דרך הקוד.
 * בלי android.* — נבדק ב־JVM (ManagerCodeTest).
 */
public final class ManagerCode {
    public interface Store {
        String get(String key);

        void put(String key, String value);
    }

    public static final int MAX_FAILS = 5;
    public static final long LOCK_MS = 5 * 60_000L;
    static final int ROUNDS = 20_000;

    public static final class Result {
        public final boolean ok;
        /** ניסיונות שנשארו לפני נעילה (בטעות) */
        public final int left;
        /** כמה זמן עוד נעול (0 = לא נעול) */
        public final long lockedMs;

        Result(boolean ok, int left, long lockedMs) {
            this.ok = ok;
            this.left = left;
            this.lockedMs = lockedMs;
        }
    }

    private final Store store;

    public ManagerCode(Store store) {
        this.store = store;
    }

    public static boolean valid(String code) {
        return code != null && code.matches("[0-9]{6}");
    }

    public boolean isSet() {
        String h = store.get("code_hash");
        return h != null && !h.isEmpty();
    }

    public void set(String code) {
        if (!valid(code)) throw new IllegalArgumentException("6 digits");
        byte[] raw = new byte[16];
        new SecureRandom().nextBytes(raw);
        String salt = hex(raw);
        store.put("code_salt", salt);
        store.put("code_hash", hash(salt, code));
        store.put("code_fails", "0");
        store.put("code_locked_until", "0");
    }

    public Result check(String code, long now) {
        long until = num(store.get("code_locked_until"));
        if (until > now) return new Result(false, 0, until - now);
        int fails = (int) num(store.get("code_fails"));
        String salt = store.get("code_salt");
        String want = store.get("code_hash");
        boolean ok = salt != null && want != null && valid(code)
                && MessageDigest.isEqual(want.getBytes(StandardCharsets.UTF_8), hash(salt, code).getBytes(StandardCharsets.UTF_8));
        if (ok) {
            store.put("code_fails", "0");
            return new Result(true, MAX_FAILS, 0);
        }
        fails += 1;
        if (fails >= MAX_FAILS) {
            store.put("code_fails", "0");
            store.put("code_locked_until", String.valueOf(now + LOCK_MS));
            return new Result(false, 0, LOCK_MS);
        }
        store.put("code_fails", String.valueOf(fails));
        return new Result(false, MAX_FAILS - fails, 0);
    }

    static String hash(String salt, String code) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] h = (salt + ":" + code).getBytes(StandardCharsets.UTF_8);
            for (int i = 0; i < ROUNDS; i++) {
                md.update(salt.getBytes(StandardCharsets.UTF_8));
                h = md.digest(h);
            }
            return hex(h);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static long num(String s) {
        try {
            return s == null ? 0 : Long.parseLong(s);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x & 0xff));
        return sb.toString();
    }
}
