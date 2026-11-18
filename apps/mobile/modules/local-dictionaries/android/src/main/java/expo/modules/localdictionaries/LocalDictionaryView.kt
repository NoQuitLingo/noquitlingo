package expo.modules.localdictionaries

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.webkit.*
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import expo.modules.kotlin.viewevent.EventDispatcher
import org.json.JSONObject
import java.io.ByteArrayInputStream

/** Ordinary embedded WebView: native selection, keyboard and accessibility.
 * Publisher JavaScript runs, but has no privileged app-facing bridge. HTTP
 * interception/CSP are restrictions, not a guarantee of all-channel isolation. */
class LocalDictionaryView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onDictionaryEvent by EventDispatcher()
  private val controller = DictionaryRuntime.presentation(context)
  private var page: DictionaryPage? = null
  private var web: WebView? = null
  private var pendingScroll = 0.0
  private var visible = false
  private var lastScroll = 0L
  fun setPage(raw: String?) {
    if (raw == null) { release(); return }
    var id: String? = null
    try {
      val spec = validatePage(raw); id = spec.getString("pageId")
      val old = page
      if (old?.id == id && old.installationId == spec.getString("installationId") && old.revision == spec.getString("revision") && old.documentId == spec.getString("documentId")) {
        old.spec.put("theme", spec.getJSONObject("theme"))
        val css = themeCss(spec.getJSONObject("theme"), old.preserve)
        web?.evaluateJavascript("(function(){var s=document.getElementById('ld-app-theme');if(s)s.textContent=${JSONObject.quote(css)}})()", null)
        return
      }
      release()
      page = controller.open(spec, this)
    } catch (e: Exception) {
      release()
      dispatch(JSONObject().put("type", "error").put("pageId", id).put("code", if (e is DictionaryFailure) e.code else "read-failed").toString())
    }
  }
  internal fun loaded(a: DictionaryPage) {
    if (page !== a) return
    val view = DictionaryWebView(context); web = view; visible = false
    view.setBackgroundColor(android.graphics.Color.TRANSPARENT)
    view.alpha = 0f
    view.settings.apply {
      javaScriptEnabled = true
      javaScriptCanOpenWindowsAutomatically = false; setSupportMultipleWindows(false)
      allowFileAccess = false; allowContentAccess = false
      allowFileAccessFromFileURLs = false; allowUniversalAccessFromFileURLs = false
      domStorageEnabled = false; databaseEnabled = false; setGeolocationEnabled(false)
      cacheMode = WebSettings.LOAD_NO_CACHE; mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      blockNetworkLoads = true; mediaPlaybackRequiresUserGesture = true
      if (Build.VERSION.SDK_INT >= 26) safeBrowsingEnabled = true
    }
    CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)
    view.setDownloadListener { _, _, _, _, _ -> }
    view.webChromeClient = object : WebChromeClient() {
      override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
      override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback) { callback.invoke(origin, false, false) }
      override fun onCreateWindow(view: WebView?, isDialog: Boolean, isUserGesture: Boolean, resultMsg: android.os.Message?) = false
      override fun onShowFileChooser(webView: WebView?, filePathCallback: ValueCallback<Array<Uri>>?, fileChooserParams: FileChooserParams?): Boolean { filePathCallback?.onReceiveValue(null); return true }
      override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult): Boolean { result.cancel(); return true }
      override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult): Boolean { result.cancel(); return true }
      override fun onJsPrompt(view: WebView?, url: String?, message: String?, defaultValue: String?, result: JsPromptResult): Boolean { result.cancel(); return true }
      override fun onConsoleMessage(message: ConsoleMessage?) = true // Never copy publisher content into app logs.
    }
    view.webViewClient = object : WebViewClient() {
      override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
        try {
          controller.current(a)
          val uri = request.url
          if (request.method != "GET" || uri.scheme != "https" || uri.host != Uri.parse(a.origin).host || uri.port != -1 || uri.userInfo != null) return blocked()
          if (uri.toString() == a.url) return response("text/html", controller.document(a).toByteArray(), "UTF-8")
          if (request.isForMainFrame) return blocked()
          val path = uri.path ?: return blocked()
          return response(runtimeMime(path, a.document?.scripts ?: emptySet()), controller.resource(a, path), null)
        } catch (e: Exception) {
          if (page === a && e is DictionaryFailure && e.code !in setOf("cancelled", "source-changed") && dictionaryAssetFailureType(request.url.path) != "style-error" && request.url.path != "/favicon.ico") controller.event(a, "asset-error")
          return blocked()
        }
      }
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (page !== a || !request.isForMainFrame) return true
        val uri = request.url; val raw = uri.toString()
        if (raw.substringBefore('#') == a.url && uri.fragment != null) return false
        if (!request.hasGesture()) return true
        var kind: String? = null; var value: String? = null
        if (uri.scheme == "https" && uri.host == Uri.parse(a.origin).host && uri.encodedPath.orEmpty().startsWith(a.actionPrefix)) {
          val action = uri.encodedPath!!.removePrefix(a.actionPrefix)
          kind = action.substringBefore('/'); value = Uri.decode(action.substringAfter('/', ""))
        } else if (uri.scheme in setOf("entry", "sound")) { kind = uri.scheme; value = raw.substringAfter("://", "") }
        if (value != null && value.isNotBlank() && value.toByteArray().size <= 1024 && value.none { it.code < 32 || it.code == 127 }) {
          if (kind == "entry") entryTerm(value)?.let { controller.event(a, "entry", "term", it) }
          else if (kind == "sound") controller.sound(a, value)
        }
        return true // No external navigation, intent, file, app link or form route.
      }
      override fun onPageCommitVisible(view: WebView, url: String) {
        if (page !== a || url != a.url || visible) return
        // Missing/slow publisher fonts must not hide definitions for Chromium's
        // font-block period. Keep the original fonts; show fallback text until
        // they load, without rewriting any publisher layout or class.
        view.evaluateJavascript("document.fonts.forEach(function(font){font.display='swap'})") {
          if (page === a && web === view) view.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
              if (page !== a || web !== view || visible) return
              visible = true; view.alpha = 1f; restoreScroll(pendingScroll)
              controller.event(a, "ready")
            }
          })
        }
      }
      override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) controller.event(a, "error", "code", "read-failed")
      }
      override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        if (page === a) { dispatch(JSONObject().put("pageId", a.id).put("type", "error").put("code", "read-failed").toString()); release() }
        return true
      }
    }
    fun publishScroll() {
      if (visible && page === a) {
        lastScroll = SystemClock.uptimeMillis()
        controller.event(a, "scroll", "offset", view.scrollY / resources.displayMetrics.density.toDouble())
      }
    }
    view.setOnScrollChangeListener { _, _, _, _, _ ->
      if (SystemClock.uptimeMillis() - lastScroll >= 100) publishScroll()
    }
    view.onScrollFinished = ::publishScroll
    addView(view, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    view.loadUrl(a.url)
  }
  private fun response(mime: String, bytes: ByteArray, encoding: String?) = WebResourceResponse(mime, encoding, 200, "OK", mapOf(
    "Cache-Control" to "no-store", "Referrer-Policy" to "no-referrer", "X-Content-Type-Options" to "nosniff",
    "Content-Security-Policy" to "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'"
  ), ByteArrayInputStream(bytes))
  private fun blocked() = WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0)))
  fun restoreScroll(offset: Double) {
    if (!offset.isFinite() || offset !in 0.0..33554432.0) return
    pendingScroll = offset
    if (visible) web?.scrollTo(0, (offset * resources.displayMetrics.density).toInt())
  }
  internal fun retired(a: DictionaryPage) {
    if (page !== a) return
    dispatch(JSONObject().put("pageId", a.id).put("type", "retired").toString())
    release()
  }
  internal fun dispatch(message: String) { onDictionaryEvent(mapOf("message" to message)) }
  private fun release() {
    val a = page; page = null; visible = false
    if (a != null) controller.close(a)
    web?.let { view -> view.stopLoading(); removeView(view); view.destroy() }
    web = null
  }
  fun destroyPage() { release() }
  override fun onDetachedFromWindow() {
    // A retained Expo view must never return as an empty, apparently ready page.
    // The React popup closes on retirement and a subsequent open is a fresh page.
    page?.let { retired(it) }
    super.onDetachedFromWindow()
  }
}
