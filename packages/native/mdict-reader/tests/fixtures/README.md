# Synthetic Speex fixture

`tone-32k-stereo.spx` is a generated 440 Hz, 0.25-second sine wave, not a publisher
recording. The project may redistribute it with its tests.

Generation (FFmpeg is a fixture-authoring tool only, not an application dependency):

```bash
ffmpeg -f lavfi -i 'sine=frequency=440:sample_rate=32000:duration=0.25' -ac 2 -c:a libspeex -f ogg tone-32k-stereo.spx
```

The UWB/stereo configuration exercises the same decoder mode and intensity-stereo
path as the qualified Collins pronunciation samples, without retaining any of
those private samples in Git.
