# Speech to text with faster-whisper (open source, MIT), run on this computer. It prints the speech as JSON segments:
#   python3 lib/whisper.py <media file> [--model small] [--language auto]
# The first run downloads the model it needs (once).
import json
import sys


def main(argv):
    if not argv:
        print("Usage: python3 lib/whisper.py <media file> [--model small] [--language auto]", file=sys.stderr)
        return 1
    path = argv[0]
    model_name = argv[argv.index("--model") + 1] if "--model" in argv else "small"
    language = argv[argv.index("--language") + 1] if "--language" in argv else "auto"
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        print("faster-whisper isn't installed. Run: pip install faster-whisper", file=sys.stderr)
        return 2
    model = WhisperModel(model_name, device="auto", compute_type="int8")
    segments, info = model.transcribe(path, language=None if language == "auto" else language, vad_filter=True)
    out = {
        "language": info.language,
        "segments": [{"start": round(s.start, 3), "end": round(s.end, 3), "text": s.text.strip()} for s in segments if s.text.strip()],
    }
    print(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
