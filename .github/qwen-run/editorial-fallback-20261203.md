# One-shot local Qwen verification for the editorial fallback

Temporary trigger branch for one bounded run of the local AI queue worker.

- Exact main source SHA: dc18a8ce7668af03a242e99e555f3c18828da6c7
- Ollama model: qwen2.5:3b
- Ollama cloud mode: disabled
- Maximum jobs: 4
- Verifies source-grounded editorial fallback for invalid/truncated JSON.
- Workflow must fail if any claimed job cannot be persisted.
