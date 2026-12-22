package il.co.goldletter.tablet;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;

/**
 * "GOLD FLOW תחנה" — מסך העובד של האתר על טאבלט (docs/gold-app/tablet-app.md).
 * האפליקציה רק טוענת את האתר: התור, התחנה והכניסה מגיעים ממנו, ועדכונים לא דורשים התקנה.
 * כאן: מסך מלא ודולק, נעילה (Kiosk), מסך "אין חיבור", מצלמה וקבצים, וקוד מנהל ליציאה
 * (לחיצה ארוכה של 3 שניות בפינה העליונה השמאלית).
 */
public class MainActivity extends Activity {
    private static final int REQ_CAMERA = 1;
    private static final int REQ_FILE = 2;
    private static final int REQ_PHOTO = 3;
    private static final int REQ_CAMERA_PHOTO = 4;
    private static final long RETRY_MS = 15_000;
    private static final long HOLD_MS = 3_000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private UrlPolicy policy;
    private Prefs prefs;
    private ManagerCode code;
    private WebView web;
    private View offline;
    private boolean mainFrameFailed;
    private boolean kioskOff;
    private PermissionRequest pendingCamera;
    private ValueCallback<Uri[]> pendingFiles;
    /** בחירת הקובץ הרגילה — אם אין מצלמה או שלא אישרו אותה */
    private Intent pendingPicker;
    private File pendingPhoto;

