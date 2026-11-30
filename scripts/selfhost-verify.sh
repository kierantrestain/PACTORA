#!/usr/bin/env bash
# End-to-end check of the Docker self-hosting path, as a customer would use
# it: clean install, owner provisioning, a stored document, a full restart,
# a backup, and a restore into a brand-new install that must give back the
# same document byte for byte. Used by CI (.github/workflows/selfhost.yml)
# and runnable by hand from the repository folder:
#
#   scripts/selfhost-verify.sh
#
# PACTORA_SKIP_BUILD=1 uses an already built pactora:local image.
# KEEP=1 leaves both test installs running for inspection.
set -euo pipefail

port="${VERIFY_PORT:-18080}"
app="http://localhost:${port}"
work="$(mktemp -d)"
envfile="$work/verify.env"
first="pactora-verify-a-$$"
second="pactora-verify-b-$$"
owner_email="owner@verify.example"
owner_password="verify-only passphrase $(openssl rand -hex 6)"

cat > "$envfile" <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 24)
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
CRON_SECRET=$(openssl rand -hex 24)
APP_URL=${app}
PACTORA_PORT=${port}
PACTORA_IMAGE=pactora:local
# The breach check needs api.pwnedpasswords.com, which a CI runner or a
# sandbox may not reach. A real install keeps it on.
PASSWORD_BREACH_CHECK=off
EOF

compose() {
  docker compose -p "$1" -f docker-compose.selfhost.yml --env-file "$envfile" "${@:2}"
}

cleanup() {
  if [ "${KEEP:-}" != "1" ]; then
    compose "$first" down -v >/dev/null 2>&1 || true
    compose "$second" down -v >/dev/null 2>&1 || true
    rm -rf "$work"
  fi
}
trap cleanup EXIT

step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }

sign_in() {
  rm -f "$work/cookies"
  local status
  status=$(curl -s -o "$work/signin.json" -w '%{http_code}' -c "$work/cookies" \
    -H "Origin: ${app}" -H 'content-type: application/json' \
    -d "{\"email\":\"${owner_email}\",\"password\":\"${owner_password}\"}" \
    "${app}/api/auth/sign-in/email")
  [ "$status" = "200" ] || fail "sign-in answered $status: $(cat "$work/signin.json")"
}

document_hash() {
  curl -sf -b "$work/cookies" "${app}/api/envelopes/$1/document" | sha256sum | cut -d' ' -f1
}

# A one-page PDF with a correct cross-reference table, made without any
# dependency so the script runs on a bare server.
make_pdf() {
  node - "$1" <<'NODE'
const fs = require("node:fs");
const objects = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
  null,
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
];
const text = "BT /F1 24 Tf 72 700 Td (PACTORA self-host verification) Tj ET";
objects[3] = `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
let out = "%PDF-1.7\n";
const offsets = [];
objects.forEach((body, index) => {
  offsets.push(out.length);
  out += `${index + 1} 0 obj\n${body}\nendobj\n`;
});
const xref = out.length;
out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
fs.writeFileSync(process.argv[2], out);
NODE
}

if [ "${PACTORA_SKIP_BUILD:-}" != "1" ]; then
  step "Building the image"
  docker build -t pactora:local .
fi

step "Clean install"
compose "$first" up -d --wait
curl -sf "${app}/api/health" | grep -q '"ok"' || fail "health check"
echo "health: ok"

step "Owner provisioning from the server"
compose "$first" exec -T -e OWNER_PASSWORD="$owner_password" app \
  npm run --silent owner:provision -- --email "$owner_email" --name "Verify Owner"
sign_in
echo "owner signed in"

step "Storing a document"
make_pdf "$work/agreement.pdf"
envelope=$(curl -sf -b "$work/cookies" -H "Origin: ${app}" \
  -F title="Self-host verification" -F "file=@$work/agreement.pdf;type=application/pdf" \
  "${app}/api/envelopes" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(j.id??j.envelope?.id??j.envelopeId)})')
[ -n "$envelope" ] && [ "$envelope" != "undefined" ] || fail "no envelope id"
before=$(document_hash "$envelope")
echo "envelope $envelope, document sha256 $before"

step "Scheduled jobs"
status=$(curl -s -o /dev/null -w '%{http_code}' \
  -H "Authorization: Bearer $(grep ^CRON_SECRET= "$envfile" | cut -d= -f2)" \
  "${app}/api/internal/email")
[ "$status" = "200" ] || [ "$status" = "204" ] || fail "email job answered $status"
compose "$first" ps --status running --services | grep -qx scheduler || fail "scheduler not running"
echo "email job: $status; scheduler running"

step "Full restart (down and up, volumes kept)"
compose "$first" down
compose "$first" up -d --wait
sign_in
[ "$(document_hash "$envelope")" = "$before" ] || fail "document changed across restart"
echo "data persisted"

step "Backup"
COMPOSE_PROJECT_NAME="$first" ENV_FILE="$envfile" scripts/selfhost-backup.sh "$work/backups" >/dev/null
backup=$(ls -d "$work"/backups/pactora-*)
echo "backup: $(cat "$backup/SHA256SUMS" | wc -l) files checked"
compose "$first" down -v

step "Restore into a new install"
COMPOSE_PROJECT_NAME="$second" ENV_FILE="$envfile" scripts/selfhost-restore.sh "$backup" >/dev/null
curl -sf "${app}/api/health" | grep -q '"ok"' || fail "health after restore"
sign_in
after=$(document_hash "$envelope")
[ "$after" = "$before" ] || fail "restored document differs ($after)"
echo "restored document sha256 $after (identical)"

printf '\nSELF-HOST VERIFICATION PASSED\n'
