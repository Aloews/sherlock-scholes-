# Qwen queue run

Controlled manual trigger for one bounded local-Qwen queue item. The worker is constrained by `LOCAL_AI_MAX_JOBS=1`, uses `OLLAMA_NO_CLOUD=1`, and never calls a hosted model endpoint. Keep this marker branch unmerged; the run records production queue evidence only.
