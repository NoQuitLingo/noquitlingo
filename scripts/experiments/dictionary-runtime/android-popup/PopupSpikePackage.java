// Test-only: manually copied into hash-backed-up, ignored generated Android sources.
// Known qualification failures are documented in ../README.md; not a production adapter.
package com.lumoralingo.dictionarypopupspike;

import android.content.*;
import android.os.*;
import android.view.*;
import android.widget.FrameLayout;
import android.app.ActivityManager;
import android.app.Application;
import android.util.Log;
import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.*;
import com.facebook.react.uimanager.*;
import java.net.*;
import java.util.*;

public final class PopupSpikePackage implements ReactPackage {
  public List<NativeModule> createNativeModules(ReactApplicationContext c) { return Collections.emptyList(); }
  public List<com.facebook.react.uimanager.ViewManager> createViewManagers(ReactApplicationContext c) { return Collections.singletonList(new Manager()); }
  public static final class Manager extends SimpleViewManager<PopupSurface> {
    public String getName() { return "DictionaryPopupSpike"; }
    protected PopupSurface createViewInstance(ThemedReactContext c) { return new PopupSurface(c); }
    @Override public void onDropViewInstance(PopupSurface view) { view.dispose(); super.onDropViewInstance(view); }
  }
  static void log(String kind, Object value) { Log.i("DictionaryPopupSpike", kind + " pid=" + android.os.Process.myPid() + " " + value); }
  static final class PopupSurface extends FrameLayout implements SurfaceHolder.Callback {
    static final java.util.concurrent.ConcurrentHashMap<Integer,String> owners = new java.util.concurrent.ConcurrentHashMap<>();
    final Handler ui = new Handler(Looper.getMainLooper());
    SurfaceView surface;
    final String lease = UUID.randomUUID().toString();
    Messenger remote; int pid; boolean bound, sent, closed;
    ServerSocket tcp; DatagramSocket udp; volatile int tcpCount, udpBytes; volatile boolean stopped;
    final Messenger receiver = new Messenger(new Handler(Looper.getMainLooper(), message -> {
      Bundle b = message.getData();
      if (!lease.equals(b.getString("lease"))) return true;
      if (message.what == 2) {
        pid = b.getInt("pid");
        if (!closed) owners.put(pid, lease); else owners.putIfAbsent(pid, lease);
        SurfaceControlViewHost.SurfacePackage pkg = b.getParcelable("surface");
        if (pkg != null) { if (!closed) surface.setChildSurfacePackage(pkg); pkg.release(); }
        log("attached", "lease=" + lease + " remote=" + pid);
        if (closed) stopRemote();
      } else if (message.what == 4) log("released", lease);
      else log("remote", b.getString("message"));
      return true;
    }));
    final ServiceConnection connection = new ServiceConnection() {
      public void onServiceConnected(ComponentName name, IBinder binder) { remote = new Messenger(binder); start(); }
      public void onServiceDisconnected(ComponentName name) { remote = null; log("disconnected", lease); }
    };
    PopupSurface(ThemedReactContext context) {
      super(context);
      surface = new SurfaceView(context); surface.setZOrderOnTop(true);
      surface.getHolder().addCallback(this);
      addView(surface, new LayoutParams(-1, -1));
      try {
        tcp = new ServerSocket(0, 8, InetAddress.getByName("127.0.0.1")); tcp.setSoTimeout(15000);
        udp = new DatagramSocket(tcp.getLocalPort(), InetAddress.getByName("127.0.0.1")); udp.setSoTimeout(15000);
        new Thread(() -> { while (!stopped) { try (Socket s = tcp.accept()) { tcpCount++; } catch (Exception e) { break; } } }, "spike-tcp").start();
        new Thread(() -> { while (!stopped) { try { DatagramPacket packet = new DatagramPacket(new byte[16384], 16384); udp.receive(packet); udpBytes += packet.getLength(); } catch (Exception e) { break; } } }, "spike-udp").start();
        // Positive controls prove the authorized app and owned listeners work.
        new Thread(() -> { try {
          try (Socket s = new Socket("127.0.0.1", tcp.getLocalPort())) { s.getOutputStream().write(1); }
          try (DatagramSocket s = new DatagramSocket()) { s.send(new DatagramPacket(new byte[17], 17, InetAddress.getByName("127.0.0.1"), udp.getLocalPort())); }
        } catch (Exception e) { log("controlError", e); } }, "spike-control").start();
        ui.postDelayed(() -> log("traffic", "lease=" + lease + " tcp=" + tcpCount + " udpBytes=" + udpBytes + " expectedControl=1/17"), 10000);
      } catch (Exception e) { log("listenerError", e); }
    }
    @Override protected void onAttachedToWindow() { super.onAttachedToWindow();
      if (closed) return;
      bound = getContext().bindService(new Intent(getContext(), PopupSpikeService.class), connection, Context.BIND_AUTO_CREATE);
      log("bind", lease + " " + bound);
    }
    @Override protected void onDetachedFromWindow() { dispose(); super.onDetachedFromWindow(); }
    public void surfaceCreated(SurfaceHolder holder) { start(); }
    public void surfaceDestroyed(SurfaceHolder holder) { dispose(); }
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
      if (!sent) start();
      else if (remote != null && !closed) { Message message = Message.obtain(null, 5); Bundle b = data(); b.putInt("width", width); b.putInt("height", height); message.setData(b); try { remote.send(message); } catch (Exception e) { log("resizeError", e); } }
    }
    Bundle data() { Bundle b = new Bundle(); b.putString("lease", lease); return b; }
    void start() {
      if (closed || sent || remote == null || surface.getHostToken() == null || surface.getWidth() == 0 || tcp == null || udp == null) return;
      sent = true; Bundle b = data(); b.putBinder("hostToken", surface.getHostToken()); b.putInt("display", getDisplay().getDisplayId()); b.putInt("width", surface.getWidth()); b.putInt("height", surface.getHeight()); b.putInt("port", tcp.getLocalPort());
      Message message = Message.obtain(null, 1); message.setData(b); message.replyTo = receiver;
      try { remote.send(message); } catch (Exception e) { log("openError", e); }
    }
    void stopRemote() {
      if (remote != null) { Message message = Message.obtain(null, 3); message.setData(data()); message.replyTo = receiver; try { remote.send(message); } catch (Exception ignored) {} }
      final int ownedPid = pid;
      // Do not wait for the remote UI thread to cooperate. This is a test-only
      // exclusively owned process, verified by name+UID before escalation.
      ui.postDelayed(() -> {
        ActivityManager am = getContext().getSystemService(ActivityManager.class);
        List<ActivityManager.RunningAppProcessInfo> processes = am.getRunningAppProcesses();
        if (processes != null) for (ActivityManager.RunningAppProcessInfo p : processes) {
          if (lease.equals(owners.get(ownedPid)) && p.pid == ownedPid && p.uid == android.os.Process.myUid() && p.processName.equals(getContext().getPackageName() + ":dictionary_popup_probe")) {
            log("killOwnedHost", "lease=" + lease + " pid=" + ownedPid); android.os.Process.killProcess(ownedPid);
          }
        }
      }, 750);
    }
    void dispose() {
      if (closed) return; closed = true;
      log("retire", "lease=" + lease + " tcp=" + tcpCount + " udpBytes=" + udpBytes);
      setVisibility(GONE); stopRemote();
      if (bound) { getContext().unbindService(connection); bound = false; }
      getContext().stopService(new Intent(getContext(), PopupSpikeService.class));
      stopped = true; try { if (tcp != null) tcp.close(); } catch (Exception ignored) {} if (udp != null) udp.close();
    }
  }
}
