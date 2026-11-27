# Sentisphere v1.0

Your travel photos on a globe, for Android 10 and newer.

## What it does
- **Add photos** with the **+** button, or share them from your Gallery to Sentisphere. The app reads each photo's GPS and date, finds the nearest town offline, and pins it on the map.
- **Compression:** photos are saved at up to 1600px (WebP on Android 11+, JPEG on Android 10), roughly 150–300 KB each, plus a small thumbnail. Your originals in the gallery are never changed.
- **Left menu:** Country (count) › City (count). Tap a country to zoom to it, tap a city to zoom in and open its photos. The eye icon shows or hides each one on the map.
- **Unsorted:** photos with no location (screenshots, WhatsApp saves) go here. Tap Select, pick the photos, then tap **Assign location**. You can search any town (works offline) or tap a spot on the map. **Change location** in the photo viewer fixes a single photo.
- **Video links:** paste a Google Drive (or YouTube) link to a place. It plays inside the app. In Drive, set sharing to "Anyone with the link". The thumbnail is saved so it shows offline.
- **Globe or flat** toggle (top right). Map tiles come from OpenFreeMap. With no internet, a simple offline world outline is shown instead.

## Build the APK on GitHub (no install needed)
1. Create a new GitHub repository named `Sentisphere`.
2. Upload this folder's contents, including the hidden `.github` folder.
3. Open the **Actions** tab. The "Build APK" workflow runs on its own and takes about 3–5 minutes.
4. Open the finished run and download **Sentisphere-apk**. It's a zip that contains `Sentisphere-v1.0.apk`.

Or open the folder in Android Studio and choose Build › Build APK(s).

## Permissions
- **Photos and videos:** needed so the app can read the GPS location Android hides from apps by default. If you deny it, photos still import but go to Unsorted.
- **Internet:** for map tiles and Drive video previews only. Nothing is uploaded.

## Where data lives
Everything is stored in the app's private storage: photos, thumbnails and `data.json`. Uninstalling the app or clearing its storage deletes them. Backup/export is planned for a later version.

## Credits
MapLibre GL JS (BSD-3-Clause) · OpenFreeMap tiles · © OpenMapTiles © OpenStreetMap contributors (ODbL) · GeoNames city data (CC BY 4.0) via all-the-cities (MIT) · i18n-iso-countries (MIT) · Natural Earth (public domain) via world-atlas (ISC)
