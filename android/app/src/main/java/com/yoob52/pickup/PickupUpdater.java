package com.yoob52.pickup;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

@CapacitorPlugin(name = "PickupUpdater")
public class PickupUpdater extends Plugin {
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private final AtomicBoolean installing = new AtomicBoolean();
    private final Object downloadLock = new Object();
    private final Handler downloadHandler = new Handler(Looper.getMainLooper());
    private Download activeDownload;

    private final class Download {
        final PluginCall call;
        final Runnable connectTimeout = () -> stopDownload(this);
        boolean connecting = true;
        volatile boolean stopped;
        HttpsURLConnection connection;

        Download(PluginCall call) {
            this.call = call;
        }

        void throwIfStopped() throws IOException {
            if (stopped) throw new IOException("Download stopped");
        }
    }

    @PluginMethod
    public void cancelDownload(PluginCall call) {
        stopDownload(null);
        call.resolve();
    }

    private void stopDownload(Download timedOut) {
        Download attempt;
        HttpsURLConnection connection;
        synchronized (downloadLock) {
            attempt = activeDownload;
            if (attempt == null || (timedOut != null && (attempt != timedOut || !attempt.connecting))) return;
            attempt.stopped = true;
            connection = attempt.connection;
            activeDownload = null;
            downloadHandler.removeCallbacks(attempt.connectTimeout);
            installing.set(false);
        }
        if (timedOut == null) {
            attempt.call.reject("Download cancelled", "UPDATE_DOWNLOAD_CANCELLED");
        } else {
            attempt.call.reject("Download timed out", "UPDATE_DOWNLOAD_STALLED");
        }
        if (connection != null) {
            new Thread(connection::disconnect, "pickup-update-cancel").start();
        }
    }

    private boolean claimDownload(Download attempt) {
        synchronized (downloadLock) {
            if (activeDownload != attempt) return false;
            activeDownload = null;
            downloadHandler.removeCallbacks(attempt.connectTimeout);
            return true;
        }
    }

