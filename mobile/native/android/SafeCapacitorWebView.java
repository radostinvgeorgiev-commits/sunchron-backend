package com.novariumai.app;

import android.content.Context;
import android.net.Uri;
import android.util.AttributeSet;
import com.getcapacitor.CapacitorWebView;
import java.util.Map;

/**
 * Internal offline-only pilot. Never expose a legacy JavaScript interface or
 * allow a programmatic navigation outside the bundled local origin.
 */
public final class SafeCapacitorWebView extends CapacitorWebView {
    public SafeCapacitorWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    public void addJavascriptInterface(Object object, String name) {
        // MessageHandler's catch/fallback must not succeed, even if a WebView
        // claimed WEB_MESSAGE_LISTENER support and its setup then failed.
        throw new SecurityException("Legacy Android JavaScript interfaces are disabled");
    }

    private static void requireLocal(String url) {
        Uri uri = Uri.parse(url);
        if (!"https".equals(uri.getScheme()) || !"localhost".equals(uri.getHost()) ||
            uri.getPort() != -1 || uri.getUserInfo() != null) {
            throw new SecurityException("Only the bundled offline origin is allowed");
        }
    }

    @Override
    public void loadUrl(String url) {
        requireLocal(url);
        super.loadUrl(url);
    }

    @Override
    public void loadUrl(String url, Map<String, String> additionalHttpHeaders) {
        requireLocal(url);
        super.loadUrl(url, additionalHttpHeaders);
    }
}
