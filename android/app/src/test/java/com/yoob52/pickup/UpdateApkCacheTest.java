package com.yoob52.pickup;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import java.io.File;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class UpdateApkCacheTest {
    @Rule public final TemporaryFolder cache = new TemporaryFolder();

    @Test
    public void prunesOnlyInactiveTemporaryUpdateApks() throws Exception {
        File abandoned = cache.newFile("pickup-update-abandoned.apk");
        File verified = cache.newFile("pickup-update.apk");
        File otherApk = cache.newFile("other.apk");
        File otherUpdateFile = cache.newFile("pickup-update-info.txt");

        File active = UpdateApkCache.create(cache.getRoot());
        try {
            assertFalse(abandoned.exists());
            assertTrue(verified.exists());
            assertTrue(otherApk.exists());
            assertTrue(otherUpdateFile.exists());

            File retry = UpdateApkCache.create(cache.getRoot());
            try {
                assertNotEquals(active, retry);
                assertTrue(active.isFile());
                assertTrue(retry.isFile());
            } finally {
                UpdateApkCache.release(retry);
            }
            assertFalse(retry.exists());
            assertTrue(active.isFile());
        } finally {
            UpdateApkCache.release(active);
        }
        assertFalse(active.exists());
    }
}
