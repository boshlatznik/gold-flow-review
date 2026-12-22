package il.co.goldletter.tablet;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class KeyboardInsetTest {
    @Test
    public void keyboardOpen_theScreenShrinksByItsHeight() {
        // טאבלט 1600 גובה, מקלדת מכסה 700 מלמטה
        assertEquals(700, KeyboardInset.fromVisibleFrame(1600, 900));
        // טאבלט לרוחב: 1200 גובה, מקלדת 520
        assertEquals(520, KeyboardInset.fromVisibleFrame(1200, 680));
    }

    @Test
    public void noKeyboard_nothingChanges() {
        assertEquals(0, KeyboardInset.fromVisibleFrame(1600, 1600));
        // פס ניווט שהופיע לרגע — לא מקלדת
        assertEquals(0, KeyboardInset.fromVisibleFrame(1600, 1520));
        // מסגרת גלויה גדולה מהחלון (סיבוב באמצע) — לא שלילי
        assertEquals(0, KeyboardInset.fromVisibleFrame(1200, 1600));
        assertEquals(0, KeyboardInset.fromVisibleFrame(0, 0));
    }
}
