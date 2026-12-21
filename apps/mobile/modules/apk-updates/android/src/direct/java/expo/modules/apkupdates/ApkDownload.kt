package expo.modules.apkupdates

import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketException
import java.net.UnknownHostException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

private const val PACKAGE = "com.lumoralingo.practice"
// Same release signer as android-release.yml. Never accept a catalog-supplied key.
private const val CERTIFICATE = "0f1665ded7516261792c94ac7814065c318bf423d2ae61072bff76e9e41c94f8"

private fun ByteArray.hex() = joinToString("") { "%02x".format(it) }

@Suppress("DEPRECATION")
private val signatureFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
  PackageManager.GET_SIGNING_CERTIFICATES
} else {
  PackageManager.GET_SIGNATURES
}

internal data class Installation(val version: String, val build: Long)

@Suppress("DEPRECATION")
private fun PackageInfo.checkedIdentity(): Installation {
  check(packageName == PACKAGE)
  check(requireNotNull(applicationInfo).flags and ApplicationInfo.FLAG_DEBUGGABLE == 0)
  val signers = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
    signingInfo?.apkContentsSigners
  } else {
    signatures
  }
  val signer = requireNotNull(signers?.singleOrNull())
  check(MessageDigest.getInstance("SHA-256").digest(signer.toByteArray()).hex() == CERTIFICATE)
  val build = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) longVersionCode else versionCode.toLong()
  check(build in 1..2100000000L)
  return Installation(requireNotNull(versionName), build)
}

internal fun installedApk(context: Context) =
  context.packageManager.getPackageInfo(context.packageName, signatureFlags).checkedIdentity()

// Not the React Native client: no account interceptors, cookies or automatic redirects.
private val client by lazy {
  OkHttpClient.Builder()
    .followRedirects(false)
    .retryOnConnectionFailure(false)
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(30, TimeUnit.SECONDS)
    .callTimeout(15, TimeUnit.MINUTES)
    .build()
}

private class TemporaryFailure : IOException()

internal class ApkDownload(
  val file: File,
  private val version: String,
  private val build: Int,
  private val size: Int,
  private val sha256: String,
  private val primary: String,
  private val mirror: String,
) {
  @Volatile private var cancelled = false
  @Volatile private var call: Call? = null

  fun cancel() {
    cancelled = true
    call?.cancel()
    file.delete()
  }

  fun verify(context: Context) {
    val installed = installedApk(context)
    require(build > installed.build && build <= 2100000000 && size > 0)
    require(sha256.matches(Regex("[a-f0-9]{64}")))
    require(version.matches(Regex("[0-9]+\\.[0-9]+\\.[0-9]+(-beta\\.[1-9][0-9]*)?")))
    val channel = if (version.contains("-beta.")) "preview" else "stable"
    val name = "lumoralingo-android-v${version}-${build}.apk"
    require(primary == "https://downloads.lumoralingo.com/android/universal/$channel/$version/$name")
    require(listOf("lumoralingo", "releases").any { repo ->
      mirror == "https://github.com/lumoralingo/$repo/releases/download/android-v$version/$name"
    })

    try {
      fetch(primary)
    } catch (failure: IOException) {
      // Never retry integrity, TLS, protocol, disk, permission or policy failures.
      if (cancelled || (failure !is TemporaryFailure && failure !is UnknownHostException &&
          failure !is SocketException && failure !is InterruptedIOException)) throw failure
      fetch(mirror, githubRedirect = true)
    }
    check(!cancelled)
    val candidate = requireNotNull(context.packageManager.getPackageArchiveInfo(file.path, signatureFlags))
    check(candidate.checkedIdentity() == Installation(version, build.toLong()))
  }

  private fun fetch(url: String, githubRedirect: Boolean = false) {
    val request = Request.Builder().url(url).header("Accept-Encoding", "identity").build()
    val next = client.newCall(request)
    call = next
    check(!cancelled)
    val redirect = next.execute().use { response ->
      if (githubRedirect && response.isRedirect) {
        val asset = requireNotNull(response.header("Location")).toHttpUrl()
        require(asset.isHttps && asset.port == 443 && asset.username.isEmpty() && asset.password.isEmpty())
        require(asset.host in setOf("release-assets.githubusercontent.com", "objects.githubusercontent.com"))
        asset.toString()
      } else {
        if (response.code in setOf(408, 429, 500, 502, 503, 504)) throw TemporaryFailure()
        check(response.code == 200)
        save(response)
        null
      }
    }
    if (redirect != null) fetch(redirect)
  }

  private fun save(response: Response) {
    val body = requireNotNull(response.body)
    check(body.contentLength() == -1L || body.contentLength() == size.toLong())
    val digest = MessageDigest.getInstance("SHA-256")
    val stream = body.byteStream()
    val buffer = ByteArray(64 * 1024)
    var received = 0L
    file.outputStream().use { output ->
      while (true) {
        check(!cancelled)
        val count = stream.read(buffer)
        if (count == -1) break
        received += count
        check(received <= size)
        digest.update(buffer, 0, count)
        output.write(buffer, 0, count)
      }
    }
    check(received == size.toLong() && file.length() == received && digest.digest().hex() == sha256)
  }
}
