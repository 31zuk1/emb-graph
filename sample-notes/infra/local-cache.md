# Local Cache Strategy

Embedding caching can reduce API cost.
Store hash(content) and vector by file path, then skip unchanged files.

Requirements:
- Invalidate on file edits
- Handle renamed files
- Use bounded cache size
