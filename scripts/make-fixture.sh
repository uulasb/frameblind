#!/usr/bin/env bash
# Regenerates the bundled sample clip / test fixture (requires ffmpeg with libvpx).
# 12 s, 640x360, 30 fps test pattern with a burnt-in timecode and a short
# red flash on frames 219-230, shown from 7.300 s up to 7.700 s (the "short-lived event").
# Frames are selected by number: at 30 fps, frame n is on screen for [n/30, (n+1)/30).
set -euo pipefail
out="$(dirname "$0")/../public/sample/flash-12s.webm"
ffmpeg -y -loglevel error \
  -f lavfi -i "testsrc2=size=640x360:rate=30:duration=12" \
  -vf "drawbox=enable='between(n,219,230)':x=0:y=0:w=iw:h=ih:color=red@0.85:t=fill,drawtext=text='%{pts\\:hms}  f%{n}':x=16:y=h-44:fontsize=28:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=8" \
  -c:v libvpx-vp9 -b:v 0 -crf 52 -g 30 -an "$out"
ls -la "$out"

# Mixed frame rate test fixture: 30 fps for [0, 2) s, then 8 fps for [2, 4) s, 76 frames.
# Timestamps are passed through, so the second half really holds fewer frames per second.
mixed="$(dirname "$0")/../tests/fixtures/mixed-rate-4s.webm"
ffmpeg -y -loglevel error \
  -f lavfi -i "testsrc2=size=320x180:rate=30:duration=2" \
  -f lavfi -i "testsrc2=size=320x180:rate=8:duration=2" \
  -filter_complex "[0:v]settb=1/1000[a];[1:v]settb=1/1000[b];[a][b]concat=n=2:v=1,drawtext=text='%{pts\\:hms}':x=8:y=h-28:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=4[v]" \
  -map "[v]" -vsync passthrough -c:v libvpx-vp9 -b:v 0 -crf 50 -g 30 -an "$mixed"
ls -la "$mixed"

# Audio outlasting video: 3 s of 30 fps video (90 frames) and 4.5 s of audio, so the clip lasts
# 4.5 s and its last video frame (from 2.967 s) is held for the final 1.5 s.
long_audio="$(dirname "$0")/../tests/fixtures/audio-outlasts-video.webm"
ffmpeg -y -loglevel error \
  -f lavfi -i "testsrc2=size=320x180:rate=30:duration=3" \
  -f lavfi -i "sine=frequency=440:duration=4.5" \
  -vf "drawtext=text='%{pts\\:hms} f%{n}':x=8:y=h-28:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=4" \
  -c:v libvpx-vp9 -b:v 0 -crf 50 -g 30 -c:a libopus "$long_audio"
ls -la "$long_audio"
