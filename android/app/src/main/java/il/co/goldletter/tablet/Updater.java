package il.co.goldletter.tablet;

import java.security.MessageDigest;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * עדכון האפליקציה מהאתר (בעלים 27.10: "המערכת תוריד לבד מהאתר והקובץ יותקן עם אישור").
 * האתר מגיש /tablet/version.json: {"versionCode": 12, "versionName": "1.0.12", "sha256": "…", "url": "/tablet/gold-flow-tablet.apk"}.
 * כאן — פענוח, "האם חדש יותר", ובדיקת ה־sha256 של הקובץ שירד. ההורדה וההתקנה — UpdateInstaller.
 * אנדרואיד עצמו מסרב לעדכון שלא חתום באותו מפתח — זו ההגנה העיקרית.
 * בלי android.* — נבדק ב־JVM (UpdaterTest).
 */
final class Updater {
    static final String VERSION_PATH = "/tablet/version.json";

    static final class Release {
        final int versionCode;
        final String versionName;
        final String sha256;
        /** כתובת מלאה באתר שלנו */
        final String url;

        Release(int versionCode, String versionName, String sha256, String url) {
            this.versionCode = versionCode;
            this.versionName = versionName;
            this.sha256 = sha256;
            this.url = url;
        }
    }

    private Updater() {
    }

    /** null — קובץ לא תקין, או קישור שלא לאתר שלנו / לא לתיקיית /tablet/ */
    static Release parse(String json, String baseUrl) {
        if (json == null) return null;
        String code = field(json, "versionCode", "([0-9]{1,9})");
        String name = field(json, "versionName", "\"([0-9A-Za-z._-]{1,40})\"");
        String sha = field(json, "sha256", "\"([0-9a-fA-F]{64})\"");
        String path = field(json, "url", "\"(/tablet/[A-Za-z0-9._-]{1,80}\\.apk)\"");
        if (code == null || name == null || sha == null || path == null) return null;
        int vc = Integer.parseInt(code);
        if (vc <= 0) return null;
        String url = baseUrl + path;
        if (!new UrlPolicy(baseUrl).inApp(url)) return null;
        return new Release(vc, name, sha.toLowerCase(), url);
    }

    static boolean newer(Release r, int currentVersionCode) {
        return r != null && r.versionCode > currentVersionCode;
    }

    static boolean matches(Release r, byte[] digest) {
        return r != null && digest != null && hex(digest).equals(r.sha256);
    }

    static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x & 0xff));
        return sb.toString();
    }

    private static String field(String json, String key, String value) {
        Matcher m = Pattern.compile("\"" + key + "\"\\s*:\\s*" + value).matcher(json);
        return m.find() ? m.group(1) : null;
    }
}
