package expo.modules.localdictionaries

/** Only called by the scoped native host. Never exposed to the document. */
object NativeReader {
  init { System.loadLibrary("lumoralingo_mdict_reader") }
  @JvmStatic external fun begin(): Long
  @JvmStatic external fun cancel(id: Long)
  @JvmStatic external fun finish(id: Long)
  @JvmStatic external fun decodeSpeex(id: Long, bytes: ByteArray): Array<Any?>
  @JvmStatic external fun run(id: Long, borrowedFd: Int, command: String): Array<Any?>
}
