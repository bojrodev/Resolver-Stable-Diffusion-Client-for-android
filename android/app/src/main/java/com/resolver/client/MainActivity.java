package com.resolver.client;

import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.splashscreen.SplashScreenViewProvider;
import android.webkit.WebView;
import android.webkit.WebSettings;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private final Handler ui = new Handler(Looper.getMainLooper());
    // The splash screen, kept over the app until the web app has shown itself (ResolverBootPlugin).
    private SplashScreenViewProvider splashView;
    private boolean bootReady = false;
    private boolean rendererGone;
    private boolean resumed;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The app draws behind the splash screen, which goes once the app has shown itself, so no blank or half-built
        // frames show. Never longer than 4 seconds.
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        splash.setOnExitAnimationListener(view -> {
            splashView = view;
            if (bootReady) dismissSplash();
        });
        ui.postDelayed(this::onBootReady, 4000);

        discardPreviousApkBundles();
        registerPlugin(ResolverServicePlugin.class);
        registerPlugin(ResolverDevicePlugin.class);
        registerPlugin(ComfySocketPlugin.class);
        registerPlugin(ComfyVideoPlugin.class);
        registerPlugin(ResolverBootPlugin.class);
        super.onCreate(savedInstanceState);
        
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && bridge != null) {
            bridge.addWebViewListener(new com.getcapacitor.WebViewListener() {
                @Override
                public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                    rendererGone = true;
                    if (view.getParent() instanceof android.view.ViewGroup) {
                        ((android.view.ViewGroup) view.getParent()).removeView(view);
                    }
                    // BridgeActivity destroys this view on detach. Let the new page
                    // restore the queue and check existing prompt IDs on return.
                    if (detail.didCrash()) finish();
                    else if (resumed) ui.post(MainActivity.this::recoverRenderer);
                    return true;
                }
            });
        }
    }

    private void recoverRenderer() {
        if (resumed && rendererGone && !isFinishing() && !isDestroyed() && !isChangingConfigurations()) recreate();
    }

    @Override
    public void onResume() {
        super.onResume();
        resumed = true;
        if (rendererGone) ui.post(this::recoverRenderer);
    }

    // Run before BridgeActivity loads the WebView or Capgo can apply a queued bundle.
    // Previous builds disabled resetWhenUpdate, so Capgo may have no previous build
    // number. Capacitor records the APK identity independently on the first launch.
    private void discardPreviousApkBundles() {
        android.content.SharedPreferences prefs = getSharedPreferences(
            com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME, MODE_PRIVATE);
        try {
            android.content.pm.PackageInfo apk = getPackageManager().getPackageInfo(getPackageName(), 0);
            String code = Long.toString(androidx.core.content.pm.PackageInfoCompat.getLongVersionCode(apk));
            if (code.equals(prefs.getString("lastBinaryVersionCode", null))
                    && java.util.Objects.equals(apk.versionName, prefs.getString("lastBinaryVersionName", null))) {
                return;
            }
            // Only the bundle pointers. Keep WebView storage, preferences and images.
            prefs.edit().remove(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH)
                .remove("pastVersion").remove("nextVersion").apply();
        } catch (android.content.pm.PackageManager.NameNotFoundException e) {
            android.util.Log.w("Resolver", "Cannot read installed APK version", e);
        }
    }

    // Called on the main thread when the web app has shown itself (or the time limit passes).
    void onBootReady() {
        if (bootReady) return;
        bootReady = true;
        if (splashView != null) dismissSplash();
    }

    private void dismissSplash() {
        SplashScreenViewProvider view = splashView;
        splashView = null;
        // A few frames for the WebView to draw the app it has just shown.
        ui.postDelayed(view::remove, 100);
    }

    @Override
    public void onStart() {
        super.onStart();
        // Optimize WebView for background execution
        if (!rendererGone && this.bridge != null && this.bridge.getWebView() != null) {
            WebSettings settings = this.bridge.getWebView().getSettings();
            settings.setJavaScriptCanOpenWindowsAutomatically(true);
            settings.setCacheMode(WebSettings.LOAD_DEFAULT);

            // The app's background behind the page, so a reload doesn't flash black (ResolverBootPlugin.background()).
            this.bridge.getWebView().setBackgroundColor(getSharedPreferences(ResolverBootPlugin.PREFS, MODE_PRIVATE).getInt(ResolverBootPlugin.KEY_BG, 0xFF0F0518));
            // Hide the WebView's native scroll indicator (CSS cannot reach it).
            this.bridge.getWebView().setVerticalScrollBarEnabled(false);
            this.bridge.getWebView().setHorizontalScrollBarEnabled(false);
            // No overscroll stretch at the ends of the page.
            this.bridge.getWebView().setOverScrollMode(android.view.View.OVER_SCROLL_NEVER);

            // Hide From Accessibility Services, before anything can read the page (ResolverDevicePlugin).
            ResolverDevicePlugin.applyHideFromAccessibility(this.bridge.getWebView(),
                getSharedPreferences(ResolverDevicePlugin.PREFS, android.content.Context.MODE_PRIVATE).getBoolean(ResolverDevicePlugin.KEY_HIDE_A11Y, false));

            // Keep the WebView's renderer at full priority while hidden, so background jobs keep running.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                this.bridge.getWebView().setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
            }
        }
    }

    @Override
    public void onPause() {
        resumed = false;
        super.onPause();
        // CRITICAL: Force JS timers to continue running when backgrounded
        if (!rendererGone && this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().resumeTimers();
        }
    }
    
    @Override
    public void onDestroy() {
        super.onDestroy();
        // No locks to release here anymore.
    }
}
