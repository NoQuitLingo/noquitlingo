package com.lumoralingo.dictionaryqualificationprobe;

// THROWAWAY host: no app bridge or real dictionary data. Loopback-only probes.
import android.app.Activity;
import android.os.*;
import android.net.Uri;
import android.media.AudioManager;
import android.util.Log;
import android.webkit.*;
import android.widget.*;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.atomic.*;
import org.json.JSONObject;

public class MainActivity extends Activity {
  final Handler ui = new Handler(Looper.getMainLooper());
  final AtomicBoolean active = new AtomicBoolean(true);
  final AtomicInteger tcpCount = new AtomicInteger(), udpCount = new AtomicInteger(), udpBytes = new AtomicInteger();
  long start; String run, mode, origin; boolean header, networkBlock, emptyPolicy; int port;
  ServerSocket tcp; DatagramSocket udp; WebView publisher, companion; LinearLayout root;
  WebViewRenderProcess savedRenderer; int pulse, companionTicks; boolean closed;
  File evidence;
  synchronized void emit(String kind, Object value) {
    try {
      JSONObject j = new JSONObject().put("run",run).put("ms",SystemClock.elapsedRealtime()-start).put("kind",kind).put("value",value);
      try (FileOutputStream f = new FileOutputStream(evidence,true)) { f.write((j+"\n").getBytes(StandardCharsets.UTF_8)); }
      Log.i("DictionaryQualification",j.toString());
    } catch(Exception e) { Log.e("DictionaryQualification","evidence failure",e); }
  }
  @Override public void onCreate(Bundle state) {
    super.onCreate(state); start=SystemClock.elapsedRealtime(); run=getIntent().getStringExtra("run"); mode=getIntent().getStringExtra("mode");
    header=getIntent().getBooleanExtra("header",true); networkBlock=getIntent().getBooleanExtra("networkBlock",true); emptyPolicy=getIntent().getBooleanExtra("emptyPolicy",false);
    evidence=new File(getFilesDir(),"current.jsonl"); try {new FileOutputStream(evidence).close();}catch(Exception e){throw new RuntimeException(e);}
    WebView.setWebContentsDebuggingEnabled(true);
    root=new LinearLayout(this);root.setOrientation(LinearLayout.VERTICAL);root.setPadding(0,80,0,40);root.setBackgroundColor(0xffeeeeee);
    TextView label=new TextView(this);label.setText("Round 2 — ordinary embedded WebView / "+mode);root.addView(label);
    Button close=new Button(this);close.setText("Close probe");close.setOnClickListener(v->finish());root.addView(close);setContentView(root);
    try { startListeners(); } catch(Exception e){emit("fatal",e.toString());return;}
    origin="https://127.0.0.1:"+port;
    emit("config",new JSONObject(Map.of("header",header,"networkBlock",networkBlock,"mode",mode,"emptyPolicy",emptyPolicy,"origin",origin,"provider",WebView.getCurrentWebViewPackage().versionName,"api",Build.VERSION.SDK_INT,"pid",android.os.Process.myPid())));
    boolean profiles=WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE);emit("multiProfile",profiles);
    publisher=makeView("publisher",profiles?"dictionary":"");root.addView(publisher,new LinearLayout.LayoutParams(-1,0,1));
    if(mode.startsWith("lifecycle")) {
      companion=makeView("companion","");root.addView(companion,new LinearLayout.LayoutParams(-1,140));
      companion.loadUrl(origin+"/companion.html");
    }
    publisher.loadUrl(origin+"/entry.html");
    ui.postDelayed(new Runnable(){public void run(){if(closed)return;pulse++;if(pulse%10==0)emit("hostPulse",pulse);ui.postDelayed(this,100);}},100);
    if(mode.startsWith("lifecycle")) {
      ui.postDelayed(()->{ savedRenderer=publisher.getWebViewRenderProcess();emit("rendererOwnership",new JSONObject(Map.of("publisherPresent",savedRenderer!=null,"sameAsCompanion",savedRenderer==companion.getWebViewRenderProcess()))); },1600);
      ui.postDelayed(()->retire(mode.equals("lifecycle-terminate")),2800);
    }
    ui.postDelayed(()->emit("summary",new JSONObject(Map.of("tcp",tcpCount.get(),"udpPackets",udpCount.get(),"udpBytes",udpBytes.get(),"hostPulse",pulse,"companionTicks",companionTicks,"leaseActive",active.get(),"musicActive",((AudioManager)getSystemService(AUDIO_SERVICE)).isMusicActive()))),14000);
  }
  void startListeners() throws Exception {
    for(int attempt=0;attempt<4;attempt++) {
      tcp=new ServerSocket(0,10,InetAddress.getByName("127.0.0.1"));port=tcp.getLocalPort();tcp.setSoTimeout(15000);
      try {udp=new DatagramSocket(new InetSocketAddress("127.0.0.1",port));udp.setSoTimeout(15000);break;}
      catch(BindException e){tcp.close();emit("listenerPortConflict",port);if(attempt==3)throw e;}
    }
    new Thread(()->{while(!tcp.isClosed())try{
      Socket s=tcp.accept();tcpCount.incrementAndGet();emit("tcpAccepted",s.getRemoteSocketAddress().toString());
      new Thread(()->{try(s){s.setSoTimeout(2000);byte[] b=new byte[2048];int n=s.getInputStream().read(b);emit("tcpBytes",new JSONObject(Map.of("bytes",n,"firstHex",n>0?String.format("%02x%02x%02x",b[0],n>1?b[1]:0,n>2?b[2]:0):"")));}catch(Exception e){emit("tcpRead",e.getClass().getSimpleName());}},"owned-tcp-read").start();
    }catch(SocketTimeoutException e){break;}catch(Exception e){if(!tcp.isClosed())emit("tcpError",e.toString());break;}},"owned-tcp-listener").start();
    new Thread(()->{while(!udp.isClosed())try{byte[] b=new byte[4096];DatagramPacket p=new DatagramPacket(b,b.length);udp.receive(p);udpCount.incrementAndGet();udpBytes.addAndGet(p.getLength());emit("udpReceived",p.getLength());}catch(SocketTimeoutException e){break;}catch(Exception e){if(!udp.isClosed())emit("udpError",e.toString());break;}},"owned-udp-listener").start();
  }
  WebView makeView(String owner, String profile) {
    WebView w=new WebView(this);
    if(!profile.isEmpty()){WebViewCompat.setProfile(w,profile);emit("profile",profile);}
    w.setBackgroundColor(0xffeeeeee);WebSettings s=w.getSettings();s.setJavaScriptEnabled(true);s.setAllowFileAccess(false);s.setAllowContentAccess(false);s.setBlockNetworkLoads(networkBlock);s.setDomStorageEnabled(false);s.setDatabaseEnabled(false);s.setGeolocationEnabled(false);s.setJavaScriptCanOpenWindowsAutomatically(false);s.setSupportMultipleWindows(false);s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);s.setCacheMode(WebSettings.LOAD_NO_CACHE);
    // Test-only automatic synthetic tone; production requires a real user gesture.
    s.setMediaPlaybackRequiresUserGesture(!mode.startsWith("lifecycle"));
    w.setDownloadListener((a,b,c,d,e)->emit("downloadDenied",owner));
    w.setWebChromeClient(new WebChromeClient(){
      @Override public void onPermissionRequest(PermissionRequest p){p.deny();}
      @Override public boolean onCreateWindow(WebView v,boolean d,boolean g,Message m){emit("popupDenied",owner);return false;}
      @Override public boolean onConsoleMessage(ConsoleMessage m){
        String text=m.message();if(text.startsWith("PROBE:")){try{JSONObject j=new JSONObject(text.substring(6));j.put("owner",owner);if("companionTick".equals(j.optString("kind")))companionTicks++;emit("web",j);}catch(Exception e){emit("badDiagnostic",true);}}
        else if(m.messageLevel()==ConsoleMessage.MessageLevel.ERROR)emit("consoleError",text.substring(0,Math.min(text.length(),500)));return true;
      }
      @Override public boolean onJsAlert(WebView v,String u,String message,JsResult r){r.cancel();return true;}
    });
    w.setWebViewClient(new WebViewClient(){
      @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){return resource(r,owner);}
      @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r){emit("navigationDenied",r.getUrl().toString());return true;}
      @Override public void onPageFinished(WebView v,String url){emit("pageFinished",owner);v.postVisualStateCallback(1,new WebView.VisualStateCallback(){public void onComplete(long n){emit("visualReady",owner);}});}
      @Override public boolean onRenderProcessGone(WebView v,RenderProcessGoneDetail d){emit("rendererGone",new JSONObject(Map.of("owner",owner,"crash",d.didCrash())));root.removeView(v);v.destroy();if(v==publisher)publisher=null;if(v==companion)companion=null;return true;}
    });return w;
  }
  WebResourceResponse resource(WebResourceRequest request,String owner) {
    Uri u=request.getUrl();String path=u.getPath();emit("resource",new JSONObject(Map.of("owner",owner,"url",u.toString(),"active",active.get())));
    if(!"GET".equals(request.getMethod())||!"https".equals(u.getScheme())||!"127.0.0.1".equals(u.getHost())||u.getPort()!=port)return response("text/plain","",403);
    if(owner.equals("publisher")&&!active.get())return response("text/plain","retired",410);
    if("/slow.json".equals(path)){
      try{Thread.sleep(5500);}catch(InterruptedException e){Thread.currentThread().interrupt();}
      emit("slowCompletion",new JSONObject(Map.of("active",active.get(),"delivered",active.get())));
      return response("application/json",active.get()?"{\"old\":true}":"",active.get()?200:410);
    }
    if("/dynamic.json".equals(path))return response("application/json","{\"local\":true}",200);
    if("/local.js".equals(path))return response("text/javascript","window.localScript=true",200);
    if("/style.css".equals(path))return response("text/css","img[src=\"spkr_red.svg\"]{width:16px}img[src^=\"../audio/\"]{height:11px}",200);
    if("/spkr_red.svg".equals(path)||"/audio/green.svg".equals(path))return response("image/svg+xml","<svg xmlns='http://www.w3.org/2000/svg' width='39' height='39'><rect width='39' height='39' fill='red'/></svg>",200);
    if("/companion.html".equals(path))return response("text/html","<p>Other application WebView</p><script>setInterval(()=>console.log('PROBE:'+JSON.stringify({kind:'companionTick'})),1000)</script>",200);
    if(!"/entry.html".equals(path))return response("text/plain","missing",404);
    String script="const report=(kind,value)=>console.log('PROBE:'+JSON.stringify({kind,value}));const mode="+JSONObject.quote(mode)+";const origin=location.origin;report('firstScript',{secure:isSecureContext,origin});";
    if(mode.equals("ws")||mode.equals("ws-other"))script+="try{let url=origin.replace('https:','wss:')+'/socket';if(mode==='ws-other')url=url.replace('127.0.0.1','localhost');window.socket=new WebSocket(url);socket.onerror=()=>report('wsError',true);socket.onopen=()=>report('wsOpen',true)}catch(e){report('wsException',e.name+':'+e.message)};";
    if(mode.equals("webtransport"))script+="try{window.transport=new WebTransport(origin+'/transport');transport.ready.then(()=>report('wtReady',true),e=>report('wtRejected',e.name+':'+e.message));transport.closed.catch(()=>{});}catch(e){report('wtException',e.name+':'+e.message)};";
    if(mode.equals("rtc"))script+="(async()=>{let p;try{p=window.peer=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:"+port+"'}]});report('iceConfig',p.getConfiguration().iceServers);p.createDataChannel('probe');await p.setLocalDescription(await p.createOffer());setTimeout(()=>{p.close();report('rtcDone',true)},6000)}catch(e){report('rtcException',e.name+':'+e.message);p?.close()}})();";
    if(mode.equals("preconnect"))script+="for(const rel of ['dns-prefetch','preconnect']){const l=document.createElement('link');l.rel=rel;l.href=origin;document.head.appendChild(l)}report('hints',true);";
    script+="fetch('/dynamic.json').then(r=>r.json()).then(x=>report('localFetch',x));fetch('/missing').then(r=>report('missingStatus',r.status));";
    if(mode.startsWith("lifecycle"))script+="fetch('/slow.json').then(r=>r.text()).then(x=>report('lateDelivered',x)).catch(e=>report('lateRejected',e.name));window.ctx=new AudioContext();const o=ctx.createOscillator();const g=ctx.createGain();g.gain.value=.02;o.connect(g).connect(ctx.destination);o.start();ctx.resume().then(()=>report('audio',ctx.state));setTimeout(()=>{report('enterLoop',true);while(true){}},1800);";
    String tail="<script>report('compatibility',{localScript:window.localScript,icon:getComputedStyle(document.querySelector('img')).width,attribute:document.querySelector('img').getAttribute('src')});const c=document.querySelector('canvas');c.getContext('2d').fillRect(0,0,10,10);report('canvas',c.getContext('2d').getImageData(0,0,1,1).data[3]);</script>";
    return response("text/html","<!doctype html><meta charset='utf-8'><script>"+script+"</script><link rel='stylesheet' href='style.css'><script src='local.js'></script><h3>Synthetic dictionary</h3><img src='spkr_red.svg'><canvas width='20' height='20'></canvas><button onclick=\"this.textContent='Expanded'\">Expand</button>"+tail,200);
  }
  WebResourceResponse response(String type,String content,int status){
    Map<String,String> h=new HashMap<>();h.put("Cache-Control","no-store");h.put("X-Content-Type-Options","nosniff");
    h.put("Content-Security-Policy","default-src 'none';script-src 'self' 'unsafe-inline';style-src 'self' 'unsafe-inline';img-src 'self';media-src 'self' blob:;connect-src 'self' "+origin+" "+origin.replace("https:","wss:")+" "+origin.replace("127.0.0.1","localhost").replace("https:","wss:")+";worker-src 'none';frame-src 'none';object-src 'none';base-uri 'none';form-action 'none'");
    if(header)h.put("Connection-Allowlist",(emptyPolicy?"()":"(response-origin)")+"; redirects=block; webrtc=block");
    return new WebResourceResponse(type,"utf-8",status,status==200?"OK":"Denied",h,new ByteArrayInputStream(content.getBytes(StandardCharsets.UTF_8)));
  }
  void retire(boolean terminate){
    active.set(false);emit("retirementStart",new JSONObject(Map.of("terminate",terminate,"musicActive",((AudioManager)getSystemService(AUDIO_SERVICE)).isMusicActive())));
    if(terminate){boolean accepted=savedRenderer!=null&&savedRenderer.terminate();emit("terminateAccepted",accepted);}
    else if(publisher!=null){root.removeView(publisher);publisher.stopLoading();publisher.destroy();publisher=null;emit("destroyReturned",true);}
    ui.postDelayed(()->emit("afterRetirement",new JSONObject(Map.of("musicActive",((AudioManager)getSystemService(AUDIO_SERVICE)).isMusicActive(),"companionTicks",companionTicks,"hostPulse",pulse))),2000);
  }
  @Override protected void onDestroy(){closed=true;active.set(false);ui.removeCallbacksAndMessages(null);if(publisher!=null){root.removeView(publisher);publisher.destroy();publisher=null;}if(companion!=null){root.removeView(companion);companion.destroy();companion=null;}try{tcp.close();}catch(Exception ignored){}if(udp!=null)udp.close();emit("closed",true);super.onDestroy();}
}
