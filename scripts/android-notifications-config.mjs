// Applies FAMS Android-only native notifications plugin, receivers, services,
// permissions, and WorkManager dependency to the generated android/ folder in CI.
// Must run AFTER scripts/android-network-config.mjs (never replaces it).
import fs from 'node:fs';
import path from 'node:path';

export function applyAndroidNotificationsConfig(rootDir = process.cwd()) {
  const srcJavaDir = path.join(rootDir, 'android-native', 'java', 'com', 'family', 'fams', 'notifications');
  const destJavaDir = path.join(rootDir, 'android', 'app', 'src', 'main', 'java', 'com', 'family', 'fams', 'notifications');
  const manifestPath = path.join(rootDir, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  const mainActivityPath = path.join(rootDir, 'android', 'app', 'src', 'main', 'java', 'com', 'family', 'fams', 'MainActivity.java');
  const gradlePath = path.join(rootDir, 'android', 'app', 'build.gradle');

  // 1. Copy native Java plugin & helpers
  fs.mkdirSync(destJavaDir, { recursive: true });
  const javaFiles = fs.readdirSync(srcJavaDir).filter((f) => f.endsWith('.java'));
  if (javaFiles.length === 0) {
    throw new Error(`No Java notification source files found in ${srcJavaDir}`);
  }
  for (const file of javaFiles) {
    fs.copyFileSync(path.join(srcJavaDir, file), path.join(destJavaDir, file));
  }

  // 2. Register FamsNotificationsPlugin in MainActivity.java (idempotent)
  if (!fs.existsSync(mainActivityPath)) {
    throw new Error(`MainActivity.java not found at ${mainActivityPath}`);
  }
  let mainActivity = fs.readFileSync(mainActivityPath, 'utf8');
  if (!mainActivity.includes('import android.os.Bundle;')) {
    mainActivity = mainActivity.replace(
      'package com.family.fams;',
      'package com.family.fams;\n\nimport android.os.Bundle;\nimport com.family.fams.notifications.FamsNotificationsPlugin;',
    );
  } else if (!mainActivity.includes('FamsNotificationsPlugin')) {
    mainActivity = mainActivity.replace(
      'import android.os.Bundle;',
      'import android.os.Bundle;\nimport com.family.fams.notifications.FamsNotificationsPlugin;',
    );
  }

  if (!mainActivity.includes('registerPlugin(FamsNotificationsPlugin.class)')) {
    if (/protected\s+void\s+onCreate\s*\(\s*Bundle\s+\w+\s*\)\s*\{/.test(mainActivity) || /public\s+void\s+onCreate\s*\(\s*Bundle\s+\w+\s*\)\s*\{/.test(mainActivity)) {
      mainActivity = mainActivity.replace(
        /super\.onCreate\((\w+)\);/,
        'registerPlugin(FamsNotificationsPlugin.class);\n        super.onCreate($1);',
      );
    } else {
      mainActivity = mainActivity.replace(
        /public class MainActivity extends BridgeActivity\s*\{/,
        [
          'public class MainActivity extends BridgeActivity {',
          '    @Override',
          '    public void onCreate(Bundle savedInstanceState) {',
          '        registerPlugin(FamsNotificationsPlugin.class);',
          '        super.onCreate(savedInstanceState);',
          '    }',
        ].join('\n'),
      );
    }
  }
  if (!mainActivity.includes('registerPlugin(FamsNotificationsPlugin.class)')) {
    throw new Error('Could not register FamsNotificationsPlugin in MainActivity.java');
  }
  fs.writeFileSync(mainActivityPath, mainActivity, 'utf8');

  // 3. Patch AndroidManifest.xml with permissions, receivers, and foreground services (idempotent)
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`AndroidManifest.xml not found at ${manifestPath}`);
  }
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  const requiredPermissions = [
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.SCHEDULE_EXACT_ALARM',
    'android.permission.RECEIVE_BOOT_COMPLETED',
    'android.permission.WAKE_LOCK',
    'android.permission.VIBRATE',
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
  ];
  const missingPerms = requiredPermissions.filter((p) => !manifest.includes(p));
  if (missingPerms.length > 0) {
    const permXml = missingPerms.map((p) => `    <uses-permission android:name="${p}" />`).join('\n');
    manifest = manifest.replace('<application', `${permXml}\n\n    <application`);
  }

  const componentsToEnsure = [
    {
      marker: 'com.family.fams.notifications.FamsAlarmReceiver',
      xml: '        <receiver android:name="com.family.fams.notifications.FamsAlarmReceiver" android:exported="false" />',
    },
    {
      marker: 'com.family.fams.notifications.FamsActionReceiver',
      xml: '        <receiver android:name="com.family.fams.notifications.FamsActionReceiver" android:exported="false" />',
    },
    {
      marker: 'com.family.fams.notifications.FamsHomeArrivalReceiver',
      xml: '        <receiver android:name="com.family.fams.notifications.FamsHomeArrivalReceiver" android:exported="false" />',
    },
    {
      marker: 'com.family.fams.notifications.FamsBootReceiver',
      xml: [
        '        <receiver',
        '            android:name="com.family.fams.notifications.FamsBootReceiver"',
        '            android:enabled="true"',
        '            android:exported="true">',
        '            <intent-filter>',
        '                <action android:name="android.intent.action.BOOT_COMPLETED" />',
        '                <action android:name="android.intent.action.LOCKED_BOOT_COMPLETED" />',
        '                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />',
        '                <action android:name="android.intent.action.TIME_SET" />',
        '                <action android:name="android.intent.action.TIMEZONE_CHANGED" />',
        '            </intent-filter>',
        '        </receiver>',
      ].join('\n'),
    },
    {
      marker: 'com.family.fams.notifications.FamsTimerService',
      xml: [
        '        <service',
        '            android:name="com.family.fams.notifications.FamsTimerService"',
        '            android:exported="false"',
        '            android:foregroundServiceType="dataSync" />',
      ].join('\n'),
    },
    {
      marker: 'com.family.fams.notifications.FamsInstantService',
      xml: [
        '        <service',
        '            android:name="com.family.fams.notifications.FamsInstantService"',
        '            android:exported="false"',
        '            android:foregroundServiceType="dataSync" />',
      ].join('\n'),
    },
  ];

  const missingComponents = componentsToEnsure
    .filter((c) => !manifest.includes(c.marker))
    .map((c) => c.xml);

  if (missingComponents.length > 0) {
    manifest = manifest.replace(
      '</application>',
      `${missingComponents.join('\n')}\n    </application>`,
    );
  }
  fs.writeFileSync(manifestPath, manifest, 'utf8');

  // 4. Add WorkManager runtime dependency to android/app/build.gradle (idempotent)
  if (!fs.existsSync(gradlePath)) {
    throw new Error(`build.gradle not found at ${gradlePath}`);
  }
  let gradle = fs.readFileSync(gradlePath, 'utf8');
  if (!gradle.includes('androidx.work:work-runtime')) {
    gradle = gradle.replace(
      /dependencies\s*\{/,
      'dependencies {\n    implementation "androidx.work:work-runtime:2.9.1"',
    );
    fs.writeFileSync(gradlePath, gradle, 'utf8');
  }

  return { copiedJavaFiles: javaFiles.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = applyAndroidNotificationsConfig(process.cwd());
  console.log(`Applied FAMS Android notifications plugin (${result.copiedJavaFiles} Java files, manifest, MainActivity, WorkManager).`);
}
