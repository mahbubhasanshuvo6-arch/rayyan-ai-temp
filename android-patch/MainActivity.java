package com.rayyanai.app;

import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

/**
 * Rayyan AI — Android MainActivity (Capacitor).
 *
 * Purpose: allow the backend-managed session cookie to be stored in THIS
 * app's WebView only. The session cookie (__Host-rayyan_session) is set by
 * https://yykeusyzjmdguimyztkj.supabase.co, which is a THIRD-PARTY site
 * relative to the app origin (https://localhost on Android). Android
 * WebView blocks third-party cookies by DEFAULT for apps targeting
 * Lollipop (API 21) or later, so without this call the login response's
 * Set-Cookie is rejected and the session cookie is never stored — login
 * would not persist across app restarts.
 *
 * Scope (safe, minimal):
 *   - CookieManager.setAcceptThirdPartyCookies() takes a SPECIFIC WebView
 *     instance. This call passes ONLY this app's Capacitor Bridge WebView
 *     (getBridge().getWebView()). It does NOT change the cookie policy for
 *     any other app, any other WebView on the device, or the system browser.
 *   - It does NOT set a global cookie policy, does NOT enable cookies for
 *     file:// URLs, and does NOT touch CookieManager.setAcceptCookie()
 *     (first-party cookies were already accepted by default).
 *   - It is called once, in onCreate, after super.onCreate() has created
 *     the Bridge and its WebView.
 *
 * Fail-fast: if the Bridge or its WebView is null in onCreate, this throws
 * an IllegalStateException instead of silently skipping. A silent skip
 * would leave login persistence broken with no visible error.
 *
 * This alone is NOT enough for the session to work. The cookie must ALSO be
 * SameSite=None; Secure (see supabase/functions/session-manager/index.ts):
 * even with third-party cookies accepted, a SameSite=Lax cookie is never
 * sent on a cross-site fetch, so the Refresh POST would arrive without the
 * cookie. Both changes are required together.
 *
 * Placement: this file belongs at
 *   android/app/src/main/java/com/rayyanai/app/MainActivity.java
 * in the Android platform project (created by `npx cap add android`).
 * `npx cap sync android` copies web assets only and does NOT overwrite
 * this file. Do NOT commit a partial android/ folder (only this file) —
 * the APK workflow treats an android/ folder without AndroidManifest.xml
 * and gradlew as incomplete and fails. Either commit the FULL android/
 * platform with this file, or add a workflow step that copies this file
 * into place after `cap add android` (the workflow file itself can only be
 * edited on the GitHub website — the API returns 403 for workflow files).
 */
public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Allow third-party cookies ONLY for this app's WebView.
        // FAIL FAST: if the Bridge or its WebView is null, throw an
        // IllegalStateException instead of silently skipping. A silent skip
        // would leave login persistence broken with no visible error; an
        // explicit failure makes the problem obvious at startup.
        if (getBridge() == null) {
            throw new IllegalStateException("Rayyan AI MainActivity: Bridge is null — cannot enable third-party cookies. Login persistence will fail.");
        }
        WebView webView = getBridge().getWebView();
        if (webView == null) {
            throw new IllegalStateException("Rayyan AI MainActivity: Bridge WebView is null — cannot enable third-party cookies. Login persistence will fail.");
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
    }
}
