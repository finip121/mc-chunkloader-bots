const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const BIN_DIR = path.resolve(__dirname, '..', 'bin');
const XRAY_PATH = path.join(BIN_DIR, 'xray');
const ZIP_PATH = '/tmp/Xray-linux-64.zip';
const XRAY_URL =
  'https://github.com/XTLS/Xray-core/releases/latest/download/Xray-linux-64.zip';

function installXray() {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    console.log(
      `[install-xray] Skipping xray download on ${process.platform}/${process.arch}`
    );
    return;
  }

  fs.mkdirSync(BIN_DIR, { recursive: true });
  if (fs.existsSync(XRAY_PATH)) {
    fs.chmodSync(XRAY_PATH, 0o755);
    console.log('[install-xray] xray binary already present');
    return;
  }

  console.log('[install-xray] Downloading Xray-core...');
  execFileSync('curl', ['-fsSL', '--retry', '3', '-o', ZIP_PATH, XRAY_URL], {
    stdio: 'inherit',
  });

  let extracted = false;
  try {
    execFileSync('unzip', ['-o', '-j', ZIP_PATH, 'xray', '-d', BIN_DIR], {
      stdio: 'inherit',
    });
    extracted = fs.existsSync(XRAY_PATH);
  } catch {
    extracted = false;
  }

  if (!extracted) {
    execFileSync(
      'python3',
      [
        '-c',
        'import zipfile, sys; z = zipfile.ZipFile(sys.argv[1]); open(sys.argv[2], "wb").write(z.read("xray"))',
        ZIP_PATH,
        XRAY_PATH,
      ],
      { stdio: 'inherit' }
    );
  }

  try {
    fs.unlinkSync(ZIP_PATH);
  } catch {
    // Ignore cleanup error.
  }

  fs.chmodSync(XRAY_PATH, 0o755);
  console.log('[install-xray] Installed xray binary successfully');
}

installXray();
