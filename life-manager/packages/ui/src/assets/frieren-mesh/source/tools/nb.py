#!/usr/bin/env python3
"""One Nano Banana (Gemini image model) generation: prompt + optional input images -> PNG.

Usage: nb.py OUT.png PROMPT_FILE [IMAGE ...]
Reads NANOBANANA_API (and optional NANOBANANA_MODEL) from the Personal Life Manager .env.
The key goes in the x-goog-api-key header; it is never printed or written anywhere.
Every call is appended to calls.log (time, output, model, status) so the day's count is known.
"""
import base64, json, mimetypes, pathlib, sys, time, urllib.error, urllib.request

ENV = pathlib.Path.home() / "workspace/personal/personal-life-manager/.env"
LOG = pathlib.Path(__file__).with_name("calls.log")


def env_value(key: str) -> str:
    value = ""
    for line in ENV.read_text().splitlines():
        if line.startswith(key + "="):
            value = line.split("=", 1)[1].strip().strip('"').strip("'")
    return value


def main() -> int:
    out, prompt_file, *images = sys.argv[1:]
    key = env_value("NANOBANANA_API")
    if not key:
        print("NANOBANANA_API is not set", file=sys.stderr)
        return 2
    model = env_value("NANOBANANA_MODEL") or "gemini-2.5-flash-image"
    parts = [{"text": pathlib.Path(prompt_file).read_text()}]
    for img in images:
        mime = mimetypes.guess_type(img)[0] or "image/png"
        parts.append({"inlineData": {"mimeType": mime, "data": base64.b64encode(pathlib.Path(img).read_bytes()).decode()}})
    body = json.dumps({
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {"responseModalities": ["IMAGE", "TEXT"], "imageConfig": {"aspectRatio": __import__("os").environ.get("NB_ASPECT", "1:1")}},
    }).encode()
    endpoints = [
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
        f"https://aiplatform.googleapis.com/v1/publishers/google/models/{model}:generateContent",
    ]
    last = ""
    for url in endpoints:
        req = urllib.request.Request(url, data=body, method="POST",
                                     headers={"Content-Type": "application/json", "x-goog-api-key": key})
        try:
            with urllib.request.urlopen(req, timeout=180) as res:
                reply = json.loads(res.read())
        except urllib.error.HTTPError as e:
            last = f"HTTP {e.code} from {url.split('/')[2]}: {e.read()[:300].decode(errors='replace').replace(key, '[redacted]')}"
            if e.code in (400, 401, 403, 404):
                continue  # try the next endpoint, like the app does
            break
        except Exception as e:  # network
            last = f"{type(e).__name__}: {str(e).replace(key, '[redacted]')}"
            break
        if isinstance(reply, list):
            reply = reply[0]
        texts = []
        for cand in reply.get("candidates", []):
            for part in cand.get("content", {}).get("parts", []):
                inline = part.get("inlineData") or part.get("inline_data")
                if inline and not part.get("thought"):
                    pathlib.Path(out).write_bytes(base64.b64decode(inline["data"]))
                    with LOG.open("a") as f:
                        f.write(f"{time.strftime('%F %T')} ok {out} {model} {url.split('/')[2]}\n")
                    print(f"wrote {out} ({inline.get('mimeType', inline.get('mime_type'))})")
                    if texts:
                        print("model text:", " ".join(texts)[:300])
                    return 0
                if part.get("text"):
                    texts.append(part["text"])
        last = f"no image in reply; finish={[c.get('finishReason') for c in reply.get('candidates', [])]}, " \
               f"block={reply.get('promptFeedback', {}).get('blockReason')}, text={' '.join(texts)[:300]}"
        break
    with LOG.open("a") as f:
        f.write(f"{time.strftime('%F %T')} FAIL {out} {model}\n")
    print(last, file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
