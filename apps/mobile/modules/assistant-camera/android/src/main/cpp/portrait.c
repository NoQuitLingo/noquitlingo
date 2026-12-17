#include <jni.h>
#include <stdint.h>
#include <arm_neon.h>

// Rotate eight rows clockwise: transpose byte, 16-bit and 32-bit pairs,
// then reverse each output row. Both chroma channels use the same mapping.
static inline void transpose(uint8x8_t *a) {
    uint8x8x2_t b[4];
    for (int k = 0; k < 4; k++) b[k] = vtrn_u8(a[k * 2], a[k * 2 + 1]);
    for (int i = 0; i < 2; i++) {
        const uint16x4x2_t c = vtrn_u16(vreinterpret_u16_u8(b[0].val[i]), vreinterpret_u16_u8(b[1].val[i]));
        const uint16x4x2_t d = vtrn_u16(vreinterpret_u16_u8(b[2].val[i]), vreinterpret_u16_u8(b[3].val[i]));
        for (int j = 0; j < 2; j++) {
            uint32x2x2_t pair = vtrn_u32(vreinterpret_u32_u16(c.val[j]), vreinterpret_u32_u16(d.val[j]));
            a[i + 2 * j] = vrev64_u8(vreinterpret_u8_u32(pair.val[0]));
            a[i + 2 * j + 4] = vrev64_u8(vreinterpret_u8_u32(pair.val[1]));
        }
    }
}

JNIEXPORT jboolean JNICALL
Java_expo_modules_assistantcamera_PortraitPixels_packClockwise(
    JNIEnv *env, jobject self, jobject yBuf, jint yStride, jobject uBuf,
    jobject vBuf, jint uvStride, jint w, jint h,
    jboolean odd, jbyteArray target) {
    if (w < 16 || h < 16 || w > 640 || h > 640 || (w % 16) || (h % 2) ||
        !yBuf || !uBuf || !vBuf || !target || (*env)->GetArrayLength(env, target) != w * h * 3 / 2 ||
        yStride < w || yStride > 65536 || uvStride < w || uvStride > 65536)
        return JNI_FALSE;
    // Only a contiguous VU pair is eligible for the interleaved loads below.
    // All three input slices start at the crop, with odd top rounded down.
    const uint8_t *y = (*env)->GetDirectBufferAddress(env, yBuf);
    const uint8_t *u = (*env)->GetDirectBufferAddress(env, uBuf);
    const uint8_t *v = (*env)->GetDirectBufferAddress(env, vBuf);
    const int last = (h / 2 - 1 + !!odd) * uvStride;
    if (!y || !u || !v || (uintptr_t)u != (uintptr_t)v + 1 ||
        (*env)->GetDirectBufferCapacity(env, yBuf) < (h - 1) * yStride + w ||
        (*env)->GetDirectBufferCapacity(env, uBuf) < last + w - 1 ||
        (*env)->GetDirectBufferCapacity(env, vBuf) < last + w - 1) return JNI_FALSE;

    // No blocking work or JNI calls while the small destination is pinned.
    uint8_t *out = (*env)->GetPrimitiveArrayCritical(env, target, NULL);
    if (!out) return JNI_FALSE;
    int r = 0;
    for (; r + 8 <= h; r += 8) {
        for (int x = 0; x < w; x += 8) {
            uint8x8_t a[8];
            for (int i = 0; i < 8; i++) a[i] = vld1_u8(y + yStride * (r + i) + x);
            transpose(a);
            for (int i = 0; i < 8; i++) vst1_u8(out + (x + i) * h + (h - r - 8), a[i]);
        }
    }
    for (; r < h; r++)
        for (int x = 0; x < w; x++) out[x * h + h - 1 - r] = y[r * yStride + x];

    uint8_t *c = out + w * h;
    r = 0;
    // The interleaved buffer can omit one trailing byte. Leave the last
    // sixteen bytes to the separate, bounds-checked U and V plane path.
    for (; r + 8 <= h / 2; r += 8) {
        for (int x = 0; x < w - 16; x += 16) {
            uint8x8_t a[8], b[8];
            for (int i = 0; i < 8; i++) {
                const uint8_t *s = v + (r + i) * uvStride + x;
                uint8x8x2_t t = vld2_u8(s);
                if (odd) {
                    uint8x8x2_t n = vld2_u8(s + uvStride);
                    t.val[0] = vrhadd_u8(t.val[0], n.val[0]);
                    t.val[1] = vrhadd_u8(t.val[1], n.val[1]);
                }
                a[i] = t.val[0]; b[i] = t.val[1];
            }
            transpose(a); transpose(b);
            for (int i = 0; i < 8; i++) {
                uint8x8x2_t both = {a[i], b[i]};
                vst2_u8(c + (x / 2 + i) * h + (h - r * 2 - 16), both);
            }
        }
    }
    for (int row = 0; row < h / 2; row++) {
        for (int x = row < r ? w - 16 : 0; x < w; x += 2) {
            int i = row * uvStride + x;
            int j = (x / 2) * h + h - 2 - 2 * row;
            c[j] = odd ? (v[i] + v[i + uvStride] + 1) >> 1 : v[i];
            c[j + 1] = odd ? (u[i] + u[i + uvStride] + 1) >> 1 : u[i];
        }
    }
    (*env)->ReleasePrimitiveArrayCritical(env, target, out, 0);
    return JNI_TRUE;
}
