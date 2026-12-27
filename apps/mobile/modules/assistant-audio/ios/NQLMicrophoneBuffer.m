#import "NQLMicrophoneBuffer.h"
#import <stdatomic.h>

// AVAudioSinkNode runs on the audio I/O thread. Keep Swift, Objective-C messages,
// conversion and dispatch off that thread. The block retains the storage owner,
// not the call, so a final in-flight callback cannot touch a new capture.
@implementation NQLMicrophoneBuffer {
  AVAudioPCMBuffer *_storage;
  AVAudioPCMBuffer *_batch;
  AudioBufferList *_ring;
  UInt32 _stride;
  UInt32 _capacity;
  _Atomic(uint64_t) _written;
  _Atomic(uint64_t) _consumed;
  atomic_bool _failed;
}

- (instancetype)initWithFormat:(AVAudioFormat *)format {
  if (!(self = [super init])) return nil;
  _stride = format.streamDescription->mBytesPerFrame;
  if (!_stride || !format.channelCount || !(format.sampleRate > 0 && format.sampleRate <= 384000)) return nil;
  _capacity = (UInt32)(format.sampleRate / 4); // Scheduling headroom, not a read threshold.
  _storage = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:_capacity];
  _batch = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:_capacity];
  if (!_storage || !_batch) return nil;
  _storage.frameLength = _capacity;
  _ring = _storage.mutableAudioBufferList;
  for (UInt32 i = 0; i < _ring->mNumberBuffers; ++i) {
    memset(_ring->mBuffers[i].mData, 0, _capacity * _stride);
  }
  return self;
}

- (AVAudioSinkNode *)makeSink {
  return [[AVAudioSinkNode alloc] initWithReceiverBlock:^OSStatus(
      const AudioTimeStamp *time, AVAudioFrameCount frames, const AudioBufferList *input) {
    if (!frames || atomic_load_explicit(&self->_failed, memory_order_relaxed)) return noErr;
    const uint64_t written = atomic_load_explicit(&self->_written, memory_order_relaxed);
    const uint64_t read = atomic_load_explicit(&self->_consumed, memory_order_acquire);
    if (written - read + frames > self->_capacity || input->mNumberBuffers != self->_ring->mNumberBuffers) {
      atomic_store(&self->_failed, true);
      return noErr;
    }
    const UInt32 offset = written % self->_capacity;
    const UInt32 first = MIN(frames, self->_capacity - offset);
    const UInt32 stride = self->_stride;
    for (UInt32 i = 0; i < input->mNumberBuffers; ++i) {
      const AudioBuffer src = input->mBuffers[i];
      const AudioBuffer dst = self->_ring->mBuffers[i];
      if (!src.mData || src.mNumberChannels != dst.mNumberChannels || src.mDataByteSize < frames * stride) {
        atomic_store(&self->_failed, true);
        return noErr;
      }
      memcpy((char *)dst.mData + offset * stride, src.mData, first * stride);
      if (first < frames) memcpy(dst.mData, (char *)src.mData + first * stride, (frames - first) * stride);
    }
    atomic_store_explicit(&self->_written, written + frames, memory_order_release);
    return noErr;
  }];
}

- (BOOL)failed { return atomic_load(&_failed); }

- (AVAudioPCMBuffer *)readAvailable {
  const uint64_t read = atomic_load_explicit(&_consumed, memory_order_relaxed);
  const UInt32 frames = (UInt32)(atomic_load_explicit(&_written, memory_order_acquire) - read);
  if (!frames || self.failed) return nil;
  const UInt32 offset = read % _capacity;
  const UInt32 first = MIN(frames, _capacity - offset);
  _batch.frameLength = frames;
  AudioBufferList *output = _batch.mutableAudioBufferList;
  for (UInt32 i = 0; i < _ring->mNumberBuffers; ++i) {
    const char *src = _ring->mBuffers[i].mData;
    char *dst = output->mBuffers[i].mData;
    memcpy(dst, src + offset * _stride, first * _stride);
    if (first < frames) memcpy(dst + first * _stride, src, (frames - first) * _stride);
  }
  atomic_store_explicit(&_consumed, read + frames, memory_order_release);
  return _batch;
}
@end
