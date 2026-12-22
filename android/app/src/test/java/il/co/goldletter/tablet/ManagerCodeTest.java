package il.co.goldletter.tablet;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import java.util.HashMap;
import java.util.Map;
import org.junit.Test;

public class ManagerCodeTest {
    private static ManagerCode.Store memory(final Map<String, String> m) {
        return new ManagerCode.Store() {
            @Override
            public String get(String key) {
                return m.get(key);
            }

            @Override
            public void put(String key, String value) {
                m.put(key, value);
            }
        };
    }

    @Test
    public void onlySixDigits() {
        assertTrue(ManagerCode.valid("123456"));
        assertTrue(ManagerCode.valid("000000"));
        for (String bad : new String[] {null, "", "12345", "1234567", "12345a", " 123456", "١٢٣٤٥٦"}) assertFalse(bad, ManagerCode.valid(bad));
    }

    @Test
    public void storedOnlyAsSaltedHash() {
        Map<String, String> m = new HashMap<>();
        ManagerCode c = new ManagerCode(memory(m));
        assertFalse(c.isSet());
        c.set("482916");
        assertTrue(c.isSet());
        for (String v : m.values()) assertFalse("the code itself is never stored", v.contains("482916"));
        // אותו קוד בטאבלט אחר — hash אחר (מלח)
        Map<String, String> m2 = new HashMap<>();
        new ManagerCode(memory(m2)).set("482916");
        assertNotEquals(m.get("code_hash"), m2.get("code_hash"));
    }

    @Test
    public void rightCodeOpens_fiveWrongLockForFiveMinutes() {
        Map<String, String> m = new HashMap<>();
        ManagerCode c = new ManagerCode(memory(m));
        c.set("482916");
        long t = 1_000_000L;
        assertTrue(c.check("482916", t).ok);
        for (int i = 1; i <= 4; i++) {
            ManagerCode.Result r = c.check("111111", t);
            assertFalse(r.ok);
            assertEquals(5 - i, r.left);
            assertEquals(0, r.lockedMs);
        }
        ManagerCode.Result locked = c.check("000000", t);
        assertFalse(locked.ok);
        assertEquals(ManagerCode.LOCK_MS, locked.lockedMs);
        // גם הקוד הנכון לא פותח בזמן הנעילה
        ManagerCode.Result during = c.check("482916", t + 60_000);
        assertFalse(during.ok);
        assertEquals(ManagerCode.LOCK_MS - 60_000, during.lockedMs);
        // אחרי 5 דקות — פותח, והספירה מתחילה מחדש
        assertTrue(c.check("482916", t + ManagerCode.LOCK_MS).ok);
        assertEquals(4, c.check("111111", t + ManagerCode.LOCK_MS).left);
    }

    @Test
    public void aRightCodeResetsTheCount() {
        ManagerCode c = new ManagerCode(memory(new HashMap<String, String>()));
        c.set("123456");
        c.check("000000", 0);
        c.check("000000", 0);
        assertTrue(c.check("123456", 0).ok);
        assertEquals(4, c.check("000000", 0).left);
    }
}