    @PluginMethod
    public void install(PluginCall call) {
        String version = call.getString("version", "");
        String sha256 = call.getString("sha256", "");
        if (!version.matches("(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]?)\\.(0|[1-9][0-9]?)")
            || !sha256.matches("[a-f0-9]{64}")) {
            call.reject("Invalid update");
            return;
        }
        if (!installing.compareAndSet(false, true)) {
            call.reject("Update already in progress");
            return;
        }
        if (canInstall()) {
            download(call);
        } else {
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.fromParts("package", getContext().getPackageName(), null));
            try {
                startActivityForResult(call, settings, "installPermissionResult");
            } catch (RuntimeException error) {
                installing.set(false);
                call.reject("Could not open installation settings", "INSTALL_PERMISSION");
            }
        }
    }

    @ActivityCallback
    private void installPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            installing.set(false);
        } else if (canInstall()) {
            download(call);
        } else {
            installing.set(false);
            call.reject("Installation permission not granted", "INSTALL_PERMISSION");
        }
    }

    private boolean canInstall() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O
            || getContext().getPackageManager().canRequestPackageInstalls();
    }

    private void download(PluginCall call) {
        Download attempt = new Download(call);
        synchronized (downloadLock) {
            activeDownload = attempt;
            downloadHandler.postDelayed(attempt.connectTimeout, CONNECT_TIMEOUT_MS);
        }
        new Thread(() -> {
            File apk = null;
            try {
                attempt.throwIfStopped();
                apk = UpdateApkCache.create(getContext().getCacheDir());
                reportProgress(attempt, 0, -1, 0);
                downloadVerifiedApk(call.getString("version"), call.getString("sha256"), apk, attempt);
                File verifiedApk = apk;
                getActivity().runOnUiThread(() -> {
                    if (claimDownload(attempt)) openInstaller(call, verifiedApk);
                    else UpdateApkCache.release(verifiedApk);
                });
            } catch (Exception error) {
                if (apk != null) UpdateApkCache.release(apk);
                if (claimDownload(attempt)) {
                    installing.set(false);
                    if (error instanceof SocketTimeoutException) {
                        call.reject("Download timed out", "UPDATE_DOWNLOAD_STALLED");
                    } else {
                        call.reject("Could not download update");
                    }
                }
            }
        }, "pickup-update").start();
    }

    private void downloadVerifiedApk(String version, String sha256, File apk, Download attempt) throws Exception {
        URL url = new URL("https://github.com/yoob52/PickUp/releases/download/v"
            + version + "/app-release.apk");
        HttpsURLConnection connection = (HttpsURLConnection) url.openConnection();
        connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
        connection.setReadTimeout(30000);
        try {
            synchronized (downloadLock) {
                attempt.throwIfStopped();
                attempt.connection = connection;
            }
            if (connection.getResponseCode() != 200) throw new IOException("Download failed");
            synchronized (downloadLock) {
                attempt.throwIfStopped();
                attempt.connecting = false;
                downloadHandler.removeCallbacks(attempt.connectTimeout);
            }
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long total = connection.getContentLengthLong();
            long started = SystemClock.elapsedRealtime();
            long deadline = started + 300000;
            long lastReport = started;
            long reportedSize = 0;
            long size = 0;
            try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(apk)) {
                if (total > 0) reportProgress(attempt, 0, total, 0);
                byte[] buffer = new byte[65536];
                int length;
                while ((length = input.read(buffer)) != -1) {
                    attempt.throwIfStopped();
                    size += length;
                    long now = SystemClock.elapsedRealtime();
                    if (size > 256L * 1024 * 1024 || now > deadline) {
                        throw new IOException("Download exceeded limits");
                    }
                    digest.update(buffer, 0, length);
                    output.write(buffer, 0, length);
                    if (now - lastReport >= 200) {
                        reportProgress(attempt, size, total, now - started);
                        lastReport = now;
                        reportedSize = size;
                    }
                }
            }
            attempt.throwIfStopped();
            if (reportedSize != size) reportProgress(attempt, size, total, SystemClock.elapsedRealtime() - started);
            byte[] expected = new byte[32];
            for (int i = 0; i < expected.length; i++) {
                expected[i] = (byte) Integer.parseInt(sha256.substring(i * 2, i * 2 + 2), 16);
            }
            if (!MessageDigest.isEqual(expected, digest.digest())) throw new IOException("APK checksum mismatch");
            PackageInfo archive = getContext().getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
            if (archive == null || !getContext().getPackageName().equals(archive.packageName)
                || !version.equals(archive.versionName)) throw new IOException("Unexpected APK");
        } finally {
            synchronized (downloadLock) {
                attempt.connection = null;
            }
            connection.disconnect();
        }
    }

    private void reportProgress(Download attempt, long size, long total, long elapsedMillis) {
        JSObject progress = new JSObject();
        progress.put("receivedBytes", size);
        progress.put("totalBytes", total > 0 ? total : JSONObject.NULL);
        progress.put("bytesPerSecond",
            size > 0 && elapsedMillis > 0 ? size * 1000.0 / elapsedMillis : JSONObject.NULL);
        getActivity().runOnUiThread(() -> {
            synchronized (downloadLock) {
                if (activeDownload == attempt) notifyListeners("downloadProgress", progress);
            }
        });
    }

    private void openInstaller(PluginCall call, File apk) {
        try {
            File installer = new File(getContext().getCacheDir(), "pickup-update.apk");
            Files.move(apk.toPath(), installer.toPath(), StandardCopyOption.REPLACE_EXISTING);
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", installer);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(intent);
            call.resolve();
        } catch (IOException | RuntimeException error) {
            call.reject("Could not open the Android installer");
        } finally {
            UpdateApkCache.release(apk);
            installing.set(false);
        }
    }
}
