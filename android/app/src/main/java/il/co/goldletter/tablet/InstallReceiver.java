package il.co.goldletter.tablet;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.widget.Toast;

/**
 * התשובה של PackageInstaller לעדכון: "צריך אישור" — פותחים את חלון האישור של אנדרואיד;
 * הצליח — האפליקציה נסגרת ונפתחת מחדש (BootReceiver על MY_PACKAGE_REPLACED); נכשל — הודעה.
 */
public class InstallReceiver extends BroadcastReceiver {
    @Override
    @SuppressWarnings("deprecation")
    public void onReceive(Context context, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm == null) return;
            confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(confirm);
            return;
        }
        if (status == PackageInstaller.STATUS_SUCCESS) return;
        String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        Toast.makeText(context, context.getString(R.string.update_failed, msg == null ? String.valueOf(status) : msg), Toast.LENGTH_LONG).show();
    }
}