    private final Runnable retry = new Runnable() {
        @Override
        public void run() {
            if (offline.getVisibility() == View.VISIBLE) web.reload();
        }
    };
    private final Runnable openManager = new Runnable() {
        @Override
        public void run() {
            askCode();
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        policy = new UrlPolicy(BuildConfig.BASE_URL);
        prefs = new Prefs(this);
        code = new ManagerCode(prefs);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        FrameLayout root = new FrameLayout(this);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        offline = offlineView();
        offline.setVisibility(View.GONE);
        root.addView(offline, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        fitAboveKeyboard(root);

        setUpWeb();
        if (state != null) web.restoreState(state);
        else web.loadUrl(BuildConfig.BASE_URL + "/");

        // הפעלה ראשונה: הבעלים קובע קוד מנהל לפני שמישהו אחר נוגע בטאבלט
        if (!code.isSet()) askNewCode(true);
    }

    /**
     * במסך מלא אנדרואיד מתעלם מ־adjustResize, והמקלדת מכסה את חצי המסך התחתון (בעלים 26.10, "יצירת משטח").
     * מכווצים את המסך מלמטה בגובה המקלדת ונשארים במסך מלא: מאנדרואיד 11 לפי ה־insets של המקלדת,
     * לפני כן לפי החלק הגלוי של החלון (KeyboardInset).
     */
    private void fitAboveKeyboard(final FrameLayout root) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    int ime = insets.getInsets(WindowInsets.Type.ime()).bottom;
                    if (v.getPaddingBottom() != ime) v.setPadding(0, 0, 0, ime);
                    return insets;
                }
            });
            return;
        }
        root.getViewTreeObserver().addOnGlobalLayoutListener(new ViewTreeObserver.OnGlobalLayoutListener() {
            @Override
            public void onGlobalLayout() {
                Rect frame = new Rect();
                root.getWindowVisibleDisplayFrame(frame);
                int pad = KeyboardInset.fromVisibleFrame(root.getRootView().getHeight(), frame.bottom);
                if (root.getPaddingBottom() != pad) root.setPadding(0, 0, 0, pad);
            }
        });
    }

    private void setUpWeb() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        s.setTextZoom(100);
        s.setUserAgentString(TabletUa.build(s.getUserAgentString(), BuildConfig.VERSION_NAME, "station", Build.MANUFACTURER + " " + Build.MODEL, Build.VERSION.RELEASE));
        CookieManager.getInstance().setAcceptCookie(true);
        // נקרא מהאתר בתהליכון של ה־WebView — העדכון רץ בתהליכון הראשי
        web.addJavascriptInterface(new TabletBridge(this, prefs, new Runnable() {
            @Override
            public void run() {
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        checkUpdate();
                    }
                });
            }
        }), "GoldTablet");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // רק האתר שלנו נפתח בתוך הטאבלט
                return !policy.inApp(request.getUrl().toString());
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                mainFrameFailed = false;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    mainFrameFailed = true;
                    showOffline(true);
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!mainFrameFailed) showOffline(false);
                CookieManager.getInstance().flush();
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        onCameraRequest(request);
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = callback;
                pendingPicker = params.createIntent();
                // "צילום" באתר (capture) — המצלמה, לא הגלריה (בעלים 29.10)
                if (CameraPick.wantsCamera(params.getAcceptTypes(), params.isCaptureEnabled())) {
                    if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) openCamera();
                    else requestPermissions(new String[] {Manifest.permission.CAMERA}, REQ_CAMERA_PHOTO);
                    return true;
                }
                openPicker();
                return true;
            }
        });
    }

    /** סריקת ברקוד וצילום בתוך האתר: מצלמה רק לאתר שלנו, וההרשאה של אנדרואיד פעם אחת */
    private void onCameraRequest(PermissionRequest request) {
        boolean camera = false;
        for (String r : request.getResources()) if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) camera = true;
        if (!camera || !policy.inApp(request.getOrigin().toString())) {
            request.deny();
            return;
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            request.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            return;
        }
        if (pendingCamera != null) pendingCamera.deny();
        pendingCamera = request;
        requestPermissions(new String[] {Manifest.permission.CAMERA}, REQ_CAMERA);
    }

    private void openPicker() {
        try {
            startActivityForResult(pendingPicker, REQ_FILE);
        } catch (ActivityNotFoundException | NullPointerException e) {
            if (pendingFiles != null) pendingFiles.onReceiveValue(null);
            pendingFiles = null;
        }
    }

    /** המצלמה של הטאבלט כותבת את התמונה המלאה ל־PhotoProvider; התמונה הקודמת כבר עלתה לאתר ונמחקת */
    private void openCamera() {
        File dir = PhotoProvider.dir(this);
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) f.delete();
        dir.mkdirs();
        String name = CameraPick.newName(System.currentTimeMillis());
        pendingPhoto = new File(dir, name);
        Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        i.putExtra(MediaStore.EXTRA_OUTPUT, PhotoProvider.uri(this, name));
        i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivityForResult(i, REQ_PHOTO);
        } catch (ActivityNotFoundException e) {
            // טאבלט בלי אפליקציית מצלמה — בחירת קובץ
            pendingPhoto = null;
            openPicker();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        if (requestCode == REQ_CAMERA_PHOTO) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) openCamera();
            else openPicker();
            return;
        }
        if (requestCode != REQ_CAMERA || pendingCamera == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) pendingCamera.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        else pendingCamera.deny();
        pendingCamera = null;
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_PHOTO) {
            File photo = pendingPhoto;
            pendingPhoto = null;
            if (pendingFiles == null) return;
            boolean taken = resultCode == RESULT_OK && photo != null && photo.length() > 0;
            pendingFiles.onReceiveValue(taken ? new Uri[] {PhotoProvider.uri(this, photo.getName())} : null);
            pendingFiles = null;
            return;
        }
        if (requestCode != REQ_FILE || pendingFiles == null) return;
        pendingFiles.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
        pendingFiles = null;
    }

    private View offlineView() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(Color.WHITE);
        TextView text = new TextView(this);
        text.setText(R.string.offline);
        text.setGravity(Gravity.CENTER);
        text.setTextColor(Color.rgb(0x15, 0x32, 0x4a));
        text.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        text.setLineSpacing(0, 1.4f);
        box.addView(text);
        Button again = new Button(this);
        again.setText(R.string.retry);
        again.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        again.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                web.reload();
            }
        });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(24);
        box.addView(again, lp);
        return box;
    }

    private void showOffline(boolean show) {
        offline.setVisibility(show ? View.VISIBLE : View.GONE);
        main.removeCallbacks(retry);
        if (show) main.postDelayed(retry, RETRY_MS);
    }

    /** לחיצה ארוכה בפינה — לא חוסמת את המסך: הנגיעה ממשיכה גם לאתר */
    @Override
    public boolean dispatchTouchEvent(MotionEvent e) {
        // 48dp היה קטן מדי — הבעלים לא הצליח לפתוח (29.10); 80dp עדיין בפס העליון של האתר, בלי כפתורים
        int corner = dp(80);
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                if (e.getX() <= corner && e.getY() <= corner) main.postDelayed(openManager, HOLD_MS);
                break;
            case MotionEvent.ACTION_MOVE:
                if (e.getX() > corner * 2 || e.getY() > corner * 2) main.removeCallbacks(openManager);
                break;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
            case MotionEvent.ACTION_POINTER_DOWN:
                main.removeCallbacks(openManager);
                break;
            default:
                break;
        }
        return super.dispatchTouchEvent(e);
    }

    private EditText codeField(int hint) {
        EditText f = new EditText(this);
        f.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        f.setHint(hint);
        f.setGravity(Gravity.CENTER);
        f.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        return f;
    }

    private LinearLayout padded() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(24), dp(8), dp(24), 0);
        return box;
    }

    private void askNewCode(final boolean first) {
        LinearLayout box = padded();
        final EditText a = codeField(R.string.code);
        final EditText b = codeField(R.string.code_again);
        box.addView(a);
        box.addView(b);
        AlertDialog.Builder d = new AlertDialog.Builder(this)
                .setTitle(R.string.set_code_title)
                .setMessage(R.string.set_code_hint)
                .setView(box)
                .setCancelable(!first)
                .setPositiveButton(R.string.ok, null);
        if (!first) d.setNegativeButton(R.string.cancel, null);
        final AlertDialog dialog = d.create();
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String x = a.getText().toString();
                if (!ManagerCode.valid(x) || !x.equals(b.getText().toString())) {
                    Toast.makeText(MainActivity.this, R.string.code_bad, Toast.LENGTH_LONG).show();
                    return;
                }
                code.set(x);
                dialog.dismiss();
            }
        });
    }

    private void askCode() {
        if (!code.isSet()) {
            askNewCode(true);
            return;
        }
        LinearLayout box = padded();
        final EditText f = codeField(R.string.code);
        box.addView(f);
        new AlertDialog.Builder(this)
                .setTitle(R.string.enter_code_title)
                .setView(box)
                .setNegativeButton(R.string.cancel, null)
                .setPositiveButton(R.string.ok, new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface di, int which) {
                        ManagerCode.Result r = code.check(f.getText().toString(), System.currentTimeMillis());
                        if (r.ok) showMenu();
                        else if (r.lockedMs > 0) toast(getString(R.string.locked, (int) Math.ceil(r.lockedMs / 60_000.0)));
                        else toast(getString(R.string.wrong_code, r.left));
                    }
                })
                .show();
    }

    private void showMenu() {
        String[] items = {getString(R.string.menu_reload), getString(R.string.menu_wifi), getString(R.string.menu_info), getString(R.string.menu_change_code), getString(R.string.menu_update), getString(R.string.menu_exit)};
        new AlertDialog.Builder(this)
                .setTitle(R.string.menu_title)
                .setItems(items, new android.content.DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(android.content.DialogInterface di, int which) {
                        switch (which) {
                            case 0:
                                web.reload();
                                break;
                            case 1:
                                // ההגדרות לא נפתחות כשהטאבלט נעול; כפתור הבית מחזיר לאפליקציה, והיא ננעלת שוב
                                Kiosk.leave(MainActivity.this);
                                startActivity(new Intent(Settings.ACTION_WIFI_SETTINGS));
                                break;
                            case 2:
                                showInfo();
                                break;
                            case 3:
                                askNewCode(false);
                                break;
                            case 4:
                                checkUpdate();
                                break;
                            default:
                                kioskOff = true;
                                Kiosk.leave(MainActivity.this);
                                toast(getString(R.string.exited));
                                break;
                        }
                    }
                })
                .show();
    }

    /** עדכון מהאתר (בעלים 27.10): בדיקה → "להוריד ולהתקין?" → הורדה ובדיקת sha256 → חלון האישור של אנדרואיד */
    private void checkUpdate() {
        toast(getString(R.string.update_checking));
        UpdateInstaller.check(this, new UpdateInstaller.Done<Updater.Release>() {
            @Override
            public void done(final Updater.Release r, String error) {
                if (r == null) {
                    toast(getString(R.string.update_none_on_site));
                    return;
                }
                if (!Updater.newer(r, BuildConfig.VERSION_CODE)) {
                    toast(getString(R.string.update_current, BuildConfig.VERSION_NAME));
                    return;
                }
                new AlertDialog.Builder(MainActivity.this)
                        .setTitle(R.string.menu_update)
                        .setMessage(getString(R.string.update_ask, r.versionName, BuildConfig.VERSION_NAME))
                        .setNegativeButton(R.string.cancel, null)
                        .setPositiveButton(R.string.ok, new android.content.DialogInterface.OnClickListener() {
                            @Override
                            public void onClick(android.content.DialogInterface di, int which) {
                                downloadUpdate(r);
                            }
                        })
                        .show();
            }
        });
    }

    private void downloadUpdate(Updater.Release r) {
        if (!UpdateInstaller.allowedToInstall(this)) {
            toast(getString(R.string.update_allow));
            return;
        }
        toast(getString(R.string.update_downloading));
        UpdateInstaller.download(this, r, new UpdateInstaller.Done<java.io.File>() {
            @Override
            public void done(java.io.File apk, String error) {
                if (apk == null) {
                    toast(getString(R.string.update_failed, error));
                    return;
                }
                try {
                    UpdateInstaller.install(MainActivity.this, apk);
                } catch (Exception e) {
                    toast(getString(R.string.update_failed, e.getClass().getSimpleName()));
                }
            }
        });
    }

    private void showInfo() {
        TabletBridge b = new TabletBridge(this, prefs, null);
        String info = "GOLD FLOW תחנה " + b.version()
                + "\n" + b.model()
                + "\nAndroid " + b.android() + " (API " + Build.VERSION.SDK_INT + ")"
                + "\nNFC: " + (b.hasNfc() ? "כן" : "לא")
                + "\nמנהלת המכשיר (קיוסק מלא): " + (Kiosk.deviceOwner(this) ? "כן" : "לא")
                + "\nנעול: " + (Kiosk.locked(this) ? "כן" : "לא")
                + "\nמזהה: " + b.installId();
        new AlertDialog.Builder(this).setTitle(R.string.menu_info).setMessage(info).setPositiveButton(R.string.ok, null).show();
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_LONG).show();
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (!kioskOff) Kiosk.enter(this);
        web.onResume();
    }

    @Override
    protected void onPause() {
        CookieManager.getInstance().flush();
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (!hasFocus) return;
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        // חזרה בתוך האתר; לעולם לא יוצאים מהאפליקציה בכפתור החזרה
        if (web.canGoBack()) web.goBack();
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        web.destroy();
        super.onDestroy();
    }
}
