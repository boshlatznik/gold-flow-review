package il.co.goldletter.tablet;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * אחרי הפעלה מחדש — האפליקציה עולה לבד. מאנדרואיד 10 זה עובד רק כשהיא מנהלת המכשיר;
 * בפיילוט מגדירים אותה כמסך הבית (HOME ב־AndroidManifest), וזה מספיק.
 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        // גם אחרי עדכון של האפליקציה עצמה (UpdateInstaller) — נפתחת שוב
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction()) && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        Intent open = new Intent(context, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            context.startActivity(open);
        } catch (RuntimeException e) {
            // אנדרואיד חסם פתיחה מהרקע — מסך הבית יפתח אותה
        }
    }
}
