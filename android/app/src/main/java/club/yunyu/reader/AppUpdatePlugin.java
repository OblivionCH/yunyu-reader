package club.yunyu.reader;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/* 应用内升级（通用模块）：多镜像下载 → SHA-256 校验 → 调起系统安装。
 * 镜像仅换线路，APK 校验值与 GitHub Release version.json 一致。
 * 未授权「安装未知应用」时抛出 INSTALL_BLOCKED::，安装包留在缓存供授权后一键续装。
 * 前置条件：
 *   1. AndroidManifest.xml 声明 <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />
 *   2. AndroidManifest.xml 有 androidx.core.content.FileProvider（authorities=${applicationId}.fileprovider），
 *      res/xml/file_paths.xml 含 <cache-path name="..." path="." />
 *   3. MainActivity.onCreate 里 registerPlugin(AppUpdatePlugin.class)
 *   4. 前端 updater.js 通过 Capacitor.Plugins.AppUpdate 调用
 */
@CapacitorPlugin(name = "AppUpdate")
public class AppUpdatePlugin extends Plugin {
    private static final String APK_NAME = "app-update.apk";
    /* 单线程即可：下载是串行的，避免每次调用都新建线程池造成泄漏 */
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();

    private static class InstallBlockedException extends Exception {
        InstallBlockedException(String msg) { super(msg); }
    }

    @PluginMethod
    public void getVersion(PluginCall call) {
        try {
            PackageInfo info = getContext().getPackageManager()
                    .getPackageInfo(getContext().getPackageName(), 0);
            String v = info.versionName;
            long code = Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
            JSObject ret = new JSObject();
            ret.put("version", v == null ? "1.0.0" : v);
            ret.put("code", code);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("获取版本失败", e);
        }
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        JSArray urls = call.getArray("urls");
        String sha256 = call.getString("sha256");
        /* 注意：不能用 call.getLong("size", 0L)——Capacitor 的 getLong 只认 Long，
         * JS 传来的普通整数经 org.json 解析是 Integer，会直接落回默认值 0，
         * 导致下载时 expectedSize 恒为 0、进度事件一次也不发（进度条停在 0%）。 */
        JSObject data = call.getData();
        Object sizeValue = data == null ? null : data.opt("size");
        final long expectedSize = sizeValue instanceof Number ? ((Number) sizeValue).longValue() : 0L;
        if (urls == null || urls.length() == 0 || sha256 == null || sha256.isEmpty()) {
            call.reject("缺少镜像地址或 SHA-256 校验值");
            return;
        }
        EXECUTOR.execute(() -> {
            /* 先把所有镜像试完（只下载 + 校验，不调起安装）；
             * 下载成功后再单独调 install：安装环节失败（未授权 / 无安装器）不再重跑去下一个镜像重下。 */
            File apk = null;
            String lastError = "所有镜像均下载失败";
            for (int i = 0; i < urls.length(); i++) {
                try {
                    String url = urls.getString(i);
                    apk = download(url, sha256, expectedSize);
                    break;
                } catch (Exception e) {
                    lastError = e.getMessage() == null ? e.toString() : e.getMessage();
                }
            }
            if (apk == null) {
                String err = lastError;
                runOnUi(() -> call.reject(err));
                return;
            }
            try {
                install(apk);
                runOnUi(() -> call.resolve());
            } catch (InstallBlockedException e) {
                runOnUi(() -> call.reject("INSTALL_BLOCKED::" + e.getMessage()));
            } catch (Exception e) {
                String msg = e.getMessage() == null ? e.toString() : e.getMessage();
                runOnUi(() -> call.reject("安装失败：" + msg));
            }
        });
    }

    @PluginMethod
    public void installCached(PluginCall call) {
        File apk = new File(getContext().getCacheDir(), APK_NAME);
        if (!apk.exists() || apk.length() < 1024) {
            call.reject("缓存安装包不存在或已失效，请重新下载");
            return;
        }
        try {
            install(apk);
            call.resolve();
        } catch (InstallBlockedException e) {
            call.reject("INSTALL_BLOCKED::" + e.getMessage());
        } catch (Exception e) {
            call.reject(e.getMessage() == null ? e.toString() : e.getMessage());
        }
    }

    /** 查询是否已获得「安装未知应用」授权（前端回到前台时用它决定是否自动续装） */
    @PluginMethod
    public void canInstall(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("allowed", canInstallPackages());
        call.resolve(ret);
    }

