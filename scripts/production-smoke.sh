#!/usr/bin/env bash
# Smoke test of a running PACTORA deployment, hosted or self-hosted. Read-only
# unless SMOKE_EMAIL and SMOKE_PASSWORD are set, in which case it also signs
# in, stores a draft document, downloads it, and deletes the draft again.
#
#   scripts/production-smoke.sh https://sign.example.com
#   SMOKE_EMAIL=you@example.com SMOKE_PASSWORD=… scripts/production-smoke.sh https://sign.example.com
#
# It never creates an account. On a fresh public install it checks that the
# owner cannot be claimed without the provisioning token.
set -uo pipefail

base="${1:?Usage: scripts/production-smoke.sh <https://your-deployment>}"
base="${base%/}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0

check() {
  if [ "$2" = "ok" ]; then printf 'PASS  %s\n' "$1"; else printf 'FAIL  %s (%s)\n' "$1" "$2"; failures=$((failures + 1)); fi
}

status_of() { curl -s -o "$work/body" -w '%{http_code}' "$@"; }

# Health and database.
code=$(status_of "$base/api/health")
grep -q '"status":"ok"' "$work/body" && [ "$code" = "200" ] && check "health and database" ok || check "health and database" "HTTP $code $(head -c 120 "$work/body")"

# Public pages answer without any hosting-provider sign-in in front of them.
for path in /login /signup /forgot-password /verify /signer-privacy /electronic-signatures; do
  code=$(status_of "$base$path")
  if [ "$code" = "200" ] && ! grep -qi "vercel.com/sso\|Vercel Authentication" "$work/body"; then
    check "public page $path" ok
  else
    check "public page $path" "HTTP $code"
  fi
done

# A signer's link must reach PACTORA itself (an unknown token gets PACTORA's
# own answer, never a hosting sign-in wall).
code=$(status_of "$base/sign/smoke-test-unknown-token-0000000000000000")
if grep -q "PACTORA\|signing link" "$work/body" && ! grep -qi "vercel.com/sso" "$work/body"; then
  check "signing links reachable by the public (HTTP $code)" ok
else
  check "signing links reachable by the public" "HTTP $code"
fi

# Security headers.
headers=$(curl -sI "$base/login")
for header in content-security-policy strict-transport-security x-content-type-options x-frame-options referrer-policy; do
  echo "$headers" | grep -qi "^$header:" && check "header $header" ok || check "header $header" missing
done

# Owner protection: on a fresh public install, no claim without the token.
code=$(status_of -X POST -H 'content-type: application/json' \
  -d '{"name":"Smoke Test","email":"smoke@example.invalid","password":"smoke test passphrase 0000"}' \
  "$base/api/register")
case "$code" in
  403) grep -q provisioning_required "$work/body" && check "owner claim without token refused" ok || check "owner claim without token refused" "$(head -c 120 "$work/body")" ;;
  409) check "owner already exists (claim refused)" ok ;;
  201) check "owner claim without token refused" "ACCOUNT WAS CREATED: install is open (local or PACTORA_ACCESS_PROTECTED)" ;;
  *) check "owner claim without token refused" "HTTP $code" ;;
esac

if grep -q '"tokenAccepted":true' "$work/body"; then
  code=$(status_of -X POST -H 'content-type: application/json' \
    -d "{\"name\":\"Smoke Test\",\"email\":\"smoke@example.invalid\",\"password\":\"smoke test passphrase 0000\",\"provisioningToken\":\"wrong-$(openssl rand -hex 16)\"}" \
    "$base/api/register")
  [ "$code" = "403" ] && grep -q invalid_provisioning_token "$work/body" && check "wrong owner token refused" ok || check "wrong owner token refused" "HTTP $code"
fi

# Scheduled email retries answer (anonymous calls are rate limited).
code=$(status_of "$base/api/internal/email")
case "$code" in 200|204|429) check "email retry job reachable (HTTP $code)" ok ;; *) check "email retry job" "HTTP $code" ;; esac

if [ -n "${SMOKE_EMAIL:-}" ] && [ -n "${SMOKE_PASSWORD:-}" ]; then
  code=$(curl -s -o "$work/body" -w '%{http_code}' -c "$work/cookies" -H "Origin: $base" \
    -H 'content-type: application/json' \
    -d "$(node -e 'console.log(JSON.stringify({email:process.env.SMOKE_EMAIL,password:process.env.SMOKE_PASSWORD}))')" \
    "$base/api/auth/sign-in/email")
  [ "$code" = "200" ] && check "sign in" ok || check "sign in" "HTTP $code"

  printf '%%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%%%EOF\n' > "$work/smoke.pdf"
  code=$(curl -s -o "$work/body" -w '%{http_code}' -b "$work/cookies" -H "Origin: $base" \
    -F title="Smoke test (safe to delete)" -F "file=@$work/smoke.pdf;type=application/pdf" "$base/api/envelopes")
  envelope=$(node -e 'try{console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).envelopeId??"")}catch{console.log("")}' "$work/body")
  [ "$code" = "201" ] && [ -n "$envelope" ] && check "store a document" ok || check "store a document" "HTTP $code $(head -c 160 "$work/body")"

  if [ -n "$envelope" ]; then
    code=$(curl -s -o "$work/download.pdf" -w '%{http_code}' -b "$work/cookies" "$base/api/envelopes/$envelope/document")
    [ "$code" = "200" ] && head -c 5 "$work/download.pdf" | grep -q '%PDF' && check "retrieve the document" ok || check "retrieve the document" "HTTP $code"
    code=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE -b "$work/cookies" -H "Origin: $base" "$base/api/envelopes/$envelope")
    case "$code" in 200|204) check "delete the draft" ok ;; *) check "delete the draft" "HTTP $code" ;; esac
  fi
fi

echo
if [ "$failures" -eq 0 ]; then echo "SMOKE TEST PASSED ($base)"; else echo "SMOKE TEST FAILED: $failures check(s) ($base)"; exit 1; fi
