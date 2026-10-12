/* Narrow owned-state wrapper around unmodified libspeex 1.2.1.
 * Ogg framing, input/output limits and cancellation belong to audio.rs. */
#include <stdlib.h>
#include <speex/speex.h>
#include <speex/speex_bits.h>
#include <speex/speex_callbacks.h>
#include <speex/speex_stereo.h>

typedef struct {
    void *decoder;
    SpeexBits bits;
    SpeexStereoState *stereo;
    int channels;
    int frame_size;
} DictionarySpeex;

void dictionary_speex_destroy(DictionarySpeex *d) {
    if (!d) return;
    speex_bits_destroy(&d->bits);
    if (d->stereo) speex_stereo_state_destroy(d->stereo);
    if (d->decoder) speex_decoder_destroy(d->decoder);
    free(d);
}

DictionarySpeex *dictionary_speex_create(int mode_id, int version, int channels,
                                       int *frame_size, int *lookahead) {
    if (mode_id < 0 || mode_id > 2 || channels < 1 || channels > 2) return NULL;
    const SpeexMode *mode = speex_lib_get_mode(mode_id);
    if (!mode || mode->bitstream_version != version) return NULL;
    DictionarySpeex *d = calloc(1, sizeof(*d));
    if (!d) return NULL;
    speex_bits_init(&d->bits);
    d->decoder = speex_decoder_init(mode);
    d->channels = channels;
    if (!d->decoder) { dictionary_speex_destroy(d); return NULL; }
    speex_decoder_ctl(d->decoder, SPEEX_GET_FRAME_SIZE, &d->frame_size);
    speex_decoder_ctl(d->decoder, SPEEX_GET_LOOKAHEAD, lookahead);
    *frame_size = d->frame_size;
    if (channels == 2) {
        d->stereo = speex_stereo_state_init();
        if (!d->stereo) { dictionary_speex_destroy(d); return NULL; }
        SpeexCallback callback = {0};
        callback.callback_id = SPEEX_INBAND_STEREO;
        callback.func = speex_std_stereo_request_handler;
        callback.data = d->stereo;
        speex_decoder_ctl(d->decoder, SPEEX_SET_HANDLER, &callback);
    }
    return d;
}

int dictionary_speex_packet(DictionarySpeex *d, const unsigned char *bytes,
                            int length, int frames, short *out) {
    speex_bits_read_from(&d->bits, (char *)bytes, length);
    int decoded = 0;
    for (int frame = 0; frame < frames; frame++) {
        short *pcm = out + decoded * d->channels;
        int result = speex_decode_int(d->decoder, &d->bits, pcm);
        if (result == -1) break; /* End-of-packet terminator. */
        if (result != 0 || speex_bits_remaining(&d->bits) < 0) return -1;
        if (d->channels == 2) speex_decode_stereo_int(pcm, d->frame_size, d->stereo);
        decoded += d->frame_size;
    }
    return decoded;
}
