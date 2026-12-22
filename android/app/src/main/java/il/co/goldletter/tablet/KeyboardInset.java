package il.co.goldletter.tablet;

/**
 * המקלדת במסך מלא (בעלים 26.10: חלון "יצירת משטח" נשאר מאחורי המקלדת): במסך מלא אנדרואיד מתעלם מ־adjustResize,
 * ולכן מכווצים את המסך בעצמנו בגובה המקלדת. האתר כבר מגלגל חלון שלא נכנס (interactive-widget=resizes-content).
 * כאן — החישוב לאנדרואיד שלפני 11: כמה מתחתית המסך מוסתר. בלי android.* — נבדק ב־JVM (KeyboardInsetTest).
 */
final class KeyboardInset {
    private KeyboardInset() {
    }

    /** rootHeight — גובה החלון; visibleBottom — תחתית החלק הגלוי (getWindowVisibleDisplayFrame) */
    static int fromVisibleFrame(int rootHeight, int visibleBottom) {
        int covered = rootHeight - visibleBottom;
        // פחות משישית המסך — פס ניווט או שינוי קטן, לא מקלדת
        return covered > rootHeight / 6 ? covered : 0;
    }
}
