# VideoTube AI

An independent Python 3.11 microservice for video transcription and transcript summarization. It does not change or depend on the React frontend, Express backend, MongoDB schemas, or Cloudinary upload flow.

## Requirements

- Python 3.11
- FFmpeg available on `PATH`
- Windows 10/11, macOS, or Linux

## Windows setup

From the repository root:

```powershell
cd ai-service
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
Copy-Item .env.example .env
```

If PowerShell blocks activation, use `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` in that terminal and activate again.

Install FFmpeg with `winget install Gyan.FFmpeg` or download a Windows build and add its `bin` folder to `PATH`. Open a new terminal and verify:

```powershell
ffmpeg -version
```

Set `FFMPEG_BINARY` in `.env` to the full path to `ffmpeg.exe` if it is not on `PATH`. Keep `.env` local; configure production values through the hosting provider's environment settings.

Transcript summarization uses Groq through the OpenAI Python SDK. Set `LLM_PROVIDER=groq` and `GROQ_API_KEY`; `GROQ_BASE_URL` defaults to `https://api.groq.com/openai/v1`, `GROQ_MODEL` defaults to `openai/gpt-oss-20b`, and `GROQ_TIMEOUT_SECONDS` defaults to 60. Never commit `.env` or share the API key.

Configuration variables in `.env` or the Render service environment:

| Variable | Purpose | Default |
| --- | --- | --- |
| `SERVICE_NAME` | FastAPI service name | `VideoTube AI` |
| `SERVICE_VERSION` | API version label | `1.0.0` |
| `MAX_UPLOAD_SIZE_MB` | Maximum transcription upload size | `500` |
| `ALLOWED_ORIGINS` | Comma-separated CORS origins | `http://localhost:5173` |
| `AI_SERVICE_TOKEN` | Shared secret required by all internal AI endpoints; use the same value in the Express backend and at least 32 characters | unset; required for protected routes |
| `WHISPER_MODEL` | Faster-Whisper model | `base` |
| `WHISPER_DEVICE` | Whisper device | `cpu` |
| `WHISPER_COMPUTE_TYPE` | Whisper compute precision | `int8` |
| `FFMPEG_BINARY` | FFmpeg executable or PATH command | `ffmpeg` |
| `LLM_PROVIDER` | OpenAI-compatible LLM provider | `groq` |
| `GROQ_API_KEY` | Groq API credential; required for summarization and question answering | unset |
| `GROQ_BASE_URL` | Groq OpenAI-compatible API base URL | `https://api.groq.com/openai/v1` |
| `GROQ_MODEL` | Chat completion model name | `openai/gpt-oss-20b` |
| `GROQ_TIMEOUT_SECONDS` | Groq request timeout | `60` |
| `PORT` | HTTP port injected by Render; the container defaults to `10000` when unset | Render-provided / `10000` |

`AI_SERVICE_TOKEN` must match the backend's `AI_SERVICE_TOKEN`; configure it as a secret in both services. Set `GROQ_API_KEY` in Render's environment settings for summarization and question answering. Whisper downloads its configured model on the first transcription request. `/health` does not require the token or load Whisper.

## Run locally

From `ai-service/` with the virtual environment active:

```powershell
uvicorn app.main:app --reload --host 127.0.0.1 --port 8001
```

FastAPI runs at <http://127.0.0.1:8001>, and its Swagger docs are at <http://127.0.0.1:8001/docs>. The Express backend remains at <http://127.0.0.1:8000>; configure its `AI_SERVICE_URL` as `http://127.0.0.1:8001`. The health endpoint is `GET /health` and does not initialize the speech model.

## Deploy on Render with Docker

1. Push the repository to the Git provider connected to Render.
2. In Render, create a **Web Service** from that repository and select **Docker** as the runtime.
3. Set the service root directory to `ai-service` so Render builds with `ai-service/Dockerfile` and `ai-service/.dockerignore`.
4. Add the production environment variables listed above in the Render dashboard. Do not upload or copy `.env`; use a strong shared `AI_SERVICE_TOKEN` and set `GROQ_API_KEY` as a secret.
5. Deploy. The container binds to `0.0.0.0` using Render's injected `PORT` (with `10000` as its container fallback). Do not set the FastAPI production service to port 8001; that is the local development port.
6. Verify `https://<your-render-service>.onrender.com/health` and open `https://<your-render-service>.onrender.com/docs`.
7. Set the Express production environment's `AI_SERVICE_URL` to `https://<your-render-service>.onrender.com` and configure the same `AI_SERVICE_TOKEN` in Express and Render. Keep Express on port 8000 locally; its production port is managed by its own deployment configuration.

