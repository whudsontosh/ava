// Digital Asset Links for Ava for Android (github.com/whudsontosh/ava-android): this file tells Chrome that the app
// with this package name and signing key may show Ava's phone app full screen (as a Trusted Web Activity). Without
// it, the app still works but shows a small address bar. The fingerprint is public (it identifies the signing
// key, it isn't the key); it must match ava-android's signing-fingerprint.txt.
export const ANDROID_PACKAGE = 'io.github.whudsontosh.ava';
export const ANDROID_FINGERPRINTS = ['AB:9D:29:D3:67:B0:E1:A3:12:0E:CA:AD:DB:E4:BC:7D:C8:4A:80:0C:A9:FD:9E:7C:6E:8F:75:C4:3A:6C:24:34'];
export const ANDROID_APP_URL = 'https://github.com/whudsontosh/ava-android/releases/latest';

export function assetLinks() {
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: ANDROID_FINGERPRINTS },
  }];
}
