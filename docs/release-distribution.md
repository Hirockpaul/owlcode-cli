# OwlCode CLI release and installation architecture

OwlCode publishes signed CLI archives as **GitHub Release assets** on the public
repository `Hirockpaul/owlcode-cli`. Nothing depends on a cloud account or
credentials: the repository must stay public for anonymous downloads to work.

## Release assets

Every release `v<VERSION>` has these assets:

```text
owlcode_<VERSION>_linux_x64.tar.gz
owlcode_<VERSION>_linux_arm64.tar.gz
owlcode_<VERSION>_windows_x64.zip
owlcode_<VERSION>_macos_x64.tar.gz
owlcode_<VERSION>_macos_arm64.tar.gz
release-manifest.json        # version, filename, size and SHA-256 of each archive
release-manifest.json.asc    # detached GPG signature of the manifest
owlcode-signing-key.asc      # public signing key
version.txt                  # bare version, for example 1.0.13
owlcode-config.json          # public client bootstrap settings
install.sh                   # the installer, as of this release
```

URLs follow GitHub's standard layout:

```text
https://github.com/Hirockpaul/owlcode-cli/releases/download/v<VERSION>/<file>   # a specific release
https://github.com/Hirockpaul/owlcode-cli/releases/latest/download/<file>       # newest stable release
```

`latest` always means the newest non-prerelease. Tags with a prerelease suffix
(for example `v1.1.0-rc.1`) are published as prereleases and never become
`latest`.

## Publishing

`.github/workflows/release.yml` runs for `v*` tags and verifies that the tag
exactly matches the root `package.json` version (`v1.0.13` ↔ `1.0.13`). It
builds all targets, generates and signs the manifest, then creates the GitHub
release with all assets and verifies that each one is present.

Releases are immutable by default: if a release for the tag already exists the
workflow fails. A manual dispatch may replace it only with `force: true` and an
exact `confirm_release_tag`. Do not remove this guard.

The workflow needs the GPG signing secrets and the public client variables
(`GPG_KEY_ID`, `OWLCODE_PUBLIC_API_URL`, `CLERK_FRONTEND_API`,
`CLERK_OAUTH_CLIENT_ID`) in the `release` environment. It uses the built-in
`GITHUB_TOKEN`; no AWS credentials are needed.

To publish a release:

```bash
# 1. set "version" in package.json (for example 1.0.13) and merge it to main
# 2. tag and push
git tag v1.0.13 && git push origin v1.0.13
```

## Installer and updater

`install.sh` reads `version.txt` from `latest`, downloads the signing key and
manifest for that version, verifies the key's full 40-character fingerprint in an
isolated `GNUPGHOME`, verifies the detached manifest signature, validates the
artifact name, size and SHA-256, and only then installs the binary.

```bash
curl -fsSL https://github.com/Hirockpaul/owlcode-cli/releases/latest/download/install.sh | bash
```

`owlcode update` downloads `latest/download/install.sh` and runs it. Set
`OWLCODE_RELEASE_BASE_URL` (the `.../releases` URL) to test against another
repository or mirror with the same layout.

Installed copies older than the first GitHub release still point their updater at
the previous bucket; reinstall them once with the command above.

The CLI also fetches `owlcode-config.json` from `latest` on startup to learn the
public API URL and Clerk OAuth client ID. It is cached in `~/.owlcode/config.json`
and failures are non-fatal.

## Legacy server download API

The server still contains `/downloads/...` routes that redirect to presigned S3
URLs (`packages/server/src/routes/downloads.ts`). They are no longer used by the
installer or updater and require AWS credentials and `S3_BUCKET` on the server.
