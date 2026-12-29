import ctypes
import os
import sys
import wave
import torch
from demucs.api import Separator


def main():
    if len(sys.argv) < 3:
        print("Usage: separate_vocals.py <input_wav> <output_wav>", file=sys.stderr)
        sys.exit(2)

    in_wav_path = sys.argv[1]
    out_wav_path = sys.argv[2]

    # Read 16-bit PCM WAV directly with standard library (no torchaudio/soundfile needed)
    with wave.open(in_wav_path, "rb") as wf:
        n_channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        framerate = wf.getframerate()
        n_frames = wf.getnframes()
        raw_bytes = wf.readframes(n_frames)

    if sampwidth != 2:
        raise ValueError(f"Expected 16-bit PCM WAV, got sampwidth={sampwidth}")

    if n_frames == 0:
        with wave.open(out_wav_path, "wb") as out_wf:
            out_wf.setnchannels(2)
            out_wf.setsampwidth(2)
            out_wf.setframerate(44100)
            out_wf.writeframes(b"")
        return

    pcm_i16 = torch.frombuffer(bytearray(raw_bytes), dtype=torch.int16).clone()
    wav = pcm_i16.view(-1, n_channels).t().to(torch.float32) / 32768.0
    if n_channels == 1:
        wav = wav.repeat(2, 1)
    elif n_channels > 2:
        wav = wav[:2, :]

    device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cpu":
        cpu_count = os.cpu_count() or 4
        torch.set_num_threads(max(1, min(8, cpu_count)))

    last_pct = {"val": 0}

    def on_progress(info: dict):
        if info.get("state") != "end":
            return
        audio_len = max(1, int(info.get("audio_length") or 1))
        models = max(1, int(info.get("models") or 1))
        model_idx = int(info.get("model_idx_in_bag") or 0)
        seg_off = int(info.get("segment_offset") or 0)
        seg_frames = int(7.8 * 44100)
        done_units = model_idx * audio_len + min(audio_len, seg_off + seg_frames)
        pct = int((done_units / (models * audio_len)) * 95) + 3
        pct = max(last_pct["val"], min(98, pct))
        if pct > last_pct["val"]:
            last_pct["val"] = pct
            print(f"PROGRESS:{pct}", file=sys.stderr, flush=True)

    # Prefer local HF cache to avoid network round-trips on every video; fallback online if uncached
    def build_separator(offline: bool) -> Separator:
        prev = os.environ.get("HF_HUB_OFFLINE")
        if offline:
            os.environ["HF_HUB_OFFLINE"] = "1"
        else:
            os.environ.pop("HF_HUB_OFFLINE", None)
        try:
            return Separator(
                model="htdemucs",
                device=device,
                shifts=1,
                overlap=0.1,
                split=True,
                jobs=0,
                progress=False,
                callback=on_progress,
            )
        finally:
            if prev is None:
                os.environ.pop("HF_HUB_OFFLINE", None)
            else:
                os.environ["HF_HUB_OFFLINE"] = prev

    try:
        separator = build_separator(offline=True)
    except Exception:
        separator = build_separator(offline=False)

    print("PROGRESS:3", file=sys.stderr, flush=True)
    _, sources = separator.separate_tensor(wav, sr=framerate)
    print("PROGRESS:99", file=sys.stderr, flush=True)

    # Combine all non-vocal stems (drums + bass + other = SFX, music, foley, ambiance)
    no_vocals = None
    for stem_name, stem_tensor in sources.items():
        if stem_name == "vocals":
            continue
        no_vocals = stem_tensor if no_vocals is None else (no_vocals + stem_tensor)

    if no_vocals is None:
        no_vocals = wav

    no_vocals = no_vocals.clamp_(-1.0, 1.0)
    out_i16 = (no_vocals.t().contiguous() * 32767.0).round().to(torch.int16).cpu()

    with wave.open(out_wav_path, "wb") as out_wf:
        out_wf.setnchannels(out_i16.shape[1])
        out_wf.setsampwidth(2)
        out_wf.setframerate(separator.samplerate)
        raw_out = ctypes.string_at(out_i16.data_ptr(), out_i16.numel() * 2)
        out_wf.writeframes(raw_out)


if __name__ == "__main__":
    main()
