# Security Policy

## Reporting a vulnerability

Please report a vulnerability privately through GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue or pull request for it.

Include the affected file or command, the steps to reproduce, and the impact you expect. The report stays private between you and the maintainer until a fix is released.

## Scope

In scope: the code this repository ships and runs on a user's machine, which means the scripts under `scripts/`, the hooks, the mods under `mods/`, and the installers (`install.sh`, `install.ps1`, and the other install channels).

Out of scope: third-party tools the pipeline calls (agent harnesses, MCP servers, graphify, Pagefind); please report those to their own projects.

## Supported versions

Only the `main` branch is supported. Fixes land on `main`; older commits and tags get no backports.