    /** 打开「允许安装未知应用」授权页：按 ROM 逐级兜底，返回实际打开的页面类型 */
    @PluginMethod
    public void openUnknownSources(PluginCall call) {
        runOnUi(() -> {
            JSObject ret = new JSObject();
            ret.put("opened", openInstallPermissionSettings());
            call.resolve(ret);
        });
    }

    private boolean canInstallPackages() {
        return Build.VERSION.SDK_INT < 26 || getContext().getPackageManager().canRequestPackageInstalls();
    }

    /**
     * 打开安装未知应用授权页：本应用专属开关页 → 未知来源列表 → 应用详情页 → 安全设置 → 设置首页。
     * 部分定制 ROM 没有其中某一页，startActivity 会抛异常，逐个尝试直到成功。
     * @return 实际打开的页面：app / list / detail / security / settings / none
     */
    private String openInstallPermissionSettings() {
        Context ctx = getContext();
        String pkg = ctx.getPackageName();
        if (Build.VERSION.SDK_INT >= 26) {
            if (tryStart(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + pkg)))) return "app";
            if (tryStart(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES))) return "list";
        }
        if (tryStart(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + pkg)))) return "detail";
        if (tryStart(new Intent(Settings.ACTION_SECURITY_SETTINGS))) return "security";
        if (tryStart(new Intent(Settings.ACTION_SETTINGS))) return "settings";
        return "none";
    }

    private boolean tryStart(Intent intent) {
        try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private File download(String url, String sha256, long expectedSize) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(8000);
        conn.setReadTimeout(20000);
        conn.setInstanceFollowRedirects(true);
        conn.setRequestMethod("GET");
        int code = conn.getResponseCode();
        if (code != 200) throw new Exception("HTTP " + code + " · " + url);
        /* 进度分母：优先用清单里的 size；清单没给时退回响应头 Content-Length（不影响末尾按清单 size 校验） */
        long progressTotal = expectedSize;
        if (progressTotal <= 0) {
            long cl = conn.getContentLengthLong();
            if (cl > 0) progressTotal = cl;
        }
        File tmp = new File(getContext().getCacheDir(), APK_NAME);
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        long total = 0;
        long lastNotify = 0;
        try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(tmp)) {
            byte[] buf = new byte[32768];
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                md.update(buf, 0, n);
                total += n;
                long now = System.currentTimeMillis();
                if (progressTotal > 0 && now - lastNotify > 300) {
                    JSObject d = new JSObject();
                    d.put("percent", (int) Math.min(99, total * 100 / progressTotal));
                    final JSObject payload = d;
                    runOnUi(() -> notifyListeners("downloadProgress", payload));
                    lastNotify = now;
                }
            }
        } catch (Exception e) {
            tmp.delete();   /* 中途断开/取消时删掉半截包，避免污染缓存 */
            throw e;
        } finally {
            conn.disconnect();
        }
        String hash = hex(md.digest());
        if (!hash.equalsIgnoreCase(sha256)) {
            tmp.delete();
            throw new Exception("SHA-256 校验失败 · " + url);
        }
        if (expectedSize > 0 && total != expectedSize) {
            tmp.delete();
            throw new Exception("文件大小不符 · " + url);
        }
        return tmp;
    }

    /**
     * 调起系统安装器。未获「安装未知应用」授权时只抛 InstallBlockedException，
     * 不在这里直接跳设置页——由前端先弹应用内说明弹窗，再调 openUnknownSources() 打开授权页。
     * 安装包仍留在缓存，授权后可用 installCached() 续装。
     */
    private void install(File apk) throws Exception {
        Context ctx = getContext();
        if (!canInstallPackages()) {
            throw new InstallBlockedException("系统未允许本应用安装应用（需要在系统设置中开启「允许安装未知应用」）");
        }
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (!tryStart(intent)) throw new Exception("无法调起系统安装器：没有可用的安装程序");
    }

    private void runOnUi(Runnable r) {
        getBridge().getActivity().runOnUiThread(r);
    }

    private static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder(b.length * 2);
        for (byte x : b) sb.append(Character.forDigit((x >> 4) & 0xf, 16)).append(Character.forDigit(x & 0xf, 16));
        return sb.toString();
    }
}
