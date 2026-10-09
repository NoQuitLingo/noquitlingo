package expo.modules.localdictionaries

import android.content.Context
import android.net.Uri
import android.os.Build
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.PermissionRequest
import android.webkit.GeolocationPermissions
import android.webkit.ValueCallback
import android.webkit.CookieManager
import android.webkit.JsResult
import android.webkit.JsPromptResult
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import expo.modules.kotlin.viewevent.EventDispatcher
import org.json.JSONObject
import java.io.ByteArrayInputStream

/** Separate deny-by-default surface, not a fork of every app WebView. Only the
 * packaged bridge executes; enabling JS here never permits publisher scripts. */
class LocalDictionaryView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onDictionaryEvent by EventDispatcher()
  private val controller = DictionaryRuntime.presentation(context)
  private var web: WebView? = null
  private var currentId: String? = null
  private var currentCapability: String? = null
  @Volatile private var warned = false
  private var pendingScroll = 0.0
  fun setPresentation(raw: String?) {
    if (raw == null) { release(); return }
    try {
      val spec = JSONObject(raw); exact(spec, setOf("presentationId", "capability"))
      val a = controller.lease(spec.getString("presentationId"), spec.getString("capability"))
      if (currentId == a.id && currentCapability == a.capability && web != null) return
      release(); controller.bind(a, this)
      currentId = a.id; currentCapability = a.capability; warned = false
      if (!BuildConfig.LINKED_DICTIONARIES_ENABLED || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) fail("unsupported")
      val view = WebView(context); web = view
      view.settings.apply {
        javaScriptEnabled = true
        javaScriptCanOpenWindowsAutomatically = false
        setSupportMultipleWindows(false)
        allowFileAccess = false; allowContentAccess = false
        allowFileAccessFromFileURLs = false; allowUniversalAccessFromFileURLs = false
        domStorageEnabled = false; databaseEnabled = false
        setGeolocationEnabled(false); cacheMode = WebSettings.LOAD_NO_CACHE
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        blockNetworkLoads = true
        mediaPlaybackRequiresUserGesture = true
        if (Build.VERSION.SDK_INT >= 26) safeBrowsingEnabled = true
      }
      CookieManager.getInstance().setAcceptThirdPartyCookies(view, false) // never alter global cookies/data
      view.setDownloadListener { _, _, _, _, _ -> warn(a) }
      view.webChromeClient = object : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
        override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback) { callback.invoke(origin, false, false) }
        override fun onCreateWindow(view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message?) = false
        override fun onShowFileChooser(webView: WebView?, filePathCallback: ValueCallback<Array<Uri>>?, fileChooserParams: FileChooserParams?): Boolean { filePathCallback?.onReceiveValue(null); return true }
        override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult): Boolean { result.cancel(); return true }
        override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult): Boolean { result.cancel(); return true }
        override fun onJsPrompt(view: WebView?, url: String?, message: String?, defaultValue: String?, result: JsPromptResult): Boolean { result.cancel(); return true }
        override fun onConsoleMessage(consoleMessage: android.webkit.ConsoleMessage?) = true // no source content in logs
      }
      WebViewCompat.addWebMessageListener(view, "LumoraDictionaryNative", setOf("https://appassets.androidplatform.net")) { _, message, origin, isMainFrame, _ ->
        if (isMainFrame && origin.scheme == "https" && origin.host == "appassets.androidplatform.net" && message.type == androidx.webkit.WebMessageCompat.TYPE_STRING) {
          viewerEvent(message.data ?: "", a.id, a.capability)?.let { controller.event(a, it) }
        }
      }
      val loader = WebViewAssetLoader.Builder().addPathHandler("/dictionary/") { path ->
        try {
          val active = controller.lease(a.id, a.capability)
          val prefix = "${active.id}/${active.capability}/"
          if (!path.startsWith(prefix)) blocked() else {
            val suffix = path.removePrefix(prefix)
            if (suffix == "document") response("text/html", controller.document(active).toByteArray(), "utf-8")
            else if (Regex("^asset/a[0-9]{1,3}$").matches(suffix)) {
              val (bytes, info) = controller.loadAsset(active, suffix.removePrefix("asset/")); response(info.mime, bytes, null)
            } else { warn(a); blocked() }
          }
        } catch (_: Exception) { warn(a); blocked() }
      }.build()
      view.webViewClient = object : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest): WebResourceResponse {
          val u = request.url
          if (request.method != "GET" || u.scheme != "https" || u.host != "appassets.androidplatform.net" || u.port !in setOf(-1, 443) || u.userInfo != null || u.query != null) { warn(a); return blocked() }
          // Never return null: unknown paths/origins must not reach the network.
          return loader.shouldInterceptRequest(u) ?: run { warn(a); blocked() }
        }
        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest): Boolean = true // bridge owns every action; initial load is host-owned
        override fun onReceivedSslError(view: WebView?, handler: android.webkit.SslErrorHandler, error: android.net.http.SslError?) { handler.cancel() }
      }
      addView(view, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
      view.loadUrl(a.url) // no auth headers, cookies, filesystem/content URLs or fallback fetch
    } catch (_: Exception) { release(); dispatch(JSONObject().put("type", "unavailable").put("code", "read-failed").toString()) }
  }
  private fun response(mime: String, bytes: ByteArray, encoding: String?) = WebResourceResponse(mime, encoding, 200, "OK", mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff", "Access-Control-Allow-Origin" to "*", "Referrer-Policy" to "no-referrer"), ByteArrayInputStream(bytes))
  private fun blocked() = WebResourceResponse("text/plain", "utf-8", 403, "Blocked", mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"), ByteArrayInputStream(ByteArray(0)))
  private fun warn(a: PresentationLease) { if (!warned) { warned = true; controller.assetFailure(a) } }
  internal fun dispatch(message: String) {
    if (runCatching { JSONObject(message).optString("type") }.getOrNull() == "ready") restoreScroll(pendingScroll)
    onDictionaryEvent(mapOf("message" to message))
  }
  internal fun updateTheme(css: String, preserve: Boolean) {
    val id = currentId ?: return; val capability = currentCapability ?: return
    val message = JSONObject().put("type", "theme").put("presentationId", id).put("capability", capability).put("css", css).put("preserveColors", preserve)
    web?.evaluateJavascript("window.postMessage($message, '*')", null)
  }
  fun restoreScroll(value: Double) {
    if (!value.isFinite() || value !in 0.0..33554432.0) return
    pendingScroll = value
    val id = currentId ?: return; val capability = currentCapability ?: return
    val message = JSONObject().put("type", "restore-scroll").put("presentationId", id).put("capability", capability).put("value", value)
    web?.evaluateJavascript("window.postMessage($message, '*')", null)
  }
  internal fun handedOff(id: String) { if (currentId == id) release() }
  internal fun retired(id: String) { if (currentId == id) { dispatch(JSONObject().put("type", "retired").put("presentationId", id).put("capability", currentCapability).toString()); release() } }
  private fun release() {
    val id = currentId; currentId = null; currentCapability = null
    val view = web; web = null
    if (id != null) controller.detach(id, this)
    if (view != null) { view.stopLoading(); removeView(view); view.destroy() }
  }
  override fun onDetachedFromWindow() { release(); super.onDetachedFromWindow() }
}
