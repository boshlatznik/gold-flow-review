package il.co.goldletter.tablet;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

/** אותו פורמט שהאתר מפענח — _test/db/tablet.test.ts בודק את הצד של האתר עם אותה מחרוזת */
public class TabletUaTest {
    @Test
    public void formatTheSiteReads() {
        assertEquals(
                "Mozilla/5.0 (Linux; Android 13; SM-X200; wv) Chrome/120.0 GoldFlowTablet/1.0.3 (station; SM-X200; Android 13)",
                TabletUa.build("Mozilla/5.0 (Linux; Android 13; SM-X200; wv) Chrome/120.0 ", "1.0.3", "station", "SM-X200", "13"));
    }

    @Test
    public void oddModelNamesCannotBreakIt() {
        assertEquals(
                "x GoldFlowTablet/1.0.1 (station; Tab M10 HD 2nd Gen; Android 10)",
                TabletUa.build("x", "1.0.1", "station", "Tab M10 (HD; 2nd Gen)", "10"));
        assertEquals(" GoldFlowTablet/1.0.1 (entrance; ; Android )", TabletUa.build(null, "1.0.1", "entrance", null, null));
    }
}
