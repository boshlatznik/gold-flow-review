package il.co.goldletter.tablet;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import org.junit.Test;

public class UpdaterTest {
    private static final String BASE = "https://gold-mes.vercel.app";
    private static final String SHA = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"; // sha256("test")

    private static String json(String code, String name, String sha, String url) {
        return "{\n  \"versionCode\": " + code + ",\n  \"versionName\": \"" + name + "\",\n  \"sha256\": \"" + sha + "\",\n  \"url\": \"" + url + "\"\n}";
    }

    @Test
    public void readsTheSitesVersionFile() {
        Updater.Release r = Updater.parse(json("12", "1.0.12", SHA.toUpperCase(), "/tablet/gold-flow-tablet.apk"), BASE);
        assertEquals(12, r.versionCode);
        assertEquals("1.0.12", r.versionName);
        assertEquals(SHA, r.sha256);
        assertEquals("https://gold-mes.vercel.app/tablet/gold-flow-tablet.apk", r.url);
    }

    @Test
    public void refusesBrokenOrForeignFiles() {
        assertNull(Updater.parse(null, BASE));
        assertNull(Updater.parse("", BASE));
        assertNull(Updater.parse("<html>404</html>", BASE));
        assertNull("no sha", Updater.parse(json("12", "1.0.12", "abc", "/tablet/a.apk"), BASE));
        assertNull("zero", Updater.parse(json("0", "1.0.0", SHA, "/tablet/a.apk"), BASE));
        assertNull("another site", Updater.parse(json("12", "1.0.12", SHA, "https://evil.example/a.apk"), BASE));
        assertNull("outside /tablet/", Updater.parse(json("12", "1.0.12", SHA, "/api/x.apk"), BASE));
        assertNull("path tricks", Updater.parse(json("12", "1.0.12", SHA, "/tablet/../x.apk"), BASE));
        assertNull("not an apk", Updater.parse(json("12", "1.0.12", SHA, "/tablet/a.html"), BASE));
    }

    @Test
    public void onlyAHigherVersionIsAnUpdate() {
        Updater.Release r = Updater.parse(json("12", "1.0.12", SHA, "/tablet/a.apk"), BASE);
        assertTrue(Updater.newer(r, 11));
        assertFalse(Updater.newer(r, 12));
        assertFalse(Updater.newer(r, 13));
        assertFalse(Updater.newer(null, 1));
    }

    @Test
    public void theDownloadMustMatchTheSha() {
        Updater.Release r = Updater.parse(json("12", "1.0.12", SHA, "/tablet/a.apk"), BASE);
        assertTrue(Updater.matches(r, Updater.sha256().digest("test".getBytes(StandardCharsets.UTF_8))));
        assertFalse(Updater.matches(r, Updater.sha256().digest("tesT".getBytes(StandardCharsets.UTF_8))));
        assertFalse(Updater.matches(r, null));
    }
}
