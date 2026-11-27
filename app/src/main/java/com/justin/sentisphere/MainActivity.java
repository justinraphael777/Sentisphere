package com.justin.sentisphere;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Parcelable;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity {

    private static final String TAG = "Sentisphere";
    static final String HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + HOST + "/www/index.html";
    private static final int REQ_PICK = 41;
    private static final int REQ_PERM = 42;

    private WebView web;
    private FrameLayout root;
    private View customView;
    private Chrome chrome;
    private WebChromeClient.CustomViewCallback customViewCallback;

    private final ExecutorService importExec = Executors.newSingleThreadExecutor();
    private final ExecutorService netExec = Executors.newFixedThreadPool(2);

    private boolean jsReady = false;
    private Set<String> pendingKnown = new HashSet<>();
    private Runnable afterPermission = null;
    private final List<Uri> pendingShared = new ArrayList<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window w = getWindow();
        w.setStatusBarColor(Color.parseColor("#0f1424"));
        w.setNavigationBarColor(Color.parseColor("#0f1424"));

        root = new FrameLayout(this);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setBackgroundColor(Color.parseColor("#0f1424"));

        web.addJavascriptInterface(new Bridge(), "SS");
        web.setWebViewClient(new LocalClient());
        chrome = new Chrome();
        web.setWebChromeClient(chrome);

        collectShared(getIntent());
        web.loadUrl(START_URL);
    }

    // ---------------- Serving the bundled app + saved photos ----------------

    private class LocalClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (!HOST.equals(u.getHost())) return null;
            String path = u.getPath() == null ? "" : u.getPath();
            try {
                if (path.startsWith("/www/")) {
                    InputStream in = getAssets().open(path.substring(1));
                    return ok(mime(path), in);
                }
                if (path.startsWith("/files/")) {
                    File f = safeFile(path.substring("/files/".length()));
                    if (f != null && f.isFile()) return ok(mime(path), new FileInputStream(f));
                }
            } catch (Exception e) {
                Log.w(TAG, "not found " + path);
            }
            return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", new HashMap<>(),
                    new ByteArrayInputStream(new byte[0]));
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (HOST.equals(u.getHost())) return false;
            // links tapped inside the app open in the right app (Drive, YouTube, browser)
            openExternal(u.toString());
            return true;
        }
    }

    private static WebResourceResponse ok(String mime, InputStream in) {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", "*");
        h.put("Cache-Control", "no-cache");
        String enc = mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json") ? "UTF-8" : null;
        return new WebResourceResponse(mime, enc, 200, "OK", h, in);
    }

    private static String mime(String p) {
        p = p.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".webp")) return "image/webp";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        return "application/octet-stream";
    }

    /** Resolves a relative path inside the app's private files folder, refusing anything outside it. */
    File safeFile(String rel) {
        try {
            File base = getFilesDir().getCanonicalFile();
            File f = new File(base, rel).getCanonicalFile();
            if (!f.getPath().startsWith(base.getPath() + File.separator)) return null;
            return f;
        } catch (Exception e) {
            return null;
        }
    }

    // ---------------- Fullscreen video from iframes ----------------

    private class Chrome extends WebChromeClient {
        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (customView != null) { callback.onCustomViewHidden(); return; }
            customView = view;
            customViewCallback = callback;
            root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            web.setVisibility(View.GONE);
        }

        @Override
        public void onHideCustomView() {
            if (customView == null) return;
            root.removeView(customView);
            customView = null;
            web.setVisibility(View.VISIBLE);
            if (customViewCallback != null) customViewCallback.onCustomViewHidden();
            customViewCallback = null;
        }

        @Override
        public boolean onConsoleMessage(ConsoleMessage m) {
            Log.d(TAG, m.message() + " (" + m.sourceId() + ":" + m.lineNumber() + ")");
            return true;
        }
    }

    // ---------------- JS bridge ----------------

    private class Bridge {
        @JavascriptInterface
        public String loadData() {
            String s = readText(new File(getFilesDir(), "data.json"));
            if (s == null || s.isEmpty()) s = readText(new File(getFilesDir(), "data.bak"));
            return s == null ? "" : s;
        }

        @JavascriptInterface
        public void saveData(String json) {
            synchronized (MainActivity.this) {
                try {
                    File dir = getFilesDir();
                    File cur = new File(dir, "data.json");
                    File tmp = new File(dir, "data.tmp");
                    try (OutputStream o = new FileOutputStream(tmp)) {
                        o.write(json.getBytes(StandardCharsets.UTF_8));
                        o.flush();
                    }
                    if (cur.exists()) {
                        File bak = new File(dir, "data.bak");
                        bak.delete();
                        cur.renameTo(bak);
                    }
                    if (!tmp.renameTo(cur)) Log.e(TAG, "rename failed");
                } catch (Exception e) {
                    Log.e(TAG, "save failed", e);
                }
            }
        }

        @JavascriptInterface
        public void pickPhotos(String knownJson) {
            final Set<String> known = parseKnown(knownJson);
            runOnUiThread(() -> withPermissions(() -> launchPicker(known)));
        }

        @JavascriptInterface
        public void importShared(String knownJson) {
            final Set<String> known = parseKnown(knownJson);
            runOnUiThread(() -> {
                final List<Uri> uris = new ArrayList<>(pendingShared);
                pendingShared.clear();
                if (uris.isEmpty()) { js("ssImport.cancel()"); return; }
                withPermissions(() -> runImport(uris, known));
            });
        }

        @JavascriptInterface
        public void deleteFiles(String jsonArr) {
            try {
                JSONArray a = new JSONArray(jsonArr);
                for (int i = 0; i < a.length(); i++) {
                    File f = safeFile(a.getString(i));
                    if (f != null && f.isFile()) f.delete();
                }
            } catch (Exception e) {
                Log.w(TAG, "delete failed", e);
            }
        }

        @JavascriptInterface
        public void openExternal(String url) {
            runOnUiThread(() -> MainActivity.this.openExternal(url));
        }

        @JavascriptInterface
        public void cacheThumb(final String id, final String url) {
            netExec.execute(() -> {
                String rel = "vthumbs/" + id.replaceAll("[^A-Za-z0-9_-]", "") + ".jpg";
                boolean ok = download(url, safeFile(rel));
                js("ssOnVideoThumb(" + JSONObject.quote(id) + "," + (ok ? JSONObject.quote(rel) : "null") + ")");
            });
        }

        @JavascriptInterface
        public void ready() {
            runOnUiThread(() -> {
                jsReady = true;
                if (!pendingShared.isEmpty()) js("ssSharedReady()");
            });
        }
    }

    private static Set<String> parseKnown(String json) {
        Set<String> out = new HashSet<>();
        try {
            JSONArray a = new JSONArray(json);
            for (int i = 0; i < a.length(); i++) out.add(a.getString(i));
        } catch (Exception ignored) { }
        return out;
    }

    void js(final String code) {
        runOnUiThread(() -> { if (web != null) web.evaluateJavascript(code, null); });
    }

    private void openExternal(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (ActivityNotFoundException e) {
            Log.w(TAG, "no app for " + url);
        }
    }

    // ---------------- Picking photos ----------------

    /** Gallery access + media location let us read the GPS Android otherwise strips from photos. */
    private void withPermissions(Runnable then) {
        List<String> need = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission(Manifest.permission.READ_MEDIA_IMAGES) != PackageManager.PERMISSION_GRANTED)
                need.add(Manifest.permission.READ_MEDIA_IMAGES);
        } else if (checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.READ_EXTERNAL_STORAGE);
        }
        if (checkSelfPermission(Manifest.permission.ACCESS_MEDIA_LOCATION) != PackageManager.PERMISSION_GRANTED)
            need.add(Manifest.permission.ACCESS_MEDIA_LOCATION);
        if (need.isEmpty()) { then.run(); return; }
        afterPermission = then;
        requestPermissions(need.toArray(new String[0]), REQ_PERM);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_PERM && afterPermission != null) {
            Runnable r = afterPermission;
            afterPermission = null;
            r.run(); // carry on either way; without permission photos just land in Unsorted
        }
    }

    private void launchPicker(Set<String> known) {
        pendingKnown = known;
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("image/*");
        i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try {
            startActivityForResult(i, REQ_PICK);
        } catch (ActivityNotFoundException e) {
            Intent g = new Intent(Intent.ACTION_GET_CONTENT);
            g.setType("image/*");
            g.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            startActivityForResult(g, REQ_PICK);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_PICK) return;
        if (resultCode != RESULT_OK || data == null) { js("ssImport.cancel()"); return; }
        List<Uri> uris = new ArrayList<>();
        ClipData clip = data.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) uris.add(clip.getItemAt(i).getUri());
        } else if (data.getData() != null) {
            uris.add(data.getData());
        }
        for (Uri u : uris) {
            try { getContentResolver().takePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION); }
            catch (Exception ignored) { }
        }
        if (uris.isEmpty()) { js("ssImport.cancel()"); return; }
        runImport(uris, pendingKnown);
    }

    private void runImport(final List<Uri> uris, final Set<String> known) {
        js("ssImport.start(" + uris.size() + ")");
        importExec.execute(() -> {
            PhotoImporter imp = new PhotoImporter(MainActivity.this);
            for (Uri u : uris) {
                JSONObject r = imp.importOne(u, known);
                js("ssImport.photo(" + JSONObject.quote(r.toString()) + ")");
            }
            js("ssImport.done()");
        });
    }

    // ---------------- Share from gallery ----------------

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        collectShared(intent);
        if (jsReady && !pendingShared.isEmpty()) js("ssSharedReady()");
    }

    @SuppressWarnings("deprecation")
    private void collectShared(Intent intent) {
        if (intent == null) return;
        String a = intent.getAction();
        if (Intent.ACTION_SEND.equals(a)) {
            Parcelable p = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (p instanceof Uri) pendingShared.add((Uri) p);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(a)) {
            ArrayList<Parcelable> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) for (Parcelable p : list) if (p instanceof Uri) pendingShared.add((Uri) p);
        }
        intent.setAction(null);
    }

    // ---------------- Helpers ----------------

    static String readText(File f) {
        if (!f.isFile()) return null;
        try (InputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[(int) f.length()];
            int off = 0, n;
            while (off < buf.length && (n = in.read(buf, off, buf.length - off)) > 0) off += n;
            return new String(buf, 0, off, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    private static boolean download(String url, File out) {
        if (out == null) return false;
        HttpURLConnection c = null;
        try {
            for (int hop = 0; hop < 5; hop++) {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setInstanceFollowRedirects(false);
                c.setConnectTimeout(10000);
                c.setReadTimeout(15000);
                c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android) Sentisphere/1.0");
                int code = c.getResponseCode();
                if (code >= 300 && code < 400) {
                    String loc = c.getHeaderField("Location");
                    c.disconnect();
                    if (loc == null) return false;
                    url = new URL(new URL(url), loc).toString();
                    continue;
                }
                if (code != 200) return false;
                String type = c.getContentType();
                if (type == null || !type.startsWith("image/")) return false;
                out.getParentFile().mkdirs();
                long total = 0;
                try (InputStream in = c.getInputStream(); OutputStream o = new FileOutputStream(out)) {
                    byte[] b = new byte[16384];
                    int n;
                    while ((n = in.read(b)) > 0) {
                        total += n;
                        if (total > 3_000_000) throw new Exception("too big");
                        o.write(b, 0, n);
                    }
                }
                return true;
            }
        } catch (Exception e) {
            Log.w(TAG, "thumb download failed: " + e);
            out.delete();
        } finally {
            if (c != null) c.disconnect();
        }
        return false;
    }

    // ---------------- Back button ----------------

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (customView != null) {
            chrome.onHideCustomView();
            return;
        }
        web.evaluateJavascript("(window.ssBack && window.ssBack()) ? 'y' : 'n'", v -> {
            if (v == null || !v.contains("y")) finish();
        });
    }

    @Override
    protected void onDestroy() {
        importExec.shutdown();
        netExec.shutdown();
        if (web != null) { web.destroy(); web = null; }
        super.onDestroy();
    }
}
