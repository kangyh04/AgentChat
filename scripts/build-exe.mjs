// AgentChat.exe 빌드(Node 단일 실행 파일, SEA): esbuild로 CommonJS 한 파일 → SEA blob → node.exe 복사본에 주입
// → PE Subsystem을 콘솔(3)에서 GUI(2)로 바꿔 콘솔 창 없이 뜨게 한다.
//   npm run build:exe   결과: dist/AgentChat.exe
// 근거: https://nodejs.org/docs/latest-v22.x/api/single-executable-applications.html
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { inject } from 'postject';
import { SUBSYSTEM_WINDOWS_CUI, SUBSYSTEM_WINDOWS_GUI, setSubsystem, subsystemOffset } from './pe-subsystem.mjs';

const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const bundle = join(dist, 'agentchat.cjs');
const seaConfig = join(dist, 'sea-config.json');
const blob = join(dist, 'sea-prep.blob');
const exe = join(dist, 'AgentChat.exe');

mkdirSync(dist, { recursive: true });
// SEA는 CommonJS 스크립트 하나만 돌리고, 그 안의 require()는 내장 모듈만 된다.
await build({
  entryPoints: [join(root, 'src', 'exe.mjs')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: bundle,
  // CommonJS에는 import.meta가 없다. server.mjs의 직접 실행 판별은 거짓이 되고, readPublicFile은 실행 파일에서 부르지 않는다.
  define: { 'import.meta.url': 'undefined' },
  logLevel: 'warning',
});

const assets = { 'config.example.json': join(root, 'config.example.json') };
for (const name of readdirSync(join(root, 'public'))) assets[`public/${name}`] = join(root, 'public', name);
// useCodeCache를 켜면 import()가 안 되고, useSnapshot은 쓰지 않는다.
writeFileSync(seaConfig, `${JSON.stringify({ main: bundle, output: blob, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false, assets }, null, 2)}\n`);

// blob은 주입할 바로 그 node 바이너리로 만들어야 한다.
execFileSync(process.execPath, ['--experimental-sea-config', seaConfig], { stdio: 'inherit' });
copyFileSync(process.execPath, exe);
await inject(exe, 'NODE_SEA_BLOB', readFileSync(blob), { sentinelFuse: SEA_FUSE });
const image = readFileSync(exe);
setSubsystem(image, SUBSYSTEM_WINDOWS_CUI, SUBSYSTEM_WINDOWS_GUI);
writeFileSync(exe, image);
const written = readFileSync(exe);
const subsystem = written.readUInt16LE(subsystemOffset(written));
console.log(`만들었다: ${exe} (${(statSync(exe).size / 1024 / 1024).toFixed(1)} MB, Subsystem ${subsystem})`);
