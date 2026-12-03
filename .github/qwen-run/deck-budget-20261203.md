# One-shot Qwen verification for the larger JSON budget

This temporary branch exists only to trigger one bounded local worker run against the current main worker implementation.

- Main source SHA: cda324a517ea4e850f08376c8c5b2d7379ba9add
- Model: qwen2.5:3b via local Ollama
- Cloud inference: disabled
- Maximum jobs: 4
- The worker must fail the workflow if any claimed job fails or is requeued.
