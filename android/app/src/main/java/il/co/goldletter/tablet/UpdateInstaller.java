package il.co.goldletter.tablet;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/**
 * "עדכון אפליקציה" בתפריט המנהל: בודק את /tablet/version.json באתר, מוריד את ה־APK, בודק sha256,
 * ומתקין דרך PackageInstaller — אנדרואיד מציג חלון "לעדכן?" ומחכה לאישור (הבעלים: "יותקן עם אישור").
 * פעם ראשונה בטאבלט: אנדרואיד מבקש "לאפשר התקנה מהאפליקציה הזו" — נפתח המסך, מאשרים, ולוחצים שוב.
 * הבדיקה רק כשלוחצים (קובץ סטטי באתר, בלי מסד) — שום בדיקה ברקע.
 */
final class UpdateInstaller {
    interface Done<T> {
        void done(T value, String error);
    }

    private UpdateInstaller() {
    }

    static void check(final Activity a, final Done<Updater.Release> cb) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                Updater.Release r = null;
                String error = null;
                try {
                    String json = new String(get(BuildConfig.BASE_URL + Updater.VERSION_PATH + "?t=" + System.currentTimeMillis(), 64 * 1024), "UTF-8");
                    r = Updater.parse(json, BuildConfig.BASE_URL);
                    if (r == null) error = "bad";
                } catch (Exception e) {
                    error = e.getClass().getSimpleName();
                }
                final Updater.Release out = r;
                final String err = error;
                a.runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        cb.done(out, err);
                    }
                });
            }
        }).start();
    }

    static void download(final Activity a, final Updater.Release r, final Done<File> cb) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                File file = new File(a.getCacheDir(), "update.apk");
                String error = null;
                try {
                    byte[] apk = get(r.url, 100 * 1024 * 1024);
                    MessageDigest md = Updater.sha256();
                    if (!Updater.matches(r, md.digest(apk))) throw new IllegalStateException("sha256");
                    OutputStream out = new FileOutputStream(file);
                    try {
                        out.write(apk);
                    } finally {
                        out.close();
                    }
                } catch (Exception e) {
                    error = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                }
                final String err = error;
                final File done = err == null ? file : null;
                a.runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        cb.done(done, err);
                    }
                });
            }
        }).start();
    }

    /** false — צריך קודם לאשר "התקנה מהאפליקציה הזו" (נפתח מסך ההגדרה) */
    static boolean allowedToInstall(Activity a) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        if (a.getPackageManager().canRequestPackageInstalls()) return true;
        Kiosk.leave(a);
        a.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + a.getPackageName())));
        return false;
    }

    static void install(Activity a, File apk) throws Exception {
        PackageInstaller pi = a.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(a.getPackageName());
        int id = pi.createSession(params);
        PackageInstaller.Session session = pi.openSession(id);
        try {
            InputStream in = new FileInputStream(apk);
            OutputStream out = session.openWrite("update", 0, apk.length());
            try {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                session.fsync(out);
            } finally {
                in.close();
                out.close();
            }
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0);
            PendingIntent done = PendingIntent.getBroadcast(a, id, new Intent(a, InstallReceiver.class).setPackage(a.getPackageName()), flags);
            // חלון האישור של אנדרואיד לא נפתח כשהטאבלט נעול על האפליקציה; אחרי העדכון היא נפתחת ונועלת שוב
            Kiosk.leave(a);
            session.commit(done.getIntentSender());
        } finally {
            session.close();
        }
    }

    private static byte[] get(String url, int max) throws Exception {
        if (!new UrlPolicy(BuildConfig.BASE_URL).inApp(url)) throw new IllegalArgumentException("url");
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15_000);
        c.setReadTimeout(60_000);
        c.setUseCaches(false);
        c.setInstanceFollowRedirects(false);
        try {
            if (c.getResponseCode() != 200) throw new IllegalStateException("HTTP " + c.getResponseCode());
            InputStream in = c.getInputStream();
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                if (out.size() > max) throw new IllegalStateException("too big");
            }
            return out.toByteArray();
        } finally {
            c.disconnect();
        }
    }
}
