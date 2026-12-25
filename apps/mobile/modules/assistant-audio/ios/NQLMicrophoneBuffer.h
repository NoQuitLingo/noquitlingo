#import <AVFoundation/AVFoundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Single producer (Voice I/O) and single consumer (the call queue), per installation.
@interface NQLMicrophoneBuffer : NSObject
- (nullable instancetype)initWithFormat:(AVAudioFormat *)format;
- (instancetype)init NS_UNAVAILABLE;
- (AVAudioSinkNode *)makeSink;
/// Borrowed until the next read. A nil result means there are no new samples.
- (nullable AVAudioPCMBuffer *)readAvailable;
@property(nonatomic, readonly) BOOL failed;
@end

NS_ASSUME_NONNULL_END
