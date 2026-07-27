# ACE-Step API for acestep.cpp

A Bun/TypeScript compatibility server that exposes the ACE-Step 1.5 HTTP API and runs generation through `acestep.cpp`.

The project contains only the API proxy. It does not contain or serve a frontend, and it does not bundle an `acestep.cpp` runtime.

The subprocess boundary targets official `acestep.cpp` commit `fa33775`
(2026-07-21): models are discovered through `--models`, while model selection
and generation settings are passed through the upstream `AceRequest` JSON.
Requests are validated before either runtime executable is started.

See [docs/API.md](docs/API.md) for the request and response reference.

## API workflow

1. Submit a generation with `POST /release_task`.
2. Poll `POST /query_result` with the returned task ID.
3. Download completed audio from the returned `/v1/audio` URL.

The server also exposes:

- `GET /health`
- `GET /v1/models`
- `POST /v1/init`
- `GET /v1/stats`
- `POST /format_input`
- `POST /create_random_sample`

## Development

Requirements:

- [Bun](https://bun.sh/)
- An `acestep.cpp` runtime containing `ace-lm` and `ace-synth`
- A directory containing the required GGUF models

```powershell
bun install
$env:ACESTEP_BIN_DIR = "S:\acestep-cpp-official-2026-07-22"
$env:ACESTEP_MODELS_DIR = "I:\AIDATA\Ace-Step\models"
bun run start
```

The default address is `http://127.0.0.1:8001`.

When running a compiled `acestep-api.exe`, the server first looks for `ace-lm.exe` and `ace-synth.exe` beside itself. `ACESTEP_BIN_DIR` overrides that discovery.

## Build

```powershell
bun run test
bun run build:windows
```

The Windows build creates:

```text
dist/
  acestep-api.exe
```

Copy that executable into the official `acestep.cpp` runtime directory. Runtime executables, shared libraries, and models remain external to this project.

## Configuration

Common settings:

| Variable | Default | Purpose |
|---|---:|---|
| `ACESTEP_API_HOST` | `127.0.0.1` | HTTP bind address |
| `ACESTEP_API_PORT` | `8001` | HTTP port |
| `ACESTEP_API_KEY` | empty | Optional bearer/body API key |
| `ACESTEP_BIN_DIR` | executable directory or `./acestep-bin` | Directory containing `ace-lm` and `ace-synth` |
| `ACESTEP_MODELS_DIR` | empty | Directory containing GGUF models |
| `ACESTEP_AUDIO_STORAGE` | `./storage/audio` | Completed audio |
| `ACESTEP_TMPDIR` | `./storage/tmp` | Per-task temporary files |
| `ACESTEP_QUEUE_MAXSIZE` | `200` | Maximum queued and running tasks |
| `ACESTEP_QUEUE_WORKERS` | `1` | Concurrent subprocess pipelines |

Model-specific overrides and the full endpoint contract are documented in [docs/API.md](docs/API.md).

## Runtime translation

Frontend request fields are normalized into the official C++ `AceRequest`
schema in `src/aceRequest.ts`. The proxy then runs:

```text
ace-lm --models <models-dir> --request <request.json>
ace-synth --models <models-dir> --request <request0.json> [...]
```

The LM phase is skipped for requests that already contain audio codes and for
the upstream cover, repaint, and extract modes. Model registry values are exact
GGUF filenames; logical frontend model names are resolved before the request is
written.

## Repository branches

- `main` contains current development.
- `backup` remains at the original imported baseline.
