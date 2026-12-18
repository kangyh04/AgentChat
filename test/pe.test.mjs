// PE Subsystem 바꾸기: 작은 가짜 PE 버퍼와 지금 node.exe(읽기만).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SUBSYSTEM_WINDOWS_CUI, SUBSYSTEM_WINDOWS_GUI, setSubsystem, subsystemOffset } from '../scripts/pe-subsystem.mjs';

const PE_AT = 0x80;
const SUBSYSTEM_AT = PE_AT + 4 + 20 + 68;

function fakePe({ magic = 0x20b, subsystem = 3, signature = 'PE\0\0' } = {}) {
  const image = Buffer.alloc(0x200);
  image.write('MZ', 0, 'latin1');
  image.writeUInt32LE(PE_AT, 0x3c);
  image.write(signature, PE_AT, 'latin1');
  image.writeUInt16LE(magic, PE_AT + 24);
  image.writeUInt16LE(subsystem, SUBSYSTEM_AT);
  return image;
}

test('Subsystem 위치는 0x3C → PE 서명 → COFF 20바이트 → Optional Header 68바이트째, 3일 때만 2로 바꾼다', () => {
  const image = fakePe();
  assert.equal(subsystemOffset(image), SUBSYSTEM_AT);
  const before = Buffer.from(image);
  setSubsystem(image, SUBSYSTEM_WINDOWS_CUI, SUBSYSTEM_WINDOWS_GUI);
  assert.equal(image.readUInt16LE(SUBSYSTEM_AT), 2);
  before.writeUInt16LE(2, SUBSYSTEM_AT);
  assert.ok(image.equals(before), '다른 바이트는 그대로');

  assert.throws(() => setSubsystem(image, SUBSYSTEM_WINDOWS_CUI, SUBSYSTEM_WINDOWS_GUI), /Subsystem이 3이 아니라 2다/);
  assert.throws(() => subsystemOffset(fakePe({ magic: 0x10b })), /PE32\+가 아니다/);
  assert.throws(() => subsystemOffset(fakePe({ signature: 'XX\0\0' })), /PE 서명이 없다/);
  const noMz = fakePe();
  noMz.write('ZZ', 0, 'latin1');
  assert.throws(() => subsystemOffset(noMz), /MZ 서명이 없다/);
});

test('빌드에 쓰는 node.exe는 PE32+ 콘솔(3) 프로그램이다', { skip: process.platform !== 'win32' }, () => {
  const image = readFileSync(process.execPath);
  assert.equal(image.readUInt16LE(subsystemOffset(image)), SUBSYSTEM_WINDOWS_CUI);
});
