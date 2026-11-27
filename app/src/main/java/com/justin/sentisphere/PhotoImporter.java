package com.justin.sentisphere;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Log;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Reads a photo's GPS + date from its EXIF data, then saves a compressed copy
 * (max 1600px, WebP on Android 11+, JPEG otherwise) and a small thumbnail
 * into the app's private storage.
 */
class PhotoImporter {
    private static final String TAG = "SentisphereImport";
    private static final int FULL_PX = 1600;
    private static final int THUMB_PX = 400;

    private final Context ctx;
    private final ContentResolver cr;
    private final boolean canReadGallery;

    PhotoImporter(Context ctx) {
        this.ctx = ctx;
        this.cr = ctx.getContentResolver();
        String perm = Build.VERSION.SDK_INT >= 33 ? Manifest.permission.READ_MEDIA_IMAGES : Manifest.permission.READ_EXTERNAL_STORAGE;
        this.canReadGallery = ctx.checkSelfPermission(perm) == PackageManager.PERMISSION_GRANTED;
    }

    private static class Meta {
        Double lat, lng;
        Long taken;
        int orientation = ExifInterface.ORIENTATION_NORMAL;
        boolean exifRead;
    }

    JSONObject importOne(Uri uri, Set<String> known) {
        JSONObject r = new JSONObject();
        try {
            String name = null;
            long size = -1;
            try (Cursor c = cr.query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    name = c.getString(0);
                    if (!c.isNull(1)) size = c.getLong(1);
                }
            } catch (Exception ignored) { }
            String key = (name == null ? uri.toString() : name) + "|" + size;
            r.put("key", key);
            if (known.contains(key)) {
                r.put("skipped", true);
                return r;
            }
            known.add(key);

            Meta m = readMeta(uri, name, size);

            String id = Long.toString(System.currentTimeMillis(), 36) + Integer.toString((int) (Math.random() * 1_000_000), 36);
            boolean webp = Build.VERSION.SDK_INT >= 30;
            String ext = webp ? ".webp" : ".jpg";
            String fullRel = "photos/" + id + ext;
            String thumbRel = "thumbs/" + id + ext;

            int[] wh = saveCompressed(uri, m.orientation, fullRel, thumbRel, webp);

            r.put("id", id);
            r.put("file", fullRel);
            r.put("thumb", thumbRel);
            r.put("w", wh[0]);
            r.put("h", wh[1]);
            if (m.lat != null && m.lng != null) {
                r.put("lat", m.lat);
                r.put("lng", m.lng);
            }
            if (m.taken != null) r.put("taken", m.taken);
        } catch (Throwable t) {
            Log.w(TAG, "import failed for " + uri, t);
            try { r.put("error", String.valueOf(t.getMessage())); } catch (Exception ignored) { }
        }
        return r;
    }

    // ---------------- EXIF / GPS ----------------

    private Meta readMeta(Uri uri, String name, long size) {
        Meta m = new Meta();
        // Android strips GPS from photos unless we ask for the original file.
        List<Uri> tries = new ArrayList<>();
        Uri orig = originalOf(uri);
        if (orig != null) tries.add(orig);
        tries.add(uri);
        for (Uri u : tries) {
            readExif(u, m);
            if (m.lat != null) break;
        }
        if (m.lat == null && canReadGallery && name != null) {
            Uri match = findInGallery(name, size);
            if (match != null) readExif(match, m);
        }
        if (m.taken == null) m.taken = fallbackDate(orig != null ? orig : uri);
        return m;
    }

    private Uri originalOf(Uri uri) {
        Uri media = null;
        try {
            if (DocumentsContract.isDocumentUri(ctx, uri)) media = MediaStore.getMediaUri(ctx, uri);
        } catch (Exception ignored) { }
        if (media == null && MediaStore.AUTHORITY.equals(uri.getAuthority())
                && uri.getPath() != null && !uri.getPath().contains("picker")) {
            media = uri;
        }
        if (media == null) return null;
        try {
            return MediaStore.setRequireOriginal(media);
        } catch (Exception e) {
            return null;
        }
    }

    private Uri findInGallery(String name, long size) {
        Uri coll = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL);
        String sel = MediaStore.Images.Media.DISPLAY_NAME + "=?" + (size > 0 ? " AND " + MediaStore.Images.Media.SIZE + "=?" : "");
        String[] args = size > 0 ? new String[]{name, Long.toString(size)} : new String[]{name};
        try (Cursor c = cr.query(coll, new String[]{MediaStore.Images.Media._ID}, sel, args, null)) {
            if (c != null && c.moveToFirst()) {
                Uri u = ContentUris.withAppendedId(coll, c.getLong(0));
                try { return MediaStore.setRequireOriginal(u); } catch (Exception e) { return u; }
            }
        } catch (Exception e) {
            Log.w(TAG, "gallery lookup failed: " + e);
        }
        return null;
    }

    private void readExif(Uri u, Meta m) {
        try (ParcelFileDescriptor pfd = cr.openFileDescriptor(u, "r")) {
            if (pfd == null) return;
            ExifInterface ex = new ExifInterface(pfd.getFileDescriptor());
            float[] ll = new float[2];
            if (ex.getLatLong(ll) && !(ll[0] == 0f && ll[1] == 0f)
                    && Math.abs(ll[0]) <= 90 && Math.abs(ll[1]) <= 180) {
                m.lat = (double) ll[0];
                m.lng = (double) ll[1];
            }
            if (!m.exifRead) {
                m.exifRead = true;
                m.orientation = ex.getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            }
            if (m.taken == null) {
                String d = ex.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL);
                if (d == null) d = ex.getAttribute(ExifInterface.TAG_DATETIME);
                m.taken = parseExifDate(d);
            }
        } catch (Exception e) {
            Log.d(TAG, "exif read failed for " + u + ": " + e);
        }
    }

    private static Long parseExifDate(String d) {
        if (d == null || d.trim().isEmpty() || d.startsWith("0000")) return null;
        try {
            Date t = new SimpleDateFormat("yyyy:MM:dd HH:mm:ss", Locale.US).parse(d.trim());
            return t == null ? null : t.getTime();
        } catch (Exception e) {
            return null;
        }
    }

    private Long fallbackDate(Uri u) {
        String[][] cols = {{MediaStore.Images.Media.DATE_TAKEN, "ms"}, {DocumentsContract.Document.COLUMN_LAST_MODIFIED, "ms"}};
        for (String[] col : cols) {
            try (Cursor c = cr.query(u, new String[]{col[0]}, null, null, null)) {
                if (c != null && c.moveToFirst() && !c.isNull(0)) {
                    long v = c.getLong(0);
                    if (v > 0) return v;
                }
            } catch (Exception ignored) { }
        }
        return null;
    }

    // ---------------- Compression ----------------

    private int[] saveCompressed(Uri uri, int orientation, String fullRel, String thumbRel, boolean webp) throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream in = cr.openInputStream(uri)) {
            BitmapFactory.decodeStream(in, null, bounds);
        }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new Exception("not an image");

        int longSide = Math.max(bounds.outWidth, bounds.outHeight);
        int sample = 1;
        while (longSide / (sample * 2) >= FULL_PX) sample *= 2;
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inSampleSize = sample;
        o.inPreferredConfig = Bitmap.Config.ARGB_8888;
        Bitmap src;
        try (InputStream in = cr.openInputStream(uri)) {
            src = BitmapFactory.decodeStream(in, null, o);
        }
        if (src == null) throw new Exception("decode failed");

        Bitmap full = transform(src, FULL_PX, orientation);
        if (full != src) src.recycle();
        Bitmap thumb = transform(full, THUMB_PX, ExifInterface.ORIENTATION_NORMAL);

        Bitmap.CompressFormat fmt = webp ? Bitmap.CompressFormat.WEBP_LOSSY : Bitmap.CompressFormat.JPEG;
        write(full, fmt, 80, fullRel);
        write(thumb, fmt, 70, thumbRel);
        int[] wh = {full.getWidth(), full.getHeight()};
        if (thumb != full) thumb.recycle();
        full.recycle();
        return wh;
    }

    /** Scales so the long side is at most maxPx and applies the EXIF rotation/flip in one pass. */
    private static Bitmap transform(Bitmap b, int maxPx, int orientation) {
        float scale = Math.min(1f, maxPx / (float) Math.max(b.getWidth(), b.getHeight()));
        Matrix mx = new Matrix();
        mx.postScale(scale, scale);
        switch (orientation) {
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: mx.postScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_180: mx.postRotate(180); break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL: mx.postScale(1, -1); break;
            case ExifInterface.ORIENTATION_TRANSPOSE: mx.postRotate(90); mx.postScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_90: mx.postRotate(90); break;
            case ExifInterface.ORIENTATION_TRANSVERSE: mx.postRotate(-90); mx.postScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_270: mx.postRotate(-90); break;
            default: break;
        }
        if (scale >= 1f && mx.isIdentity()) return b;
        return Bitmap.createBitmap(b, 0, 0, b.getWidth(), b.getHeight(), mx, true);
    }

    private void write(Bitmap b, Bitmap.CompressFormat fmt, int quality, String rel) throws Exception {
        File f = new File(ctx.getFilesDir(), rel);
        File dir = f.getParentFile();
        if (dir != null && !dir.isDirectory() && !dir.mkdirs()) throw new Exception("mkdir failed");
        try (OutputStream o = new FileOutputStream(f)) {
            if (!b.compress(fmt, quality, o)) throw new Exception("compress failed");
        }
    }
}
