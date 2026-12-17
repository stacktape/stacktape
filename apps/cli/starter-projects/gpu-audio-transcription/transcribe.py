import json
import os
from pathlib import Path
from urllib.parse import unquote_plus

import boto3
import ctranslate2
from faster_whisper import WhisperModel

s3 = boto3.client("s3")


def load_model() -> WhisperModel:
    has_gpu = ctranslate2.get_cuda_device_count() > 0
    print(f"Running on the {'GPU' if has_gpu else 'CPU'}")
    return WhisperModel(
        os.environ["WHISPER_MODEL"],
        device="cuda" if has_gpu else "cpu",
        compute_type="float16" if has_gpu else "int8",
    )


def transcribe(model: WhisperModel, path: Path) -> dict:
    segments, info = model.transcribe(str(path), vad_filter=True)
    lines = [
        {
            "start": round(segment.start, 2),
            "end": round(segment.end, 2),
            "text": segment.text.strip(),
        }
        for segment in segments
    ]
    return {
        "language": info.language,
        "durationSeconds": round(info.duration, 2),
        "text": " ".join(line["text"] for line in lines),
        "segments": lines,
    }


def main() -> None:
    # Stacktape passes the event that started the job in this variable.
    event = json.loads(os.environ["STP_TRIGGER_EVENT_DATA"])
    model = load_model()
    for record in event["Records"]:
        bucket = record["s3"]["bucket"]["name"]
        key = unquote_plus(record["s3"]["object"]["key"])
        print(f"Transcribing {key}")
        recording = Path("/tmp/recording")
        s3.download_file(bucket, key, str(recording))
        transcript = transcribe(model, recording)
        s3.put_object(
            Bucket=os.environ["STP_TRANSCRIPTS_NAME"],
            Key=f"{key}.json",
            Body=json.dumps(transcript, ensure_ascii=False, indent=2).encode(),
            ContentType="application/json",
        )
        print(f"Saved {key}.json")


if __name__ == "__main__":
    main()
