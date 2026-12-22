#!/bin/zsh
# Signs the Mac app with MAC_SIGNING_KEY and the certificate and profile from mac-signing.mjs, then checks it. macOS
# refuses to open an app whose profile doesn't cover its entitlements, so the last check opens it.
set -e
app=$1
team=MHPUSV6BZN
cd "${0:A:h}/.."
private=$(mktemp -d)
keychain=$private/signing.keychain-db
trap 'security delete-keychain $keychain 2>/dev/null || true; rm -rf $private' EXIT

# The key reaches codesign through a keychain that lasts as long as this script.
password=$(uuidgen)
(umask 077 && print -r -- "$MAC_SIGNING_KEY" > $private/key.pem)
unset MAC_SIGNING_KEY
/usr/bin/openssl x509 -inform der -in $RUNNER_TEMP/signing.cer -out $private/cert.pem
/usr/bin/openssl pkcs12 -export -inkey $private/key.pem -in $private/cert.pem -out $private/signing.p12 -passout pass:$password
curl -fsS --retry 3 https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer -o $private/ca.cer
security create-keychain -p $password $keychain
security set-keychain-settings $keychain
security unlock-keychain -p $password $keychain
security import $private/signing.p12 -k $keychain -P $password -T /usr/bin/codesign >/dev/null
security import $private/ca.cer -k $keychain >/dev/null
security set-key-partition-list -S apple-tool:,apple: -s -k $password $keychain >/dev/null
# codesign looks for the rest of the certificate chain in the search list.
security list-keychains -d user -s $keychain ${(f)"$(security list-keychains -d user | sed 's/^ *"//; s/"$//')"}
rm $private/key.pem $private/signing.p12

# Xcode would add these two itself.
cp macos/Mac.entitlements $private/app.entitlements
plutil -insert 'com\.apple\.application-identifier' -string $team.dev.tinyharness.mac $private/app.entitlements
plutil -insert 'com\.apple\.developer\.team-identifier' -string $team $private/app.entitlements
cp $RUNNER_TEMP/signing.provisionprofile $app/Contents/embedded.provisionprofile
identity=$(/usr/bin/openssl x509 -in $private/cert.pem -noout -fingerprint -sha1 | sed 's/.*=//; s/://g')
codesign --force --sign $identity --keychain $keychain --options runtime --timestamp --entitlements $private/app.entitlements $app

codesign --verify --strict --verbose=2 $app
codesign -dv --verbose=2 $app 2>&1 | tee $private/signature
grep -Fxq "TeamIdentifier=$team" $private/signature
grep -Fq 'Authority=Developer ID Application' $private/signature
codesign -d --entitlements - --xml $app 2>/dev/null | grep -Fq 'applinks:tiny-harness.ivo-elbert1.workers.dev'

$app/Contents/MacOS/tiny-harness &
running=$!
sleep 8
kill $running 2>/dev/null || { echo "macOS closed the signed app. Check that its profile covers Mac.entitlements." >&2; exit 1; }
wait $running 2>/dev/null || true
echo "The signed app opens."
