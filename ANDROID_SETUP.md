# FAMS Android App Setup Guide

This guide explains how to build the signed FAMS Android APK on GitHub Actions, publish it through the FAMS web interface, and connect phones securely to your self-hosted FAMS server.

## 1. Push to an `android` Branch
1. Open the GitHub panel in AI Studio and push these changes to a new branch named `android`.
2. Every push to `android` runs the **Android APK Build** workflow to verify compilation. If signing secrets are not yet configured, it produces a downloadable debug APK artifact.

## 2. Generate a Signing Keystore (One Time)
Run this locally on a trusted computer (never commit the `.jks` file to Git):

```bash
keytool -genkeypair -v \
  -keystore fams-release.jks \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000 \
  -alias fams
```

Base64-encode the keystore for GitHub Actions:

```bash
# macOS / Linux
base64 -w 0 fams-release.jks > fams-release.b64
# macOS alternative: base64 -i fams-release.jks | tr -d '\n' > fams-release.b64
```

Keep a secure offline backup of `fams-release.jks` and its passwords — future app updates must be signed with the same key.

## 3. Add GitHub Actions Secrets
In your GitHub repository go to **Settings → Secrets and variables → Actions → New repository secret**, and add:

| Secret Name | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Contents of `fams-release.b64` |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Alias used in `keytool` (e.g. `fams`) |
| `ANDROID_KEY_PASSWORD` | Key password |

Delete `fams-release.b64` from your machine after saving the secret.

## 4. Build & Release a Signed APK
- **Tag release**: push a version tag (e.g. `git tag v1.0.0 && git push origin v1.0.0`).
- **Manual release**: go to **Actions → Android APK Build → Run workflow**, enter `version_name`, `version_code`, and enable **Publish GitHub Release**.

The workflow outputs:
- `fams-<version>.apk` (signed release APK)
- `fams-<version>.apk.sha256` (checksum)

## 5. Make the APK Downloadable in FAMS
1. Sign in to the FAMS web app as an **Admin**.
2. Open **Admin → Android App**.
3. Either:
   - Upload the downloaded `.apk` directly (stored inside the server's `storage/releases/` volume with automatic SHA-256 checksum), **or**
   - Link the `https://github.com/.../releases/...` download URL.
4. Family members can then download the active release from their **Account** screen.

## 6. Connect Phones to Your FAMS Server
1. Open the installed FAMS app and enter your HTTPS server address (for example `https://192.168.1.60:8443`).
2. Tap **Test Connection**, then **Save & Continue**.
3. The app keeps strict HTTPS certificate verification enabled. If your home server uses a self-signed certificate:
   - Export your FAMS **root CA certificate** (`.crt` or `.pem`).
   - Copy it to each Android phone.
   - Install it via **Settings → Security & privacy → More security settings → Encryption & credentials → Install a certificate → CA certificate**.
   - Re-open FAMS and tap **Test Connection**.
   *(Android lets you switch the saved server address anytime from the Login screen or Account settings.)*
