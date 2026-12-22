package il.co.goldletter.tablet;

/**
 * הזיהוי שהאתר מחפש (src/lib/mes/rules/tablet.ts, tabletInfo):
 * "<זיהוי הדפדפן> GoldFlowTablet/<גרסה> (<מצב>; <דגם>; Android <גרסה>)".
 * מצב: station היום; entrance שמור לעמדת הכניסה של תכנית הנוכחות.
 * בלי android.* — נבדק ב־JVM (TabletUaTest).
 */
public final class TabletUa {
    private TabletUa() {
    }

    public static String build(String base, String version, String mode, String model, String release) {
        return (base == null ? "" : base.trim()) + " GoldFlowTablet/" + version + " (" + clean(mode) + "; " + clean(model) + "; Android " + clean(release) + ")";
    }

    /** דגם עם ; או סוגריים היה שובר את הפענוח באתר */
    static String clean(String s) {
        return s == null ? "" : s.replaceAll("[;()]", " ").replaceAll("\\s+", " ").trim();
    }
}
