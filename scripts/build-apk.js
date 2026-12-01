#!/usr/bin/env node
/**
 * 100% Pure Native Android APK Builder (Zero WebView, Zero Gradle network download)
 * - Packs offline K-line cache (.cache/klines/*_qfq.json) directly into Android assets/klines/
 * - Compiles native Android resources (including Adaptive Icon) + Java sources with local SDK & JDK
 * - Signs & verifies dist/tiancai-prover-mobile.apk
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const CACHE_KLINES_DIR = path.join(ROOT_DIR, '.cache', 'klines');
const ANDROID_DIR = path.join(ROOT_DIR, 'android');
const BUILD_DIR = path.join(ANDROID_DIR, 'build');
const ASSETS_KLINES_DIR = path.join(BUILD_DIR, 'assets', 'klines');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const OUTPUT_APK = path.join(DIST_DIR, 'tiancai-prover-mobile.apk');

const VERSION_CODE = '120';
const VERSION_NAME = '1.2.0';
const MIN_SDK = '24';
const TARGET_SDK = '35';

function fail(msg) {
  console.error('[build-apk] ERROR:', msg);
  process.exit(1);
}

function findSdkRoot() {
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    'C:\\Users\\98422\\AppData\\Local\\Android\\Sdk',
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'build-tools')) && fs.existsSync(path.join(dir, 'platforms'))) {
      return dir;
    }
  }
  fail('Android SDK not found. Set ANDROID_HOME or install Android SDK.');
}

function pickLatestVersionDir(parentDir, prefix = '') {
  const entries = fs.readdirSync(parentDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith(prefix))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!entries.length) fail(`No entries found in ${parentDir}`);
  return path.join(parentDir, entries[entries.length - 1]);
}

function findJdkBin() {
  const candidates = [
    process.env.JAVA_HOME && path.join(process.env.JAVA_HOME, 'bin'),
    'C:\\Program Files\\Android\\Android Studio\\jbr\\bin',
    'C:\\Program Files\\Java\\jdk-21\\bin',
    'C:\\Program Files\\Java\\jdk-17\\bin',
  ].filter(Boolean);
  for (const bin of candidates) {
    const ext = process.platform === 'win32' ? '.exe' : '';
    if (fs.existsSync(path.join(bin, 'javac' + ext)) && fs.existsSync(path.join(bin, 'jar' + ext))) {
      return bin;
    }
  }
  return ''; // fallback to PATH
}

function resolveToolchain() {
  const isWin = process.platform === 'win32';
  const exe = isWin ? '.exe' : '';
  const bat = isWin ? '.bat' : '';

  const sdkRoot = findSdkRoot();
  const buildToolsDir = pickLatestVersionDir(path.join(sdkRoot, 'build-tools'));
  const platformDir = pickLatestVersionDir(path.join(sdkRoot, 'platforms'), 'android-');
  const androidJar = path.join(platformDir, 'android.jar');
  if (!fs.existsSync(androidJar)) fail(`Missing ${androidJar}`);

  const jdkBin = findJdkBin();
  const jdkTool = (name) => (jdkBin ? path.join(jdkBin, name + exe) : name);

  return {
    sdkRoot,
    buildToolsDir,
    androidJar,
    jdkBin,
    aapt2: path.join(buildToolsDir, 'aapt2' + exe),
    d8: path.join(buildToolsDir, 'd8' + bat),
    zipalign: path.join(buildToolsDir, 'zipalign' + exe),
    apksigner: path.join(buildToolsDir, 'apksigner' + bat),
    javac: jdkTool('javac'),
    jar: jdkTool('jar'),
    keytool: jdkTool('keytool'),
  };
}

function runInAndroid(cmd, args, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  if (process.platform === 'win32' && /\.(bat|cmd)$/i.test(cmd)) {
    return execFileSync('cmd.exe', ['/d', '/s', '/c', cmd, ...args], {
      cwd: ANDROID_DIR,
      env,
      stdio: 'inherit',
    });
  }
  return execFileSync(cmd, args, {
    cwd: ANDROID_DIR,
    env,
    stdio: 'inherit',
  });
}

function collectFilesRel(baseDir, ext) {
  const out = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(ext)) {
        out.push(path.relative(ANDROID_DIR, full).replace(/\\/g, '/'));
      }
    }
  }
  walk(baseDir);
  return out;
}

function packOfflineKlines() {
  fs.mkdirSync(ASSETS_KLINES_DIR, { recursive: true });
  const items = [];
  let latestDate = '';
  let totalBars = 0;

  if (fs.existsSync(CACHE_KLINES_DIR)) {
    const files = fs.readdirSync(CACHE_KLINES_DIR)
      .filter((f) => f.endsWith('_qfq.json'))
      .sort();

    for (const fname of files) {
      const secid = fname.replace(/_qfq\.json$/, '');
      const parts = secid.split('.');
      if (parts.length !== 2) continue;
      const market = parts[0] === '116' ? 'hk' : 'a';
      const code = parts[1];

      try {
        const raw = JSON.parse(fs.readFileSync(path.join(CACHE_KLINES_DIR, fname), 'utf8'));
        const bars = Array.isArray(raw.bars) ? raw.bars : [];
        if (bars.length < 180) continue;

        const compact = new Array(bars.length);
        for (let i = 0; i < bars.length; i++) {
          const b = bars[i];
          if (Array.isArray(b)) {
            compact[i] = b;
          } else {
            compact[i] = [
              String(b.date || ''),
              Number(b.open || 0),
              Number(b.high || 0),
              Number(b.low || 0),
              Number(b.close || 0),
              Math.round(Number(b.vol || 0)),
              Math.round(Number(b.amount || 0)),
              Number(b.pctChg || 0),
              Number(b.turnover || 0),
            ];
          }
        }

        const lastDate = compact[compact.length - 1][0] || raw.latestDate || '';
        if (lastDate > latestDate) latestDate = lastDate;
        totalBars += compact.length;

        const outFile = `${secid}.json`;
        const stockName = String(raw.name || code);
        fs.writeFileSync(
          path.join(ASSETS_KLINES_DIR, outFile),
          JSON.stringify({ name: stockName, bars: compact }),
          'utf8'
        );

        items.push({ secid, code, name: stockName, market, file: outFile });
      } catch (err) {
        console.warn(`[build-apk] Skip invalid cache file ${fname}: ${err.message}`);
      }
    }
  }

  fs.writeFileSync(
    path.join(ASSETS_KLINES_DIR, 'index.json'),
    JSON.stringify({ latestDate, count: items.length, items }),
    'utf8'
  );
  console.log(`[build-apk] Packed ${items.length} offline stocks (${totalBars} bars, latest ${latestDate || 'N/A'})`);
}

function main() {
  const tc = resolveToolchain();
  console.log(`[build-apk] SDK: ${tc.sdkRoot}`);
  console.log(`[build-apk] Build-Tools: ${path.basename(tc.buildToolsDir)}`);
  console.log(`[build-apk] Platform: ${path.basename(path.dirname(tc.androidJar))}`);
  console.log(`[build-apk] JDK bin: ${tc.jdkBin || '(PATH)'}`);

  // Clean build directory
  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(BUILD_DIR, 'gen'), { recursive: true });
  fs.mkdirSync(path.join(BUILD_DIR, 'classes'), { recursive: true });
  fs.mkdirSync(path.join(BUILD_DIR, 'dex'), { recursive: true });

  // 1. Pack offline K-lines into android/build/assets/klines
  packOfflineKlines();

  // Ensure JAVA_HOME is set for d8.bat / apksigner.bat
  const javaEnv = tc.jdkBin
    ? { JAVA_HOME: path.dirname(tc.jdkBin), PATH: `${tc.jdkBin}${path.delimiter}${process.env.PATH}` }
    : {};

  // 2. Compile Android resources (relative paths to avoid Windows non-ASCII aapt2 path bug)
  console.log('[build-apk] Compiling resources with aapt2...');
  runInAndroid(tc.aapt2, ['compile', '--dir', 'res', '-o', 'build/res.zip']);

  // 3. Link resources + manifest into unsigned APK
  // Note: pack assets/ via `jar uf` below instead of `aapt2 -A` because Windows aapt2
  // writes backslashes (`assets/klines\...`) in ZIP entries which breaks Android AssetManager.
  console.log('[build-apk] Linking resources & manifest...');
  runInAndroid(tc.aapt2, [
    'link',
    '-o', 'build/app-unsigned.apk',
    '-I', tc.androidJar,
    '--manifest', 'AndroidManifest.xml',
    '--java', 'build/gen',
    '--min-sdk-version', MIN_SDK,
    '--target-sdk-version', TARGET_SDK,
    '--version-code', VERSION_CODE,
    '--version-name', VERSION_NAME,
    'build/res.zip',
  ]);

  // 4. Compile Java sources
  const javaFiles = [
    ...collectFilesRel(path.join(BUILD_DIR, 'gen'), '.java'),
    ...collectFilesRel(path.join(ANDROID_DIR, 'src'), '.java'),
  ];
  console.log(`[build-apk] Compiling ${javaFiles.length} Java files...`);
  runInAndroid(tc.javac, [
    '--release', '11',
    '-encoding', 'UTF-8',
    '-Xlint:deprecation',
    '-classpath', tc.androidJar,
    '-d', 'build/classes',
    ...javaFiles,
  ], javaEnv);

  // 5. Dex class files via d8
  const classFiles = collectFilesRel(path.join(BUILD_DIR, 'classes'), '.class');
  console.log(`[build-apk] Dexing ${classFiles.length} class files with d8...`);
  runInAndroid(tc.d8, [
    '--min-api', MIN_SDK,
    '--lib', tc.androidJar,
    '--output', 'build/dex',
    ...classFiles,
  ], javaEnv);

  // 6. Add classes.dex and assets/ (with POSIX forward slashes) to unsigned APK
  console.log('[build-apk] Packaging classes.dex & assets into APK...');
  runInAndroid(tc.jar, ['uf', 'build/app-unsigned.apk', '-C', 'build/dex', 'classes.dex'], javaEnv);
  runInAndroid(tc.jar, ['uf', 'build/app-unsigned.apk', '-C', 'build', 'assets'], javaEnv);

  // 7. Zipalign
  console.log('[build-apk] Aligning APK...');
  runInAndroid(tc.zipalign, ['-p', '-f', '4', 'build/app-unsigned.apk', 'build/app-aligned.apk']);

  // 8. Ensure local release keystore exists
  const keystorePath = path.join(ANDROID_DIR, 'local-release.jks');
  if (!fs.existsSync(keystorePath)) {
    console.log('[build-apk] Generating local-release.jks keystore...');
    runInAndroid(tc.keytool, [
      '-genkeypair',
      '-v',
      '-keystore', 'local-release.jks',
      '-alias', 'tiancai',
      '-keyalg', 'RSA',
      '-keysize', '2048',
      '-validity', '10000',
      '-storepass', 'tiancai123',
      '-keypass', 'tiancai123',
      '-dname', 'CN=Tiancai Prover, OU=Mobile, O=Tiancai, L=Shanghai, ST=Shanghai, C=CN',
    ], javaEnv);
  }

  // 9. Sign & verify APK
  console.log('[build-apk] Signing APK...');
  runInAndroid(tc.apksigner, [
    'sign',
    '--ks', 'local-release.jks',
    '--ks-key-alias', 'tiancai',
    '--ks-pass', 'pass:tiancai123',
    '--key-pass', 'pass:tiancai123',
    '--out', 'build/tiancai-prover-mobile.apk',
    'build/app-aligned.apk',
  ], javaEnv);

  console.log('[build-apk] Verifying APK signature...');
  runInAndroid(tc.apksigner, ['verify', '--verbose', 'build/tiancai-prover-mobile.apk'], javaEnv);

  // 10. Copy to dist/
  fs.mkdirSync(DIST_DIR, { recursive: true });
  fs.copyFileSync(path.join(BUILD_DIR, 'tiancai-prover-mobile.apk'), OUTPUT_APK);
  const sizeMb = (fs.statSync(OUTPUT_APK).size / (1024 * 1024)).toFixed(2);
  console.log(`\n[build-apk] SUCCESS -> ${OUTPUT_APK} (${sizeMb} MB, v${VERSION_NAME} / code ${VERSION_CODE})`);
}

main();