The health endpoint is public and does not initialize Whisper. The transcription, summarization, combined analysis, and question-answering endpoints require the `X-AI-Service-Token` header supplied by the Express backend.

## API

### `GET /health`

Returns service status, name, and version.

### `POST /api/v1/transcribe`

Send one video as multipart form field `file`. Supported extensions are MP4, MOV, MKV, and WEBM. The service extracts mono 16 kHz WAV audio with FFmpeg, runs multilingual Faster-Whisper, then removes the temporary upload and WAV.

Example PowerShell request:

```powershell
Invoke-RestMethod -Uri http://127.0.0.1:8001/api/v1/transcribe `
  -Method Post `
  -Form @{ file = Get-Item .\sample.mp4 }
```

Success response:

```json
{
  "success": true,
  "data": {
    "language": "en",
    "duration": 120.5,
    "transcript": "Complete transcript text",
    "segments": [
      { "start": 0.0, "end": 5.2, "text": "Example transcript" }
    ]
  }
}
```

Unsupported extension or MIME type returns 400, files over `MAX_UPLOAD_SIZE_MB` return 413, invalid media or media without readable duration/audio returns 422, and inference failures return a generic 500 response. The size limit is enforced while streaming the upload. `ALLOWED_ORIGINS` is a comma-separated list used for CORS.

### `POST /api/v1/summarize`

Accepts a JSON transcript, language code, and `summary_length` of `short`, `medium`, or `detailed`. It returns a transcript-grounded title, summary, key points, and language. Summaries cover the main topic, important points, key information, and conclusion. Long transcripts are chunked and summarized hierarchically. This endpoint does not run Whisper and does not log transcript content. Missing or invalid provider configuration returns 503, rate limits return 429, provider timeouts return 504, other provider failures return 502, and invalid request data returns 422.

Example:

```powershell
$body = @{ transcript = 'Solar panels convert sunlight into electricity.'; language = 'en'; summary_length = 'medium' } | ConvertTo-Json
Invoke-RestMethod -Uri http://127.0.0.1:8001/api/v1/summarize -Method Post -ContentType 'application/json' -Body $body
```

The endpoint's request and response schemas, examples, and error codes are available in Swagger at <http://127.0.0.1:8001/docs>.

### `POST /api/v1/analyze-video`

Runs the existing upload validation, FFmpeg audio extraction, Faster-Whisper transcription, and Groq summarization in one request. Send multipart form data with `file`, optional `summary_length` (`short`, `medium`, or `detailed`, default `medium`), and optional `language`. If no language is supplied, the detected transcription language is used for the summary. The response includes the transcript, timestamped segments, title, summary, key points, language, and duration. Uploaded video and extracted audio are removed after the request, including on processing failures.

Example PowerShell request:

```powershell
curl.exe -X POST http://127.0.0.1:8001/api/v1/analyze-video `
  -F "file=@D:\Videos\sample.mp4;type=video/mp4" `
  -F "summary_length=medium" `
  -F "language=en"
```

The endpoint and multipart form fields are documented in Swagger at <http://127.0.0.1:8001/docs>.

## Model behavior

The first transcription request downloads the Faster-Whisper `base` model if it is not cached; startup and health checks do not. Model execution is configured for CPU and `int8`, and one process-wide model instance is reused. First-run download time depends on network speed. Keep model cache files outside version control. The default settings suit CPU-only development; transcription speed depends on video duration and CPU load.

`requirements.txt` constrains PyAV to versions below 19 while using Faster-Whisper 1.2.1. PyAV 19 removed an `av.open()` argument that this Faster-Whisper release still supplies, which prevents decoding uploaded audio.

## Tests

The automated suite mocks inference and the Groq client and does not make provider calls or download a model. `pytest.ini` limits discovery to `tests/`; root-level `test_groq.py` remains a manual live API smoke test and can be run separately with `python test_groq.py`.

```powershell
python -m pytest -q
python -m compileall -q app tests
```

## Troubleshooting

- **FFmpeg not found:** verify `ffmpeg -version`, then set `FFMPEG_BINARY` to its full executable path.
- **Unsupported or invalid video:** confirm the extension and MIME type, and that the file contains a readable audio stream.
- **Slow first request:** the model may still be downloading. Later requests reuse it while this process stays alive.
- **Out of memory / slow inference:** keep the CPU `base`/`int8` defaults, reduce upload size or video duration, and avoid running multiple Uvicorn worker processes because each process loads its own model.
- **CORS failure:** add the calling frontend's exact origin to `ALLOWED_ORIGINS`, comma-separated, then restart the service.
