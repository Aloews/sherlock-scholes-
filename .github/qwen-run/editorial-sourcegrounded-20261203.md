# One-shot source-grounded editorial cache refresh

Temporary trigger for one bounded local-Qwen queue operation.

- Exact source SHA: e8e2061f3918c58371613739f2d19be43a8649e5
- Worker mode: local Ollama only, no cloud
- Maximum jobs for this branch: 1
- Job: refresh the existing smart-news editorial cache from its original verified candidate payload.
- Editorial title/hook/why are generated deterministically from the verified headlines and candidate metadata; Qwen contributes rank only.
