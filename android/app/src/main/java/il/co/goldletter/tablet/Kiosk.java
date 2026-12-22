package il.co.goldletter.tablet;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;

/**
 * נעילת הטאבלט על האפליקציה (docs/gold-app/tablet-app.md §2):
 * • מלא — האפליקציה מנהלת המכשיר (Device Owner, אחרי איפוס וסריקת QR): Lock Task בלי שאלה ובלי יציאה.
 * • פיילוט — הצמדת מסך (Screen pinning) של אנדרואיד: הטאבלט שואל פעם אחת, ויוצאים רק בקוד המנהל שלנו.
 */
final class Kiosk {
    private Kiosk() {
    }

    static boolean deviceOwner(Context context) {
        DevicePolicyManager dpm = (DevicePolicyManager) context.getSystemService(Context.DEVICE_POLICY_SERVICE);
        return dpm != null && dpm.isDeviceOwnerApp(context.getPackageName());
    }

    static boolean locked(Context context) {
        ActivityManager am = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        if (am == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) return am.getLockTaskModeState() != ActivityManager.LOCK_TASK_MODE_NONE;
        return false;
    }

    static void enter(Activity activity) {
        if (locked(activity)) return;
        if (deviceOwner(activity)) {
            DevicePolicyManager dpm = (DevicePolicyManager) activity.getSystemService(Context.DEVICE_POLICY_SERVICE);
            dpm.setLockTaskPackages(new ComponentName(activity, AdminReceiver.class), new String[] {activity.getPackageName()});
        }
        try {
            activity.startLockTask();
        } catch (RuntimeException e) {
            // טאבלט שלא מאפשר הצמדה — האפליקציה עובדת בלי נעילה
        }
    }

    static void leave(Activity activity) {
        try {
            activity.stopLockTask();
        } catch (RuntimeException e) {
            // לא היה נעול
        }
    }
}
