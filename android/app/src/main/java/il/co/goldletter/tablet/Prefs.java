package il.co.goldletter.tablet;

import android.content.Context;
import android.content.SharedPreferences;
import java.util.UUID;

/** הגדרות הטאבלט (SharedPreferences): קוד המנהל ומזהה ההתקנה. */
final class Prefs implements ManagerCode.Store {
    private final SharedPreferences sp;

    Prefs(Context context) {
        sp = context.getSharedPreferences("tablet", Context.MODE_PRIVATE);
    }

    @Override
    public String get(String key) {
        return sp.getString(key, null);
    }

    @Override
    public void put(String key, String value) {
        sp.edit().putString(key, value).commit();
    }

    /** מזהה קבוע להתקנה הזו — לרישום המכשירים של תכנית הנוכחות (devices) */
    String installId() {
        String id = get("install_id");
        if (id == null) {
            id = UUID.randomUUID().toString();
            put("install_id", id);
        }
        return id;
    }
}
