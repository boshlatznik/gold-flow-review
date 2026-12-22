package il.co.goldletter.tablet;

import java.util.regex.Pattern;

/**
 * כפתור "צילום" באתר (input עם capture="environment") — בעלים 29.10: "פותח רק גלריה".
 * ב־WebView אנדרואיד לא פותח מצלמה לבד: האפליקציה פותחת אותה כשהאתר מבקש צילום של תמונה,
 * והתמונה המלאה חוזרת לאתר דרך PhotoProvider. בלי capture — בחירת קובץ כמו היום.
 */
final class CameraPick {
    private CameraPick() {
    }

    /** capture + תמונה (או בלי סוג) → מצלמה */
    static boolean wantsCamera(String[] acceptTypes, boolean captureEnabled) {
        if (!captureEnabled) return false;
        if (acceptTypes == null || acceptTypes.length == 0) return true;
        boolean any = false;
        for (String t : acceptTypes) {
            if (t == null || t.trim().isEmpty()) continue;
            any = true;
            String s = t.trim().toLowerCase();
            if (s.startsWith("image/") || s.equals(".jpg") || s.equals(".jpeg") || s.equals(".png")) return true;
        }
        return !any;
    }

    private static final Pattern NAME = Pattern.compile("^photo-\\d{1,19}\\.jpg$");

    /** PhotoProvider נותן רק את התמונות שלו — לא נתיב אחר בטאבלט */
    static boolean safeName(String name) {
        return name != null && NAME.matcher(name).matches();
    }

    static String newName(long now) {
        return "photo-" + now + ".jpg";
    }
}
