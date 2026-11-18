package com.lumoralingo.mdictp0

/** Test-only native surface; production Expo/IPC integration is a later gate. */
object NativeReader {
    init { System.loadLibrary("lumoralingo_mdict_reader") }
    @JvmStatic external fun begin(): Long
    @JvmStatic external fun cancel(id: Long)
    @JvmStatic external fun finish(id: Long)
    // Kotlin retains the borrowed originals; Rust owns only positional-read duplicates.
    @JvmStatic external fun run(id: Long, mdxFd: Int, mddFd: Int, cssFd: Int,
        query: String, image: String, audio: String): Array<Any?>
    @JvmStatic external fun probePipe(fd: Int): String
}
