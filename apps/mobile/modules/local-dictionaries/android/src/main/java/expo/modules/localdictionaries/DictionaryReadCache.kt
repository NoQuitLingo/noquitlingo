package expo.modules.localdictionaries

/** Caller holds the store lock and verifies the source before every hit. */
internal class DictionaryReadCache(private val maxBytes: Int = 16 * 1024 * 1024, private val maxEntries: Int = 128) {
  private val entries = LinkedHashMap<String, ByteArray?>(16, 0.75f, true)
  private var bytes = 0
  fun get(key: String): ByteArray? = entries[key]
  fun isMissing(key: String) = entries.containsKey(key) && entries[key] == null
  fun put(key: String, value: ByteArray?) {
    entries.remove(key)?.let { bytes -= it.size }
    val size = value?.size ?: 0
    if (size > maxBytes) return
    while (entries.size >= maxEntries || bytes + size > maxBytes) {
      val oldest = entries.entries.iterator().next()
      bytes -= oldest.value?.size ?: 0; entries.remove(oldest.key)
    }
    entries[key] = value; bytes += size
  }
  fun clear() { entries.clear(); bytes = 0 }
}

/** Fingerprints are hot: avoid a Formatter/locale allocation for every byte. */
internal fun dictionaryHex(bytes: ByteArray): String {
  val digits = "0123456789abcdef"
  val output = CharArray(bytes.size * 2)
  bytes.forEachIndexed { index, byte ->
    val value = byte.toInt() and 255
    output[index * 2] = digits[value ushr 4]
    output[index * 2 + 1] = digits[value and 15]
  }
  return String(output)
}
