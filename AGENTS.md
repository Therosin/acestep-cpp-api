# Agent / contributor notes

- This project is only an ACE-Step 1.5-compatible HTTP API proxy for `acestep.cpp`.
- Keep the runtime artifact small: releases contain the compiled API executable, not an `acestep.cpp` runtime bundle or frontend.
- Preserve the public API contract across `src/`, `docs/`, and `test/`.
- The intended deployment places `acestep-api` beside the official `ace-lm` and `ace-synth` executables.
