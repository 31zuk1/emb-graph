# Deploy Playbook

For releases, build renderer assets and package electron app separately.
Keep environment configuration out of the repository.

Steps:
- Build production bundle.
- Run smoke tests on macOS and Windows.
- Publish signed artifacts.
