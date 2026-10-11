// Synthetic local publisher fixture; no dictionary files or network broker.
package com.lumoralingo.dictionarypopupspike;
import android.app.Service;
import android.content.Intent;
import android.hardware.display.DisplayManager;
import android.os.*;
import android.view.*;
import android.webkit.*;
import android.system.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

public final class PopupSpikeService extends Service {
  WebView web; SurfaceControlViewHost host; String lease, origin; Messenger reply;
  final Messenger inbox = new Messenger(new Handler(Looper.getMainLooper(), message -> {
    if (message.what == 1) open(message);
    else if (Objects.equals(lease, message.getData().getString("lease"))) {
      if (message.what == 3) { release(); send(4, new Bundle()); }
      if (message.what == 5 && host != null) host.relayout(message.getData().getInt("width"), message.getData().getInt("height"));
    }
    return true;
  }));
  @Override public IBinder onBind(Intent intent) { return inbox.getBinder(); }
  void emit(String value) { PopupSpikePackage.log("remote", "lease=" + lease + " " + value); Bundle b = new Bundle(); b.putString("message", value); send(6,b); }
  void send(int what, Bundle b) { try { b.putString("lease", lease); Message message = Message.obtain(null, what); message.setData(b); if(reply != null) reply.send(message); } catch (Exception ignored) {} }
  void open(Message message) {
    release(); Bundle b = message.getData(); lease = b.getString("lease"); reply = message.replyTo;
    origin = "https://127.0.0.1:" + b.getInt("port");
    for (int family : new int[]{OsConstants.AF_INET, OsConstants.AF_INET6}) for (int type : new int[]{OsConstants.SOCK_STREAM, OsConstants.SOCK_DGRAM}) {
      try { java.io.FileDescriptor fd = Os.socket(family, type, 0); Os.close(fd); emit("SOCKET_ALLOWED family="+family+" type="+type); }
      catch (ErrnoException e) { emit("socketDenied family="+family+" type="+type+" errno="+e.errno); }
    }
    try {
      Display display = getSystemService(DisplayManager.class).getDisplay(b.getInt("display"));
      host = new SurfaceControlViewHost(this, display, b.getBinder("hostToken"));
      web = new WebView(createDisplayContext(display)); web.setBackgroundColor(0xffeeeeee);
      WebSettings settings = web.getSettings();
      settings.setJavaScriptEnabled(true); settings.setAllowFileAccess(false); settings.setAllowContentAccess(false); settings.setBlockNetworkLoads(true); settings.setDomStorageEnabled(false); settings.setDatabaseEnabled(false); settings.setGeolocationEnabled(false); settings.setJavaScriptCanOpenWindowsAutomatically(false); settings.setSupportMultipleWindows(false); settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW); settings.setMediaPlaybackRequiresUserGesture(true); settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
      web.setWebChromeClient(new WebChromeClient() {
        @Override public void onPermissionRequest(PermissionRequest request) { request.deny(); }
        @Override public boolean onConsoleMessage(ConsoleMessage message) { if (message.message().startsWith("SPIKE:")) {
          emit(message.message());
          // Explicit synthetic hostile-host scenario. Not a production bridge.
          if (message.message().equals("SPIKE:hang-host")) new Handler(Looper.getMainLooper()).post(() -> { while(true) {} });
        } return true; }
      });
      web.setWebViewClient(new WebViewClient() {
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) { return resource(request); }
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) { return true; }
        @Override public void onPageFinished(WebView view, String url) { view.postVisualStateCallback(0, new WebView.VisualStateCallback() { public void onComplete(long id) { emit("visualReady"); } }); }
        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) { emit("rendererGone"); release(); return true; }
      });
      host.setView(web, b.getInt("width"), b.getInt("height"));
      Bundle result = new Bundle(); result.putInt("pid", android.os.Process.myPid()); result.putParcelable("surface", host.getSurfacePackage()); send(2, result);
      web.loadUrl(origin + "/entry.html"); emit("provider="+WebView.getCurrentWebViewPackage().versionName);
    } catch (Exception e) { emit("openError="+e); release(); }
  }
  WebResourceResponse resource(WebResourceRequest request) {
    if (!request.getMethod().equals("GET") || !request.getUrl().toString().startsWith(origin+"/")) return response("text/plain", "denied", 403);
    switch (request.getUrl().getPath()) {
      case "/entry.html": return response("text/html", document(), 200);
      case "/script.ini": return response("text/javascript", "window.localScript=true;console.log('SPIKE:local-script');", 200);
      case "/data.json": return response("application/json", "{\"local\":true}", 200);
      default: return response("text/plain", "missing", 404);
    }
  }
  WebResourceResponse response(String mime, String text, int status) {
    Map<String,String> headers = new HashMap<>(); headers.put("Cache-Control","no-store"); headers.put("X-Content-Type-Options","nosniff");
    headers.put("Connection-Allowlist", "(response-origin); redirects=block; webrtc=block");
    headers.put("Content-Security-Policy", "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; media-src 'self' blob:; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
    return new WebResourceResponse(mime,"utf-8",status,status==200?"OK":"Unavailable",headers,new ByteArrayInputStream(text.getBytes(StandardCharsets.UTF_8)));
  }
  String document() {
    return "<!doctype html><meta name='viewport' content='width=device-width,initial-scale=1'><style>body{margin:0;padding:12px;background:#eee;color:#111;font:16px sans-serif}button{font:inherit;margin:6px;padding:12px}canvas{border:1px solid #777}input{width:95%}.space{height:900px}</style><script src='script.ini'></script><h3>Offline publisher fixture</h3><button id='expand' onclick=\"document.querySelector('#translation').hidden=false;console.log('SPIKE:expanded')\">Expand explanation</button><p id='translation' hidden>Translation revealed.</p><p>Select this dictionary text.</p><button onclick=\"const c=document.querySelector('canvas').getContext('2d');c.fillRect(0,0,70,25);console.log('SPIKE:chart')\">Trends of apple</button><canvas width='150' height='50'></canvas><input type='range' min='0' max='10' aria-label='Year range' oninput=\"console.log('SPIKE:range:'+this.value)\"><button onclick=\"window.audio=new AudioContext();let o=audio.createOscillator(),g=audio.createGain();g.gain.value=.01;o.connect(g).connect(audio.destination);o.start();audio.resume();console.log('SPIKE:audio')\">Play audio</button><button onclick=\"console.log('SPIKE:hang-script');while(true){}\">Hang script</button><button onclick=\"console.log('SPIKE:hang-host')\">Hang host</button><input aria-label='Dictionary note' placeholder='Keyboard focus test'><div class='space'>Scroll down to the end.</div><p>Dictionary end</p><script>fetch('data.json').then(r=>r.json()).then(x=>console.log('SPIKE:local-fetch:'+x.local));try{window.ws=new WebSocket('"+origin.replace("https:","wss:")+"/socket')}catch{}try{window.wt=new WebTransport('"+origin+"/transport');wt.ready.catch(()=>{});wt.closed.catch(()=>{})}catch{}</script>";
  }
  void release() { if(web!=null){ web.stopLoading(); web.destroy(); web=null; } if(host!=null){ host.release(); host=null; } }
  @Override public void onDestroy() { release(); super.onDestroy(); }
}
