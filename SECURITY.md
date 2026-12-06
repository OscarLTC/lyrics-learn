# Security policy

## Supported versions

Only the latest commit on `master` receives fixes.

## Reporting a vulnerability

Please do not open a public issue for security problems.

Report them privately through [GitHub's private vulnerability reporting](https://github.com/OscarLTC/lyrics-learn/security/advisories/new). Include the affected file or endpoint, steps to reproduce and the impact you expect.

You should receive a reply within 7 days. Once a fix is ready, the advisory is published with credit to the reporter unless you prefer to stay anonymous.

## Scope

Lyric Lane is designed to run locally on `127.0.0.1`. It has no user accounts, and its library is shared by anyone who can reach the server. Exposing it to the Internet without a reverse proxy and authentication is not a supported configuration.
