// The android/ folder is generated in CI, so trust settings are added after `cap sync`.
import fs from 'node:fs';

const res = 'android/app/src/main/res/xml';
const manifest = 'android/app/src/main/AndroidManifest.xml';
fs.mkdirSync(res, { recursive: true });
fs.writeFileSync(
  `${res}/network_security_config.xml`,
  `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="false">
        <trust-anchors>
            <certificates src="system" />
            <certificates src="user" />
        </trust-anchors>
    </base-config>
</network-security-config>
`,
);
let xml = fs.readFileSync(manifest, 'utf8');
if (!xml.includes('android:networkSecurityConfig')) {
  xml = xml.replace('<application', '<application\n        android:networkSecurityConfig="@xml/network_security_config"');
}
if (!xml.includes('android:networkSecurityConfig')) throw new Error('Could not patch AndroidManifest.xml');
fs.writeFileSync(manifest, xml);
console.log('Android now trusts user-installed certificates (FAMS home CA).');
