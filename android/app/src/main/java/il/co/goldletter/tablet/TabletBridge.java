package il.co.goldletter.tablet;

import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.webkit.JavascriptInterface;

/**
 * window.GoldTablet באתר: מה הטאבלט הזה, ופעולה אחת — update().
 * הכנה לתכנית הנוכחות (docs/gold-app/plan-v3.md): מזהה התקנה לרישום המכשירים, והאם יש NFC (הטאבלט כתגית).
 * נחשף רק כשהדף הוא האתר שלנו (MainActivity).
 */
final class TabletBridge {
    private final Context context;
    private final Prefs prefs;
    private final Runnable onUpdate;

    TabletBridge(Context context, Prefs prefs, Runnable onUpdate) {
        this.context = context.getApplicationContext();
        this.prefs = prefs;
        this.onUpdate = onUpdate;
    }

    /**
     * "הורדה והתקנה" בניהול → טאבלטים (בעלים 29.10): אותו עדכון כמו בתפריט המנהל —
     * רק הקובץ מהאתר שלנו, בדיקת sha256, ואנדרואיד מבקש אישור. הלשונית פתוחה רק למנהלים.
     */
    @JavascriptInterface
    public void update() {
        if (onUpdate != null) onUpdate.run();
    }

    @JavascriptInterface
    public String version() {
        return BuildConfig.VERSION_NAME;
    }

    @JavascriptInterface
    public String mode() {
        return "station";
    }

    @JavascriptInterface
    public String installId() {
        return prefs.installId();
    }

    @JavascriptInterface
    public String model() {
        return Build.MANUFACTURER + " " + Build.MODEL;
    }

    @JavascriptInterface
    public String android() {
        return Build.VERSION.RELEASE;
    }

    @JavascriptInterface
    public boolean hasNfc() {
        return context.getPackageManager().hasSystemFeature(PackageManager.FEATURE_NFC);
    }

    @JavascriptInterface
    public boolean kiosk() {
        return Kiosk.locked(context);
    }
}
