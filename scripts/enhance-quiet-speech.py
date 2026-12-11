#!/usr/bin/env python3
"""Run a local, single-microphone speech leveling pilot on one audio file."""

import argparse
import json
import math
from pathlib import Path
import shutil
import subprocess
import wave

import numpy as np
import webrtcvad


RATE = 16000
FRAME = RATE * 30 // 1000
FRAMES_PER_WINDOW = 50  # Up to 1.5 seconds at 30 ms per frame.
PEAK_LIMIT = 10 ** (-1 / 20)
# afftdn's FFT window spans three hops, and the output lags by two hops.
DENOISE_DELAY = 2 * (RATE // 80)


def ffmpeg_audio(binary, input_args, audio_filter, data=None):
    result = subprocess.run(
        [binary, "-hide_banner", "-loglevel", "error", *input_args, "-map", "0:a:0",
         "-ac", "1", "-ar", str(RATE), "-af", audio_filter, "-f", "f32le", "pipe:1"],
        input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True,
    )
    return np.frombuffer(result.stdout, dtype="<f4")


def frame_levels(audio):
    frames = np.pad(audio, (0, -len(audio) % FRAME)).reshape(-1, FRAME)
    power = np.mean(frames ** 2, axis=1)
    levels = 10 * np.log10(np.maximum(power, 1e-12))
    tail = len(audio) % FRAME
    if tail:
        levels[-1] = db_rms(audio[-tail:])
    pcm = np.round(np.clip(frames, -1, 32767 / 32768) * 32768).astype("<i2")
    vad = webrtcvad.Vad(1)
    speech = np.fromiter((vad.is_speech(frame.tobytes(), RATE) for frame in pcm), bool, len(pcm))
    return levels, speech


def db_rms(samples):
    return 10 * math.log10(max(float(np.mean(samples ** 2)), 1e-12))


def speech_windows(speech):
    # Fill short pauses between voiced frames, dropping isolated detections.
    voiced = np.flatnonzero(speech)
    for group in np.split(voiced, np.flatnonzero(np.diff(voiced) > 7) + 1):
        if len(group) < 6:
            continue
        for window in np.array_split(np.arange(group[0], group[-1] + 1),
                                     math.ceil((group[-1] - group[0] + 1) / FRAMES_PER_WINDOW)):
            if np.count_nonzero(speech[window]) >= 4:
                yield int(window[0]), int(window[-1]) + 1


def enhance(binary, source):
    # Resample before high-pass filtering to make the noise estimate match the denoiser input.
    raw = ffmpeg_audio(binary, ["-i", str(source)], f"aresample={RATE},highpass=f=75")
    if not len(raw) or not np.all(np.isfinite(raw)):
        raise ValueError("Audio is empty or contains invalid samples.")

    raw_levels, raw_speech = frame_levels(raw)
    background = raw_levels[~raw_speech]
    noise_floor = float(np.median(background)) if len(background) >= 10 else None
    cleaned = raw
    if noise_floor is not None and noise_floor > -75:
        filter_floor = max(-75, min(-30, noise_floor - 3))
        cleaned = ffmpeg_audio(
            binary, ["-f", "f32le", "-ac", "1", "-ar", str(RATE), "-i", "pipe:0"],
            f"apad=pad_len={DENOISE_DELAY},afftdn=nr=9:nf={filter_floor:.2f}:gs=5,"
            f"atrim=start_sample={DENOISE_DELAY}", raw.tobytes(),
        )
        if len(cleaned) != len(raw):
            raise ValueError("Denoising changed the audio length.")

    levels, clean_speech = frame_levels(cleaned)
    speech = raw_speech | clean_speech
    # Use speech clearly above the original room noise as a reference for this recording.
    reliable = speech & (raw_levels >= max(-65, noise_floor + 6 if noise_floor is not None else -65))
    reference = float(np.percentile(levels[reliable], 65)) if np.count_nonzero(reliable) >= 12 else None
    gains = np.zeros(len(levels), dtype=np.float32)
    report = []
    for first, stop in speech_windows(speech):
        voiced = speech[first:stop]
        rms = float(np.median(levels[first:stop][voiced]))
        raw_rms = float(np.median(raw_levels[first:stop][voiced]))
        start_sample, stop_sample = first * FRAME, min(stop * FRAME, len(raw))
        snr = None if noise_floor is None else raw_rms - noise_floor
        gain = 0.0
        reason = "no_reference"
        if reference is not None:
            if reference - rms < 5:
                reason = "at_normal_level"
            elif snr is None or snr < 6 or raw_rms < -65:
                reason = "uncertain_speech"
            else:
                peak = float(np.max(np.abs(cleaned[start_sample:stop_sample])))
                headroom = 20 * math.log10(PEAK_LIMIT / max(1e-6, peak))
                gain = max(0, min(9, reference - rms - 2, headroom))
                reason = "boosted" if gain >= 1 else "insufficient_headroom"
                if gain < 1:
                    gain = 0.0
        gains[first:stop] = gain
        report.append({"start_s": start_sample / RATE, "end_s": stop_sample / RATE,
                       "clean_rms_dbfs": round(rms, 1), "snr_estimate_db": round(snr, 1) if snr is not None else None,
                       "planned_gain_db": round(gain, 1), "reason": reason})

    # Smooth gain at window boundaries, with a short fade even next to silence.
    smoothed = np.convolve(np.pad(gains, 1), [0.25, 0.5, 0.25], mode="valid")
    envelope = np.interp(np.arange(len(raw)), (np.arange(len(gains) + 2) - 0.5) * FRAME,
                         np.pad(smoothed, 1))
    output = cleaned * 10 ** (envelope / 20)
    # Smoothly limit sample peaks so even unexpectedly loud frames cannot clip.
    knee = 10 ** (-2 / 20)
    peaks = np.abs(output) > knee
    output[peaks] = np.sign(output[peaks]) * (
        knee + (PEAK_LIMIT - knee) * np.tanh((np.abs(output[peaks]) - knee) / (PEAK_LIMIT - knee))
    )
    return output, {"duration_s": len(raw) / RATE, "sample_rate_hz": RATE,
                    "noise_floor_dbfs": noise_floor, "speech_reference_dbfs": reference,
                    "boosted_windows": sum(item["reason"] == "boosted" for item in report), "windows": report}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Audio or video file with one microphone track")
    parser.add_argument("output", type=Path, help="Output WAV; a JSON report is saved next to it")
    args = parser.parse_args()
    report_path = args.output.with_suffix(".json")
    if args.output.suffix.lower() != ".wav":
        parser.error("Output must end in .wav.")
    if args.output.exists() or report_path.exists():
        parser.error("Use a new output filename. The WAV and JSON must not already exist.")

    binary = shutil.which("ffmpeg")
    if binary is None:
        import imageio_ffmpeg
        binary = imageio_ffmpeg.get_ffmpeg_exe()

    try:
        audio, report = enhance(binary, args.input)
    except subprocess.CalledProcessError as error:
        parser.exit(1, error.stderr.decode(errors="replace"))
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")

    with args.output.open("xb") as file, wave.open(file, "wb") as wav:
        wav.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        wav.writeframes(np.round(audio * 32767).astype("<i2").tobytes())
    with report_path.open("x", encoding="utf-8") as file:
        json.dump(report, file, indent=2)
        file.write("\n")
    print(f"{report['duration_s']:.1f}s, {report['boosted_windows']} boosted windows. Report: {report_path}")


if __name__ == "__main__":
    main()
