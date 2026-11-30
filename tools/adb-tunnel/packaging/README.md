# Local stc packaging

## Contents

- [Destiny](#destiny)
- [Project structure](#project-structure)
- [Stack and tools](#stack-and-tools)
- [Build the archive](#build-the-archive)
- [Test the Homebrew formula](#test-the-homebrew-formula)

## Destiny

These tools build a versioned `stc` client archive and generate a matching Homebrew formula from the archive's checksum. The archive bundles the locked `ws` dependency and its license. Homebrew supplies the Node.js runtime.

## Project structure

```text
.
├── archive.mts          # Writes and reads the portable archive format
├── build-release.mts    # Builds the archive, manifest and checksum
├── generate-formula.mts # Verifies the archive and fills the formula template
├── stage-release.mts    # Installs verified files to an isolated test prefix
├── stc.rb.in            # Defines the macOS Homebrew installation and smoke test
└── test/                # Checks packaging, staging and reproducibility
```

## Stack and tools

| Tool | Role |
| --- | --- |
| Node.js and npm | Build the archive from locked inputs |
| SHA-256 | Binds the manifest and formula to the build artifact |
| Ruby and Homebrew | Validate and exercise the generated formula on macOS |

## Build the archive

Run from the repository root with Node.js 22.18 or later and npm.

```sh
release_dir="$(mktemp -d)"
version="$(node -p 'require("./tools/adb-tunnel/package.json").version')"
node tools/adb-tunnel/packaging/build-release.mts --out "$release_dir"
node tools/adb-tunnel/packaging/stage-release.mts \
  --artifact "$release_dir/stc-$version.tar.gz" \
  --prefix "$release_dir/staged"
"$release_dir/staged/bin/stc" --version
"$release_dir/staged/bin/stc" adb list --help
```

The builder emits a portable tarball, its SHA-256 and a manifest with the version and per-file hashes. Use `--offline` after downloading the locked dependency to npm's cache. The staging helper takes a new prefix and verifies the manifest before installing files.

## Test the Homebrew formula

On a disposable Mac or a Mac set up for Homebrew formula development, create a local tap. Use the same `release_dir` and `version` values as above.

```sh
brew tap-new --no-git local/stc-test
tap_dir="$(brew --repository local/stc-test)"
node tools/adb-tunnel/packaging/generate-formula.mts \
  --artifact "$release_dir/stc-$version.tar.gz" \
  --out "$tap_dir/Formula/stc.rb"
brew install --build-from-source local/stc-test/stc
brew test local/stc-test/stc
stc --version
```

When the trial is complete, remove its formula and tap with `brew uninstall local/stc-test/stc` and `brew untap local/stc-test`. A distributed formula uses `generate-formula.mts --url` with the immutable HTTPS URL for the verified archive. For a real device check, follow the [STF and gateway test guide](../README.md#test-with-a-physical-device).
