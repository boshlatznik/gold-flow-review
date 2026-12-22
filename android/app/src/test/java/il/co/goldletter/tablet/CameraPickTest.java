package il.co.goldletter.tablet;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class CameraPickTest {
    @Test
    public void captureOfAnImageOpensTheCamera() {
        // pantone-box / materials-panel / signed-note: accept="image/*" capture="environment"
        assertTrue(CameraPick.wantsCamera(new String[] {"image/*"}, true));
        assertTrue(CameraPick.wantsCamera(new String[] {"image/jpeg", "image/png"}, true));
        assertTrue(CameraPick.wantsCamera(new String[] {".jpg"}, true));
        assertTrue(CameraPick.wantsCamera(new String[] {""}, true));
        assertTrue(CameraPick.wantsCamera(new String[0], true));
        assertTrue(CameraPick.wantsCamera(null, true));
    }

    @Test
    public void withoutCaptureOrForOtherFilesItIsTheFilePicker() {
        assertFalse(CameraPick.wantsCamera(new String[] {"image/*"}, false));
        assertFalse(CameraPick.wantsCamera(new String[] {"application/pdf"}, true));
        assertFalse(CameraPick.wantsCamera(new String[] {".pdf", ".ai"}, true));
    }

    @Test
    public void theProviderServesOnlyItsOwnPhotos() {
        String n = CameraPick.newName(1793275793484L);
        assertEquals("photo-1793275793484.jpg", n);
        assertTrue(CameraPick.safeName(n));
        for (String bad : new String[] {null, "", "../prefs.xml", "photo-1.jpg/../../x", "photo-.jpg", "photo-12.png", "x/photo-12.jpg", "photo-12.jpg\n"}) {
            assertFalse(String.valueOf(bad), CameraPick.safeName(bad));
        }
    }
}
