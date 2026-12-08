package com.yoob52.pickup;

import java.io.File;
import java.io.IOException;
import java.util.HashSet;
import java.util.Set;

final class UpdateApkCache {
    private static final String PREFIX = "pickup-update-";
    private static final String SUFFIX = ".apk";
    private static final Set<File> activeFiles = new HashSet<>();

    private UpdateApkCache() {}

    static synchronized File create(File cacheDir) throws IOException {
        File[] leftovers = cacheDir.listFiles((dir, name) ->
            name.startsWith(PREFIX) && name.endsWith(SUFFIX));
        if (leftovers != null) {
            for (File apk : leftovers) {
                if (apk.isFile() && !activeFiles.contains(apk)) apk.delete();
            }
        }
        File apk = File.createTempFile(PREFIX, SUFFIX, cacheDir);
        activeFiles.add(apk);
        return apk;
    }

    static synchronized void release(File apk) {
        apk.delete();
        activeFiles.remove(apk);
    }
}
