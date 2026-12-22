package il.co.goldletter.tablet;

import java.net.URI;

/**
 * מה נפתח בתוך הטאבלט: רק האתר שלנו ב־https (וקבצים שהאתר עצמו יצר — blob). קישור לאתר אחר, טלפון או מייל — לא נפתח.
 * בלי android.* — נבדק ב־JVM (UrlPolicyTest).
 */
public final class UrlPolicy {
    private final String host;

    public UrlPolicy(String baseUrl) {
        String h = hostOf(baseUrl);
        if (h == null) throw new IllegalArgumentException("base url: " + baseUrl);
        host = h;
    }

    public boolean inApp(String url) {
        if (url == null) return false;
        if (url.equals("about:blank")) return true;
        String u = url.startsWith("blob:") ? url.substring(5) : url;
        if (!u.regionMatches(true, 0, "https://", 0, 8)) return false;
        String h = hostOf(u);
        return h != null && h.equalsIgnoreCase(host);
    }

    static String hostOf(String url) {
        try {
            URI uri = new URI(url);
            if (uri.getUserInfo() != null) return null;
            return uri.getHost();
        } catch (Exception e) {
            return null;
        }
    }
}
