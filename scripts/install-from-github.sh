#!/bin/sh
# Installs or updates Git Branch Manager from GitHub Releases.
# Needs only sh, curl, a checksum tool and the VS Code CLI.

set -eu

REPO="${GBM_REPO:-keltanas/git-branch-manager}"
TAG=""

usage() {
	cat <<EOF
Usage: sh install-from-github.sh [--tag] [vX.Y.Z]

Downloads the .vsix from the latest GitHub release (or the given tag), checks
it against SHA256SUMS.txt and installs it with the VS Code CLI.

Options:
  -t, --tag <tag>   Install a specific release tag (vX.Y.Z)
  -h, --help         Show this help

Environment:
  GBM_REPO           owner/repo to use instead of $REPO
EOF
}

need() {
	command -v "$1" >/dev/null 2>&1
}

while [ $# -gt 0 ]; do
	case "$1" in
		-h|--help)
			usage
			exit 0
			;;
		-t|--tag)
			[ $# -ge 2 ] || { echo "Missing value for $1" >&2; exit 2; }
			TAG="$2"
			shift 2
			;;
		--tag=*)
			TAG="${1#--tag=}"
			shift
			;;
		-*)
			echo "Unknown option: $1" >&2
			usage >&2
			exit 2
			;;
		*)
			[ -z "$TAG" ] || { echo "Only one tag is accepted" >&2; exit 2; }
			TAG="$1"
			shift
			;;
	esac
done

need curl || { echo "curl is required" >&2; exit 1; }

if [ -n "$TAG" ]; then
	case "$TAG" in
		v*) ;;
		*) TAG="v$TAG" ;;
	esac
else
	TAG=$(curl -fsSL -o /dev/null -w '%{url_effective}' \
		"https://github.com/$REPO/releases/latest" | sed -n 's#.*/tag/##p') || true
	[ -n "$TAG" ] || { echo "Could not determine the latest release tag" >&2; exit 1; }
fi

VERSION=${TAG#v}
VSIX="git-branch-manager-$VERSION.vsix"
BASE="https://github.com/$REPO/releases/download/$TAG"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/git-branch-manager.XXXXXX")
trap 'rm -rf "$TMP"' 0 1 2 15

echo "Downloading $VSIX ($TAG)…"
curl -fsSL "$BASE/$VSIX" -o "$TMP/$VSIX"
curl -fsSL "$BASE/SHA256SUMS.txt" -o "$TMP/SHA256SUMS.txt"

EXPECTED=$(awk -v name="$VSIX" '$2 == name { print $1; exit }' "$TMP/SHA256SUMS.txt")
[ -n "$EXPECTED" ] || { echo "No checksum for $VSIX in SHA256SUMS.txt" >&2; exit 1; }

if need sha256sum; then
	ACTUAL=$(sha256sum "$TMP/$VSIX" | awk '{ print $1 }')
elif need shasum; then
	ACTUAL=$(shasum -a 256 "$TMP/$VSIX" | awk '{ print $1 }')
else
	echo "Need sha256sum or shasum to verify the download" >&2
	exit 1
fi

if [ "$EXPECTED" != "$ACTUAL" ]; then
	echo "Checksum mismatch: expected $EXPECTED, got $ACTUAL" >&2
	exit 1
fi
echo "Checksum verified."

find_code() {
	for candidate in \
		code \
		/usr/share/code/bin/code \
		/snap/bin/code \
		/usr/bin/code \
		"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
		"${HOME:-}/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
		"/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code" \
		"${HOME:-}/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code"
	do
		case "$candidate" in
			*/*) [ -x "$candidate" ] || continue ;;
		esac
		if "$candidate" --version >/dev/null 2>&1; then
			printf '%s' "$candidate"
			return 0
		fi
	done
	return 1
}

CODE=$(find_code) || {
	echo "The VS Code CLI was not found. In VS Code run \"Shell Command: Install 'code' command in PATH\", or install the .vsix from the Extensions view." >&2
	exit 1
}

echo "Installing $VSIX…"
NODE_OPTIONS="${NODE_OPTIONS:-} --no-deprecation" \
	"$CODE" --install-extension "$TMP/$VSIX" --force
echo "Done: $TAG installed."
