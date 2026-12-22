# The rules a P9 pull request is checked against before review, in one place. Two readers source this file:
# the pr-ready workflow (on every contributor PR, from main's copy) and the owner's prflow (at push and merge time).
# It sets variables and one function; it runs nothing. The caller defines miss() and sets ADD ("path: added line",
# one per added line) before calling check_extra.

TEST_DIR=test/
# The body answers each of these: which existing path does almost this, what new kind of thing it adds.
BODY_ASKS=("existing path" "new kind")
# A body and the PR's commit messages (the squash message is built from them) say what changed and how it was tested.
# No dev-space run ids or local paths. No list of what is left undone: what can be fixed now is fixed in the PR, and the
# rest goes to its own row or issue. No internal discussion: chat or Ask ids, relays, quotes. An approval is only the
# generic line "Approved by the owner (REVIEW.md rule 10)."; where it came from and the owner's words stay in the row.
BODY_DENY='[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{6}|/ho''me/|~/|[Ww]eakest part|[Nn]ot done:'  # split so the source scan does not read it as a path
BODY_DENY+='|via Capcom|[Cc]hat [0-9a-f]{8}\b|[Aa]sk [0-9a-f]{8}\b|[Aa]pproved by the owner( [^(]|:| \([^R])|\(REVIEW\.md rule 10([^)]|\)\.?\**([^.[:space:]*]|[[:space:]]+[^[:space:]])|\)\.\.)|[Tt]he owner( chose|:| said| asked| approved)'
# What a body names as its row: a plan row (O123) or a GitHub issue (#123).
ROW_RX='\bO[0-9]{3}\b|#[0-9]+\b'

# Review's repeat findings, caught before review.
check_extra() {
  local FIX ROWC
  FIX=$(echo "$ADD" | grep -E '^apps/web/src/next/' | grep -E -- '-\[(#[0-9a-fA-F]{3,8}|[0-9.]+px|rgba?\()|(fontSize|color|background)[[:space:]]*:[[:space:]]*["'"'"']?(#|[0-9.]+px|rgb)')
  [ -z "$FIX" ] || miss "fixed size or colour in /next code; use the theme tokens (text-xs, text-sm, the colour tokens):
$FIX"
  ROWC=$(echo "$ADD" | grep -E '(([^:]|^)//|/\*|^[^:]+: *\*).*(\b[ORC][0-9]{2,3}\b|\b1[0-9]{2}[a-z][0-9]?\b|#[0-9]{3,4}\b|\b20[0-9]{2}-[0-9]{2}-[0-9]{2}\b)')
  [ -z "$ROWC" ] || miss "a row, PR or issue number or a date in a code comment; say what and why, the history lives in git:
$ROWC"
}
