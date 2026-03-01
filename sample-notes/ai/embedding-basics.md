# Embedding Basics

Embedding converts text into a dense vector where similar meanings become nearby points.
For graph view experiments, cosine similarity is usually enough for an initial PoC.

Key points:
- Keep chunk size stable.
- Store model name with vectors.
- Recompute when markdown content changes.
