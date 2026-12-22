package il.co.goldletter.tablet;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class UrlPolicyTest {
    private final UrlPolicy p = new UrlPolicy("https://gold-mes.vercel.app");

    @Test
    public void ourSiteOpensInside() {
        assertTrue(p.inApp("https://gold-mes.vercel.app/"));
        assertTrue(p.inApp("https://gold-mes.vercel.app/queue/glue?machineId=m1"));
        assertTrue(p.inApp("https://GOLD-MES.vercel.app/station/abc"));
        assertTrue(p.inApp("blob:https://gold-mes.vercel.app/5b1c-77"));
        assertTrue(p.inApp("about:blank"));
    }

    @Test
    public void everythingElseStaysOut() {
        assertFalse(p.inApp(null));
        assertFalse(p.inApp("http://gold-mes.vercel.app/"));
        assertFalse(p.inApp("https://evil.example/"));
        assertFalse(p.inApp("https://gold-mes.vercel.app.evil.example/"));
        assertFalse(p.inApp("https://gold-mes.vercel.app@evil.example/"));
        assertFalse(p.inApp("https://evil.example/?https://gold-mes.vercel.app"));
        assertFalse(p.inApp("tel:035550013"));
        assertFalse(p.inApp("mailto:user18@example.com"));
        assertFalse(p.inApp("intent://scan#Intent;end"));
        assertFalse(p.inApp("file:///sdcard/x.html"));
        assertFalse(p.inApp("javascript:alert(1)"));
        assertFalse(p.inApp("blob:https://evil.example/1"));
    }
}
