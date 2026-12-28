package com.novariumai.app;

import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.TextView;
import androidx.activity.EdgeToEdge;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }

    // BridgeActivity calls this after inflation but before Bridge.Builder.create,
    // MessageHandler initialization, or the first application navigation.
    @Override
    protected void load() {
        try {
            View view = findViewById(com.getcapacitor.android.R.id.webview);
            String priorPath = getSharedPreferences(
                com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME, MODE_PRIVATE
            ).getString(com.getcapacitor.plugin.WebView.CAP_SERVER_PATH, null);
            // Never reuse an earlier live-update asset tree. No deletion of
            // previous app data; this pilot is for clean synthetic installs.
            if (!(view instanceof SafeCapacitorWebView) ||
                !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
                (priorPath != null && !priorPath.isEmpty())) {
                showBlocked();
                return;
            }
            super.load();
        } catch (RuntimeException blocked) {
            // If modern listener setup throws, Capacitor attempts a legacy
            // interface; SafeCapacitorWebView throws before the bridge can load.
            showBlocked();
        }
    }

    private void showBlocked() {
        View old = findViewById(com.getcapacitor.android.R.id.webview);
        if (old instanceof WebView webView) {
            try {
                webView.stopLoading();
                if (webView.getParent() instanceof ViewGroup group) group.removeView(webView);
                webView.destroy();
            } catch (RuntimeException ignored) {
                // A failed WebView is never reused; only native text is shown.
            }
        }
        TextView message = new TextView(this);
        message.setText("NovariumAI: офлайн тестът е спрян. Използвай чисто тестово устройство и актуален Android System WebView.");
        message.setGravity(Gravity.CENTER);
        message.setTextSize(18);
        message.setPadding(48, 48, 48, 48);
        setContentView(message);
    }
}
