package expo.modules.localdictionaries

internal fun dictionaryAssetFailureType(path: String?) = if (path != null && Regex("\\.(ttf|otf|woff2?)$", RegexOption.IGNORE_CASE).containsMatchIn(path)) "style-error" else "asset-error"

private const val MAX_IMAGE_SIDE = 4096L
// Same per-frame pixel area as the previous 2048 x 2048 bound.
private const val MAX_IMAGE_PIXELS = 4L * 1024 * 1024

internal data class MediaInfo(val mime: String, val kind: String, val pixels: Long = 0, val fontBytes: Long = 0)
/** Mirrors shared media admission; no HTML/SVG/unknown MIME fallback. Decoder
 * errors remain controlled failures. This is not a new MDict container parser. */
internal fun mediaInfo(path: String, b: ByteArray): MediaInfo? {
  if (b.size < 12 || b.size > 8 * 1024 * 1024) return null
  fun u(i: Int) = b[i].toInt() and 255
  fun text(i: Int, n: Int) = String(b, i, n, Charsets.ISO_8859_1)
  fun be16(i: Int) = (u(i) shl 8) or u(i + 1)
  fun le16(i: Int) = u(i) or (u(i + 1) shl 8)
  fun be32(i: Int) = (u(i).toLong() shl 24) or (u(i + 1).toLong() shl 16) or (u(i + 2).toLong() shl 8) or u(i + 3).toLong()
  fun le32(i: Int) = u(i).toLong() or (u(i + 1).toLong() shl 8) or (u(i + 2).toLong() shl 16) or (u(i + 3).toLong() shl 24)
  fun image(mime: String, width: Long, height: Long, frames: Int = 1) = if (width in 1..MAX_IMAGE_SIDE && height in 1..MAX_IMAGE_SIDE && width * height <= MAX_IMAGE_PIXELS && width * height * frames <= 32L * 1024 * 1024) MediaInfo(mime, "image", width * height * frames) else null
  val name = path.lowercase(java.util.Locale.ROOT)
  if (name.endsWith(".png") && b.size >= 33 && u(0) == 137 && text(1, 3) == "PNG" && u(4) == 13 && u(5) == 10 && u(6) == 26 && u(7) == 10 && be32(8) == 13L && text(12, 4) == "IHDR") {
    var p = 8
    while (p + 12 <= b.size) { val length = be32(p); if (p + 12L + length > b.size || text(p + 4, 4) == "acTL") return null; p += 12 + length.toInt() }
    return image("image/png", be32(16), be32(20))
  }
  if (Regex("\\.jpe?g$").containsMatchIn(name) && u(0) == 255 && u(1) == 216) {
    var p = 2
    while (p + 9 < minOf(b.size, 65536)) {
      if (u(p++) != 255) return null
      while (p < b.size && u(p) == 255) p++
      if (p >= b.size) return null
      val marker = u(p++); if (marker == 217 || marker == 218) return null
      if (marker == 1 || marker in 208..215) continue
      if (p + 2 > b.size) return null
      val length = be16(p); if (length < 2 || p + length > b.size) return null
      if (marker in setOf(192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207) && length >= 8) return image("image/jpeg", be16(p + 5).toLong(), be16(p + 3).toLong())
      p += length
    }
    return null
  }
  if (name.endsWith(".gif") && b.size >= 13 && text(0, 6) in setOf("GIF87a", "GIF89a")) {
    var p = 13 + if (u(10) and 128 != 0) 3 * (1 shl ((u(10) and 7) + 1)) else 0
    var frames = 0
    fun blocks(): Boolean { while (p < b.size) { val size = u(p++); if (size == 0) return true; p += size; if (p > b.size) return false }; return false }
    while (p < b.size) {
      when (u(p++)) {
        59 -> return if (frames > 0) image("image/gif", le16(6).toLong(), le16(8).toLong(), frames) else null
        33 -> { p++; if (!blocks()) return null }
        44 -> {
          if (++frames > 8 || p + 9 > b.size || image("image/gif", le16(p + 4).toLong(), le16(p + 6).toLong()) == null || le16(p) + le16(p + 4) > le16(6) || le16(p + 2) + le16(p + 6) > le16(8)) return null
          val packed = u(p + 8); p += 9 + if (packed and 128 != 0) 3 * (1 shl ((packed and 7) + 1)) else 0; p++
          if (!blocks()) return null
        }
        else -> return null
      }
    }
    return null
  }
  if (name.endsWith(".webp") && b.size >= 30 && text(0, 4) == "RIFF" && text(8, 4) == "WEBP") {
    if (text(12, 4) == "VP8X" && u(20) and 2 == 0) return image("image/webp", 1L + u(24) + (u(25) shl 8) + (u(26) shl 16), 1L + u(27) + (u(28) shl 8) + (u(29) shl 16))
    if (text(12, 4) == "VP8 " && u(23) == 157 && u(24) == 1 && u(25) == 42) return image("image/webp", (le16(26) and 16383).toLong(), (le16(28) and 16383).toLong())
    if (text(12, 4) == "VP8L" && u(20) == 47) { val bits = le32(21); return image("image/webp", 1 + (bits and 16383), 1 + ((bits shr 14) and 16383)) }
    return null
  }
  if (Regex("\\.woff2?$").containsMatchIn(name) && b.size in 48..(4 * 1024 * 1024) && text(0, 4) in setOf("wOFF", "wOF2") && be32(8) == b.size.toLong() && be32(16) in 12..(8L * 1024 * 1024) && be16(12) <= 256) return MediaInfo(if (text(0, 4) == "wOF2") "font/woff2" else "font/woff", "font", fontBytes = be32(16))
  if (Regex("\\.(ttf|otf)$").containsMatchIn(name) && b.size <= 4 * 1024 * 1024 && (be32(0) == 65536L || text(0, 4) == "OTTO")) {
    val count = be16(4); if (count !in 1..256 || 12 + count * 16 > b.size) return null
    for (i in 0 until count) if (be32(12 + i * 16 + 8) + be32(12 + i * 16 + 12) > b.size) return null
    return MediaInfo(if (text(0, 4) == "OTTO") "font/otf" else "font/ttf", "font", fontBytes = b.size.toLong())
  }
  if ((name.endsWith(".wav") || name.endsWith(".spx")) && text(0, 4) == "RIFF" && text(8, 4) == "WAVE") return MediaInfo("audio/wav", "audio")
  if (name.endsWith(".mp3") && (text(0, 3) == "ID3" || u(0) == 255 && u(1) and 224 == 224)) return MediaInfo("audio/mpeg", "audio")
  if (name.endsWith(".ogg") && b.size >= 27 && text(0, 4) == "OggS" && u(4) == 0) return MediaInfo("audio/ogg", "audio")
  if (name.endsWith(".m4a") && text(4, 4) == "ftyp" && be32(0) in 12..b.size.toLong()) return MediaInfo("audio/mp4", "audio")
  return null
}
